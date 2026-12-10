/**
 * The facts `pack.ts` writes into a pin manifest and `verify-pin.ts` recomputes: the tarball's
 * digests, the manifest packed inside it and the repository's Git state.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The directory of `@fluent.xyz/connect-ui`. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The pin manifest `pack.ts` writes beside the tarball. */
export type PinManifest = {
  name: string;
  version: string;
  tarball: string;
  sha256: string;
  integrity: string;
  source: { commit: string; upstream: string; tree: string; dirty: boolean };
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  licenses: Array<{ name: string; license: string; version?: string; path?: string }>;
};

/** The fields of a packed `package.json` a pin records. */
export type PackedManifest = {
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** The tarball's SHA-256 in hex and its SHA-512 in npm's `integrity` form. */
export function digests(bytes: Buffer): { sha256: string; integrity: string } {
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
  };
}

/** Reads `package/package.json` out of an npm tarball without extracting it. */
export function readPackedManifest(tarball: string): PackedManifest {
  const text = execFileSync("tar", ["-xzOf", tarball, "package/package.json"], {
    encoding: "utf8",
  });
  return JSON.parse(text) as PackedManifest;
}

/** Runs Git in the package's repository and returns its trimmed output. */
export function git(args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  }).trim();
}

/** The tree of the working directory as `git add -A` would stage it, without touching the index. */
function workingTree(): string {
  const scratch = mkdtempSync(join(tmpdir(), "connect-ui-index-"));
  try {
    const index = join(scratch, "index");
    copyFileSync(git(["rev-parse", "--path-format=absolute", "--git-path", "index"]), index);
    git(["add", "-A"], { GIT_INDEX_FILE: index });
    return git(["write-tree"], { GIT_INDEX_FILE: index });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The branch's upstream, such as `origin/main`, or `none` for a branch that tracks nothing. */
function upstream(): string {
  try {
    return git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  } catch {
    return "none";
  }
}

/**
 * The repository's source identity now: `HEAD`, the branch's upstream, whether the working
 * directory differs from `HEAD`, and the tree of the working directory (`HEAD`'s tree when clean).
 */
export function sourceState(): PinManifest["source"] {
  const dirty = git(["status", "--porcelain"]) !== "";
  return {
    commit: git(["rev-parse", "HEAD"]),
    upstream: upstream(),
    tree: dirty ? workingTree() : git(["rev-parse", "HEAD^{tree}"]),
    dirty,
  };
}
