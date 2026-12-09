/**
 * Shared helpers of the artifact tests: the package's paths and names, process runs, the clean
 * pack through `scripts/pack.ts`, digests and the Node-style lookup of installed packages.
 *
 * Every helper reports a failure as data (`RunResult`, `PackResult.error`) instead of throwing,
 * so a missing script or build shows up as a failed assertion in the test that needs it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The directory of `@fluent.xyz/connect-ui`. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The repository's root directory. */
export const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");

export const PACKAGE_NAME = "@fluent.xyz/connect-ui";
export const PACKAGE_VERSION = "0.1.0";

/** The file names `scripts/pack.ts --out-dir <dir>` writes into `<dir>`. */
export const TARBALL_NAME = "fluent.xyz-connect-ui-0.1.0.tgz";
export const MANIFEST_NAME = "fluent.xyz-connect-ui-0.1.0.pin.json";

/** The SDK revision the package's presentation code and assets are derived from. */
export const UPSTREAM_COMMIT = "36ca5d50d433ec4049107a967b1c612992df8d05";

/** The root entry's runtime names, sorted. */
export const VALUE_EXPORTS = [
  "FluentButton",
  "FluentConnectView",
  "FluentField",
  "FluentLabel",
  "FluentReviewDialog",
  "FluentSpinner",
  "FluentUiProvider",
];

/** The root entry's type-only names, sorted. */
export const TYPE_EXPORTS = [
  "FluentButtonProps",
  "FluentConnectViewProps",
  "FluentFieldProps",
  "FluentLabelProps",
  "FluentReviewDialogProps",
  "FluentSpinnerProps",
  "FluentUiProviderProps",
];

/**
 * Packages no module of the UI graph may reach: auth, wallet and network runtimes, the SDK and
 * its private packages, Storybook, analytics and the bridge and swap implementations.
 */
export const FORBIDDEN_PACKAGES: RegExp[] = [
  /^@privy-io\//,
  /^wagmi$/,
  /^@wagmi\//,
  /^viem$/,
  /^ethers$/,
  /^@zerodev\//,
  /^@reown\//,
  /^@walletconnect\//,
  /^@rainbow-me\//,
  /^@swapper-finance\//,
  /^posthog-js$/,
  /^@tanstack\//,
  /^storybook$/,
  /^@storybook\//,
  /^@fluent\.xyz\/connect$/,
  /^@fluent\.xyz\/connect-sdk$/,
  /^@fluent\.xyz\/registry$/,
];

export function isForbiddenPackage(name: string): boolean {
  return FORBIDDEN_PACKAGES.some((pattern) => pattern.test(name));
}

export type RunResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  /** The command line and both streams, for an assertion message. */
  output: string;
};

/** Runs a command to completion; a missing binary or a timeout is a non-zero result. */
export function run(command: string, args: string[], cwd: string, timeoutMs = 600_000): RunResult {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";
  const stderr = `${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`;
  return {
    status: result.error ? null : result.status,
    stdout,
    stderr,
    output: `$ ${command} ${args.join(" ")} (in ${cwd})\n${stdout}\n${stderr}`,
  };
}

/** Runs one of the package's `scripts/*.ts` with the running Node. */
export function runScript(script: string, args: string[], cwd = PACKAGE_ROOT): RunResult {
  return run(
    process.execPath,
    ["--experimental-strip-types", join(PACKAGE_ROOT, "scripts", script), ...args],
    cwd,
  );
}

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

export type PackResult = {
  /** Why the pack is unusable, or undefined. */
  error?: string;
  tarball: string;
  manifestPath: string;
  manifest?: PinManifest;
  /** The tarball's `package/` directory, extracted. */
  extracted: string;
};

/** Packs the package with `scripts/pack.ts --out-dir <dir>/pack` and extracts the tarball. */
export function packInto(dir: string): PackResult {
  const out = join(dir, "pack");
  const tarball = join(out, TARBALL_NAME);
  const manifestPath = join(out, MANIFEST_NAME);
  const extractDir = join(dir, "extract");
  const extracted = join(extractDir, "package");
  const result: PackResult = { tarball, manifestPath, extracted };
  const script = join(PACKAGE_ROOT, "scripts", "pack.ts");
  if (!existsSync(script)) {
    result.error = `scripts/pack.ts does not exist in ${PACKAGE_ROOT}`;
    return result;
  }
  const packed = runScript("pack.ts", ["--out-dir", out]);
  if (packed.status !== 0) {
    result.error = `pack.ts exited ${packed.status}:\n${packed.output}`;
    return result;
  }
  for (const file of [tarball, manifestPath]) {
    if (!existsSync(file)) {
      result.error = `pack.ts did not write ${basename(file)}; ${out} holds ${listFiles(out).join(", ")}`;
      return result;
    }
  }
  try {
    result.manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PinManifest;
  } catch (error) {
    result.error = `${MANIFEST_NAME} is not JSON: ${String(error)}`;
    return result;
  }
  mkdirSync(extractDir, { recursive: true });
  const untar = run("tar", ["-xzf", tarball, "-C", extractDir], dir);
  if (untar.status !== 0) {
    result.error = `the tarball does not extract:\n${untar.output}`;
  }
  return result;
}

export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The npm `integrity` form of a SHA-512 digest. */
export function sha512Integrity(bytes: Buffer): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** Every file under `dir`, relative to it with `/` separators, sorted; none when it is absent. */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const walk = (current: string): string[] =>
    readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      const path = join(current, entry.name);
      if (entry.isDirectory()) return walk(path);
      return [relative(dir, path).split("\\").join("/")];
    });
  return walk(dir).sort();
}

export function readJson<T = Record<string, unknown>>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/**
 * The directory of package `name` as Node resolves it from `fromDir`: the nearest
 * `node_modules/<name>` in `fromDir` or an ancestor, including the `node_modules` directory a
 * pnpm package sits in. Undefined when none holds a `package.json`.
 */
export function findPackageDir(fromDir: string, name: string): string | undefined {
  let dir = resolve(fromDir);
  for (;;) {
    const candidate =
      basename(dir) === "node_modules" ? join(dir, name) : join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

type Manifest = {
  name?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

/**
 * The installed runtime closure of `roots` resolved from `fromDir`: each package's
 * `dependencies`, `optionalDependencies` and `peerDependencies`, followed transitively. A
 * declared name that is not installed is listed with an undefined directory.
 */
export function dependencyClosure(
  fromDir: string,
  roots: string[],
): Map<string, string | undefined> {
  const closure = new Map<string, string | undefined>();
  const visited = new Set<string>();
  const queue: Array<[string, string]> = roots.map((name) => [name, fromDir]);
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const [name, from] = next;
    const dir = findPackageDir(from, name);
    if (!dir) {
      if (!closure.has(name)) closure.set(name, undefined);
      continue;
    }
    closure.set(name, dir);
    if (visited.has(dir)) continue;
    visited.add(dir);
    const manifest = readJson<Manifest>(join(dir, "package.json"));
    for (const deps of [
      manifest.dependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ]) {
      for (const dep of Object.keys(deps ?? {})) queue.push([dep, dir]);
    }
  }
  return closure;
}

/** True when `path` is `dir` or inside it. */
export function isInside(path: string, dir: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

type Version = [number, number, number];

function parseVersion(text: string): { version: Version; parts: number } | undefined {
  const match = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(text.trim());
  if (!match) return undefined;
  const fields = [match[1], match[2], match[3]];
  const parts = fields.findIndex((field) => field === undefined || /[xX*]/.test(field));
  const known = parts === -1 ? 3 : parts;
  const version = fields.map((field, index) => (index < known ? Number(field) : 0)) as Version;
  return { version, parts: known };
}

function compare(a: Version, b: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

/** The exclusive upper bound of `version` with only its first `parts` fields fixed. */
function bump(version: Version, parts: number): Version {
  if (parts === 0) return [Number.POSITIVE_INFINITY, 0, 0];
  if (parts === 1) return [version[0] + 1, 0, 0];
  return [version[0], version[1] + 1, 0];
}

/** One comparator of a range, such as `>=18`, `^18.2.0`, `~18.2` or `18.x`. */
function satisfiesComparator(version: Version, comparator: string): boolean {
  const match = /^(\^|~|>=|<=|>|<|=)?\s*(.*)$/.exec(comparator);
  const operator = match?.[1] ?? "";
  const parsed = parseVersion(match?.[2] ?? "");
  if (!parsed) return false;
  const { version: bound, parts } = parsed;
  const order = compare(version, bound);
  switch (operator) {
    case ">=":
      return order >= 0;
    case ">":
      return compare(version, parts === 3 ? bound : bump(bound, parts)) >= (parts === 3 ? 1 : 0);
    case "<=":
      return parts === 3 ? order <= 0 : compare(version, bump(bound, parts)) < 0;
    case "<":
      return order < 0;
    case "^": {
      const first = bound.findIndex((field, index) => field !== 0 || index === parts - 1);
      const fixed = Math.min(first === -1 ? parts : first + 1, Math.max(parts, 1));
      return order >= 0 && compare(version, bump(bound, fixed)) < 0;
    }
    case "~":
      return order >= 0 && compare(version, bump(bound, Math.min(Math.max(parts, 1), 2))) < 0;
    default:
      return parts === 3 ? order === 0 : order >= 0 && compare(version, bump(bound, parts)) < 0;
  }
}

/**
 * Whether `version` satisfies the npm range `range`: `||` alternatives of space-separated
 * comparators, with `^`, `~`, comparison operators, `x` wildcards and `*`. No prerelease tags.
 */
export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (parsed?.parts !== 3) return false;
  return range.split("||").some((alternative) => {
    const comparators = alternative
      .trim()
      .replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1")
      .split(/\s+/)
      .filter(Boolean);
    if (comparators.length === 0) return false;
    return comparators.every((comparator) => satisfiesComparator(parsed.version, comparator));
  });
}
