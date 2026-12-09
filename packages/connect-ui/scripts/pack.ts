/**
 * Builds `@fluent.xyz/connect-ui` into a fresh staging directory, packs it and writes the pin
 * manifest beside the tarball:
 *
 *   node --experimental-strip-types scripts/pack.ts --out-dir <dir>
 *
 * The build goes to the staging directory, never to the package's own `dist/`, so a pack running
 * beside a test that reads `dist/`, or beside another pack, changes nothing under it. The manifest
 * records the tarball's name, SHA-256 and SHA-512 integrity, the Git commit, tree and dirty state
 * it was packed from, the branch's upstream, the packed dependency ranges and the licenses the
 * tarball carries. Exits 1 when the build or the pack fails.
 *
 * Before it writes anything, the pack refuses an output that would land in the source it records:
 * Git metadata, or a place in the work tree Git does not ignore or already tracks. The output is
 * judged where it really is, every symlink in its existing ancestors followed, so an ignored or
 * outside link into the source is refused too. An OS-temp directory or a Git-ignored directory in
 * the work tree, such as `tmp/`, is accepted.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import {
  digests,
  git,
  PACKAGE_ROOT,
  type PinManifest,
  readPackedManifest,
  sourceState,
} from "./pin.ts";

const { values } = parseArgs({ options: { "out-dir": { type: "string" } } });
const outDir = values["out-dir"];
if (!outDir) {
  console.error("usage: pack.ts --out-dir <dir>");
  process.exit(1);
}
const out = resolve(outDir);

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
  name: string;
  version: string;
};
const tarballName = `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
const pinName = `${tarballName.replace(/\.tgz$/, "")}.pin.json`;

function refuse(reason: string): never {
  console.error(`pack.ts: refusing --out-dir ${outDir}: ${reason}`);
  process.exit(1);
}

/**
 * Where `path` really is: the realpath of its deepest existing ancestor joined with the segments
 * that do not exist yet. Creates nothing; refuses a symlink that resolves nowhere.
 */
function canonical(path: string): string {
  const missing: string[] = [];
  let existing = path;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  try {
    return join(realpathSync(existing), ...missing);
  } catch {
    return refuse(`${existing} is a symlink that resolves nowhere`);
  }
}

const isWithin = (path: string, dir: string) => path === dir || path.startsWith(`${dir}${sep}`);

/**
 * Refuses an output directory that is Git metadata, the work tree's root or a directory of the work
 * tree that Git does not ignore, and a tarball or pin path, or the destination of an existing
 * tarball or pin symlink, that is Git metadata or a place in the work tree that Git does not ignore
 * or tracks.
 */
function checkOutput(target: string): void {
  const readOnly = { GIT_OPTIONAL_LOCKS: "0" };
  const workTree = realpathSync(git(["rev-parse", "--show-toplevel"], readOnly));
  const gitDirs = [
    git(["rev-parse", "--absolute-git-dir"], readOnly),
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], readOnly),
  ].map((dir) => realpathSync(dir));
  if (gitDirs.some((dir) => isWithin(target, dir))) refuse(`${target} is Git metadata`);
  // From the work tree's top, which the paths given to it are relative to.
  const inWorkTree = (args: string[]) =>
    spawnSync("git", args, {
      cwd: workTree,
      env: { ...process.env, ...readOnly },
      encoding: "utf8",
    });
  const requireIgnored = (relativePath: string, where: string) => {
    // Exit 0 is ignored, 1 is not; anything else is Git failing.
    const ignored = inWorkTree(["check-ignore", "-q", "--", relativePath]);
    if (ignored.status === 1) refuse(`${where} is in the source and Git does not ignore it`);
    if (ignored.status !== 0) refuse(`git check-ignore failed: ${ignored.stderr}`);
  };
  // The directory itself must be ignored, whatever rules happen to ignore the output names in it.
  if (target === workTree) refuse(`${target} is the root of the work tree`);
  if (isWithin(target, workTree)) requireIgnored(`${relative(workTree, target)}/`, target);
  const judge = (path: string, where: string) => {
    if (gitDirs.some((dir) => isWithin(path, dir))) refuse(`${where} is Git metadata`);
    if (!isWithin(path, workTree)) return;
    const relativePath = relative(workTree, path);
    const tracked = inWorkTree(["ls-files", "--error-unmatch", "--", relativePath]);
    if (tracked.status === 0) refuse(`${where} is a file Git tracks`);
    requireIgnored(relativePath, where);
  };
  for (const name of [tarballName, pinName]) {
    const output = join(target, name);
    judge(output, output);
    // An output that is already a symlink is written through, so its destination is judged too.
    const destination = canonical(output);
    if (destination !== output) judge(destination, `${output}, a symlink to ${destination},`);
  }
}

checkOutput(canonical(out));
mkdirSync(out, { recursive: true });
const tarball = join(out, tarballName);

const pnpm = (args: string[], cwd: string) =>
  execFileSync("pnpm", args, { cwd, stdio: ["ignore", "inherit", "inherit"] });

const stage = mkdtempSync(join(tmpdir(), "connect-ui-stage-"));
try {
  const dist = join(stage, "dist");
  // The same three steps as the `build` script, with `dist/` moved into the staging directory.
  pnpm(["exec", "tsup", "--out-dir", dist], PACKAGE_ROOT);
  pnpm(
    [
      "exec",
      "tailwindcss",
      "-i",
      "./src/styles/globals.css",
      "-o",
      join(dist, "styles.css"),
      "--minify",
    ],
    PACKAGE_ROOT,
  );
  cpSync(join(PACKAGE_ROOT, "src/styles/fonts"), join(dist, "fonts"), { recursive: true });
  for (const file of ["package.json", "README.md", "LICENSE", "provenance.json"]) {
    copyFileSync(join(PACKAGE_ROOT, file), join(stage, file));
  }
  pnpm(["pack", "--pack-destination", out], stage);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
if (!existsSync(tarball)) {
  console.error(`pnpm pack did not write ${tarball}`);
  process.exit(1);
}

const packed = readPackedManifest(tarball);
const dependencies = packed.dependencies ?? {};

function installedLicense(name: string): { license: string; version: string } {
  const dependencyManifest = JSON.parse(
    readFileSync(join(PACKAGE_ROOT, "node_modules", name, "package.json"), "utf8"),
  ) as { license?: string | { type?: string }; version: string };
  const license =
    typeof dependencyManifest.license === "string"
      ? dependencyManifest.license
      : (dependencyManifest.license?.type ?? "");
  if (!license) throw new Error(`${name} declares no license`);
  return { license, version: dependencyManifest.version };
}

const pin: PinManifest = {
  name: packed.name,
  version: packed.version,
  tarball: tarballName,
  ...digests(readFileSync(tarball)),
  source: sourceState(),
  dependencies,
  peerDependencies: packed.peerDependencies ?? {},
  licenses: [
    { name: packed.name, version: packed.version, license: packed.license ?? "", path: "LICENSE" },
    { name: "Inter", license: "OFL-1.1", path: "dist/fonts/LICENSE-Inter.txt" },
    ...Object.keys(dependencies).map((name) => ({ name, ...installedLicense(name) })),
  ],
};

const pinPath = join(out, pinName);
writeFileSync(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
console.log(`${tarball}\n${pinPath}\n${pin.integrity}`);
