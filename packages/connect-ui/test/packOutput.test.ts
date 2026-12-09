/**
 * Where `scripts/pack.ts --out-dir <dir>` may write. Each case runs the real pack entry inside an
 * isolated copy of the package: a fresh Git repository holding `.gitignore`,
 * `tsconfig.base.json` and `packages/connect-ui` with its `node_modules` linked from this
 * checkout, committed and pushed to a local bare `origin`. Every refused case asserts the specific
 * refusal and that nothing was written: the repository's files, Git metadata and index are
 * byte-for-byte unchanged, the proposed output does not exist, and the pack's `TMPDIR` is still
 * empty, so no staging directory, build or index copy was made. The accepted cases, an OS-temp
 * directory and a Git-ignored directory in the repository, produce a tarball and pin whose digests
 * and source identity are checked independently. Fakes: none.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { after, test } from "node:test";

import {
  MANIFEST_NAME,
  PACKAGE_NAME,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
  type PinManifest,
  REPO_ROOT,
  TARBALL_NAME,
} from "./harness.ts";

type Repo = {
  /** The OS-temp directory holding the copy, its bare origin and the cases' scratch. */
  root: string;
  /** The copy's work tree. */
  repo: string;
  /** The copy's `packages/connect-ui`. */
  pkg: string;
  /** The copy's Git directory. */
  gitDir: string;
};

type Ran = { status: number | null; output: string };

const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(args: string[], cwd: string): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed in ${cwd}:\n${result.stderr}`);
  return result.stdout.trim();
}

/**
 * Builds `to` as a real directory of links to each installed package and bin in `from`. Linking
 * the directory itself would let a pnpm run in the copy rewrite this checkout's install.
 */
function linkDependencies(from: string, to: string): void {
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    if (name.startsWith(".") && name !== ".bin") continue;
    const source = join(from, name);
    if (name === ".bin" || name.startsWith("@")) {
      mkdirSync(join(to, name));
      for (const child of readdirSync(source)) {
        symlinkSync(realpathSync(join(source, child)), join(to, name, child));
      }
    } else {
      symlinkSync(realpathSync(source), join(to, name), "dir");
    }
  }
}

/**
 * Copies the package into a new committed repository with a pushed upstream. With
 * `separateGitDir` the Git directory lives beside the work tree rather than in `.git`, as it does
 * for a linked worktree.
 */
function copyRepository(name: string, separateGitDir = false): Repo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `connect-ui-pack-output-${name}-`)));
  roots.push(root);
  const repo = join(root, "repo");
  const pkg = join(repo, "packages", "connect-ui");
  mkdirSync(repo, { recursive: true });
  // The root manifest pins the pnpm the workspace uses; the workspace file keeps pnpm from
  // treating the package as a project of its own that needs an install.
  for (const file of [".gitignore", "tsconfig.base.json", "package.json", "pnpm-workspace.yaml"]) {
    copyFileSync(join(REPO_ROOT, file), join(repo, file));
  }
  cpSync(PACKAGE_ROOT, pkg, {
    recursive: true,
    filter: (source) =>
      !relative(PACKAGE_ROOT, source)
        .split(sep)
        .some((part) => ["node_modules", "dist", "tmp", ".turbo"].includes(part)),
  });
  linkDependencies(join(PACKAGE_ROOT, "node_modules"), join(pkg, "node_modules"));

  const gitDir = separateGitDir ? join(root, "git-metadata") : join(repo, ".git");
  git(
    separateGitDir
      ? ["init", "-q", "-b", "main", `--separate-git-dir=${gitDir}`, repo]
      : ["init", "-q", "-b", "main", repo],
    root,
  );
  git(["config", "user.email", "pack-output@example.invalid"], repo);
  git(["config", "user.name", "pack output test"], repo);
  git(["config", "commit.gpgsign", "false"], repo);
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "source"], repo);
  git(["init", "-q", "--bare", join(root, "origin.git")], root);
  git(["remote", "add", "origin", join(root, "origin.git")], repo);
  git(["push", "-q", "-u", "origin", "main"], repo);
  return { root, repo, pkg, gitDir: realpathSync(gitDir) };
}

/** Runs the copy's own `scripts/pack.ts` from its package directory with `TMPDIR` set to `tmp`. */
function pack(repo: Repo, outDir: string, tmp: string): Ran {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(repo.pkg, "scripts", "pack.ts"), "--out-dir", outDir],
    {
      cwd: repo.pkg,
      encoding: "utf8",
      timeout: 600_000,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, TMPDIR: tmp },
    },
  );
  return {
    status: result.error ? null : result.status,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`,
  };
}

/** Every path under `dir` with its bytes' digest, a symlink's target or `dir`; links are not followed. */
function snapshot(dir: string): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (path: string) => {
    const stat = lstatSync(path);
    const key = relative(dir, path) || ".";
    if (stat.isSymbolicLink()) {
      entries.set(key, `link:${readlinkSync(path)}`);
    } else if (stat.isDirectory()) {
      entries.set(key, "dir");
      for (const child of readdirSync(path).sort()) walk(join(path, child));
    } else {
      entries.set(key, createHash("sha256").update(readFileSync(path)).digest("hex"));
    }
  };
  walk(dir);
  return entries;
}

function changes(before: Map<string, string>, now: Map<string, string>): string[] {
  const changed: string[] = [];
  for (const key of new Set([...before.keys(), ...now.keys()])) {
    if (before.get(key) !== now.get(key)) {
      changed.push(`${key}: ${before.get(key) ?? "absent"} -> ${now.get(key) ?? "absent"}`);
    }
  }
  return changed;
}

let scratchCount = 0;

/** A new empty directory under the copy's root, outside its work tree. */
function scratch(repo: Repo, name: string): string {
  scratchCount += 1;
  const dir = join(repo.root, `${name}-${scratchCount}`);
  mkdirSync(dir);
  return dir;
}

/** The trees the pack could touch: the work tree, and the Git directory when it lies outside. */
function state(repo: Repo): Map<string, string> {
  const entries = snapshot(repo.repo);
  if (!repo.gitDir.startsWith(`${repo.repo}${sep}`)) {
    for (const [key, value] of snapshot(repo.gitDir)) entries.set(`<git-dir>/${key}`, value);
  }
  return entries;
}

/**
 * Runs the pack with `outDir` and asserts it refused before writing anything: a non-zero exit
 * naming the canonical output location, no change under the repository or its Git directory, no
 * proposed output and an untouched `TMPDIR`.
 */
function assertRefused(repo: Repo, outDir: string, canonical: string, proposed: string): void {
  const tmp = scratch(repo, "tmpdir");
  const before = state(repo);
  const existed = existsSync(proposed);
  const ran = pack(repo, outDir, tmp);
  assert.notEqual(ran.status, 0, `pack.ts accepted --out-dir ${outDir}:\n${ran.output}`);
  assert.notEqual(ran.status, null, `pack.ts did not exit:\n${ran.output}`);
  assert.match(ran.output, /refus/i, `pack.ts did not say it refused:\n${ran.output}`);
  assert.ok(
    ran.output.includes(canonical),
    `the refusal does not name the canonical output ${canonical}:\n${ran.output}`,
  );
  assert.deepEqual(changes(before, state(repo)), [], "the refused pack changed the repository");
  if (!existed) assert.equal(existsSync(proposed), false, `pack.ts created ${proposed}`);
  assert.deepEqual(readdirSync(tmp), [], "the refused pack wrote into TMPDIR");
}

/** The tarball and pin a successful pack wrote into `out`, checked against the copy's Git state. */
function assertPacked(repo: Repo, out: string, ran: Ran): void {
  assert.equal(ran.status, 0, `pack.ts failed:\n${ran.output}`);
  const tarball = join(out, TARBALL_NAME);
  const pinPath = join(out, MANIFEST_NAME);
  assert.ok(existsSync(tarball), `${tarball} was not written`);
  assert.ok(existsSync(pinPath), `${pinPath} was not written`);
  const pin = JSON.parse(readFileSync(pinPath, "utf8")) as PinManifest;
  const bytes = readFileSync(tarball);
  assert.equal(pin.name, PACKAGE_NAME);
  assert.equal(pin.version, PACKAGE_VERSION);
  assert.equal(pin.tarball, TARBALL_NAME);
  assert.equal(pin.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(pin.integrity, `sha512-${createHash("sha512").update(bytes).digest("base64")}`);
  assert.equal(git(["status", "--porcelain"], repo.repo), "", "the pack left the copy dirty");
  assert.deepEqual(pin.source, {
    commit: git(["rev-parse", "HEAD"], repo.repo),
    upstream: "origin/main",
    tree: git(["rev-parse", "HEAD^{tree}"], repo.repo),
    dirty: false,
  });
  const verified = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      join(repo.pkg, "scripts", "verify-pin.ts"),
      "--manifest",
      pinPath,
      "--tarball",
      tarball,
    ],
    { cwd: repo.pkg, encoding: "utf8" },
  );
  assert.equal(
    verified.status,
    0,
    `verify-pin.ts refused the pack:\n${verified.stdout}${verified.stderr}`,
  );
}

let accepted: Repo | undefined;
function acceptedRepo(): Repo {
  accepted ??= copyRepository("accepted");
  return accepted;
}

let refused: Repo | undefined;
/**
 * The copy the refused cases share. It also holds, untracked and Git-ignored, a symlink
 * `tmp/alias` to `src`, and, force-added and committed, a tracked file at the tarball's name in
 * the ignored `tmp/tracked`.
 */
function refusedRepo(): Repo {
  if (refused) return refused;
  const repo = copyRepository("refused");
  mkdirSync(join(repo.pkg, "tmp", "tracked"), { recursive: true });
  writeFileSync(join(repo.pkg, "tmp", "tracked", TARBALL_NAME), "a tracked sentinel\n");
  git(["add", "-f", join("packages", "connect-ui", "tmp", "tracked", TARBALL_NAME)], repo.repo);
  git(["commit", "-q", "-m", "tracked output"], repo.repo);
  git(["push", "-q"], repo.repo);
  symlinkSync(join("..", "src"), join(repo.pkg, "tmp", "alias"), "dir");
  assert.equal(git(["status", "--porcelain"], repo.repo), "", "the refused copy is not clean");
  refused = repo;
  return repo;
}

// accepted outputs

test("pack writes a verified tarball and pin into an OS-temp directory outside the repository", () => {
  const repo = acceptedRepo();
  const out = join(scratch(repo, "out"), "pack");
  assertPacked(repo, out, pack(repo, out, scratch(repo, "tmpdir")));
});

test("pack writes a verified tarball and pin into a Git-ignored directory in the repository", () => {
  const repo = acceptedRepo();
  const ran = pack(repo, join("tmp", "pack-out"), scratch(repo, "tmpdir"));
  assertPacked(repo, join(repo.pkg, "tmp", "pack-out"), ran);
});

// refused outputs

test("pack refuses a new directory in the repository that Git does not ignore", () => {
  const repo = refusedRepo();
  const target = join(repo.pkg, "out");
  assertRefused(repo, "out", target, target);
});

test("pack refuses a nested new directory in the repository and creates none of its parents", () => {
  const repo = refusedRepo();
  assertRefused(repo, join("a", "b", "c"), join(repo.pkg, "a", "b", "c"), join(repo.pkg, "a"));
});

test("pack refuses an existing source directory and leaves its files untouched", () => {
  const repo = refusedRepo();
  const target = join(repo.pkg, "src");
  assertRefused(repo, "src", target, target);
});

test("pack refuses the repository's root", () => {
  const repo = refusedRepo();
  assertRefused(repo, join("..", ".."), repo.repo, repo.repo);
});

test("pack refuses the repository's .git directory and a new directory inside it", () => {
  const repo = refusedRepo();
  const gitDir = join(repo.repo, ".git");
  assertRefused(repo, join("..", "..", ".git"), gitDir, gitDir);
  const inside = join(gitDir, "objects", "pack-out");
  assertRefused(repo, inside, inside, inside);
});

test("pack refuses a Git directory that lives outside the work tree", () => {
  const repo = copyRepository("separate-git-dir", true);
  const inside = join(repo.gitDir, "pack-out");
  assertRefused(repo, inside, inside, inside);
});

test("pack refuses an ignored directory whose output file name Git tracks", () => {
  const repo = refusedRepo();
  const target = join(repo.pkg, "tmp", "tracked");
  assertRefused(repo, join("tmp", "tracked"), target, join(target, MANIFEST_NAME));
});

test("pack refuses an ignored symlink that resolves into a directory Git does not ignore", () => {
  const repo = refusedRepo();
  const canonical = join(repo.pkg, "src", "out");
  assertRefused(repo, join("tmp", "alias", "out"), canonical, canonical);
});

test("pack refuses a symlink outside the repository that resolves into it", () => {
  const repo = refusedRepo();
  const link = join(repo.root, `outside-link-${scratchCount}`);
  symlinkSync(repo.pkg, link, "dir");
  const canonical = join(repo.pkg, "release");
  assertRefused(repo, join(link, "release"), canonical, canonical);
});

// docs

test("the guide says where pack:pin may write and that it refuses other outputs", () => {
  const guide = readFileSync(resolve(REPO_ROOT, "docs", "connect-ui.md"), "utf8");
  const blocks = guide
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, " ").toLowerCase())
    .filter((block) => block.includes("--out-dir"));
  assert.ok(
    blocks.some((block) => /refus/.test(block) && /ignored/.test(block) && /temp/.test(block)),
    "no paragraph of docs/connect-ui.md about --out-dir names the refusal, Git-ignored and temp outputs",
  );
});
