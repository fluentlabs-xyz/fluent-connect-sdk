/**
 * Checks the runtime graph of a built package against the allowlist of
 * `@fluent.xyz/connect-ui`:
 *
 *   node --experimental-strip-types scripts/check-dependency-graph.ts <packageDir>
 *
 * It follows every JavaScript, declaration and CSS file the package's `exports` name through
 * their relative imports, static, re-exported, dynamic, type-only and CSS `@import` alike, and
 * refuses a bare import outside the allowlist, a source alias, and a relative import leaving the
 * package. It then walks the installed `dependencies`, `optionalDependencies` and
 * `peerDependencies` of the package, transitively, and refuses any forbidden package found
 * there. Exits 0 for a clean graph and 1 with each offending specifier on stderr otherwise.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

/** The packages the package's own files may import. */
const ALLOWED = new Set([
  "react",
  "react-dom",
  "@base-ui/react",
  "class-variance-authority",
  "clsx",
  "tailwind-merge",
  "lucide-react",
]);

/** Packages nothing in the installed closure may be: auth, wallet, network, SDK and analytics. */
const FORBIDDEN = [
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

type Manifest = {
  exports?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const target = process.argv[2];
if (!target) {
  console.error("usage: check-dependency-graph.ts <packageDir>");
  process.exit(1);
}
const root = realpathSync(resolve(target));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Manifest;
const violations: string[] = [];

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(exportTargets);
  return [];
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
}

/** The specifiers a file imports; strings and comments that only mention a package are not. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  if (file.endsWith(".css")) {
    const code = text.replace(/\/\*[\s\S]*?\*\//g, "");
    return [...code.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)].map((m) => m[1] ?? "");
  }
  const info = ts.preProcessFile(text, true, true);
  return [
    ...info.importedFiles.map((ref) => ref.fileName),
    ...info.referencedFiles.map((ref) =>
      ref.fileName.startsWith(".") ? ref.fileName : `./${ref.fileName}`,
    ),
    ...info.typeReferenceDirectives.map((ref) => ref.fileName),
  ];
}

/** The file a relative specifier names, trying the extensions a bundler or `tsc` would. */
function resolveRelative(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.d.ts`,
    base.replace(/\.m?js$/, ".d.ts"),
    join(base, "index.js"),
    join(base, "index.d.ts"),
  ];
  return candidates.find(isFile);
}

const graphed = /\.(?:m?js|d\.ts|css)$/;
const queue = exportTargets(manifest.exports)
  .map((path) => join(root, path))
  .filter((path) => graphed.test(path));
const seen = new Set<string>();
while (queue.length > 0) {
  const file = queue.shift() as string;
  if (seen.has(file)) continue;
  seen.add(file);
  if (!isFile(file)) {
    violations.push(`${relative(root, file)}: an exported file that does not exist`);
    continue;
  }
  for (const specifier of importsOf(file)) {
    const where = `${relative(root, file)}: ${specifier}`;
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      const resolved = resolveRelative(file, specifier);
      const inside = resolved && !relative(root, resolved).startsWith("..");
      if (!resolved || !inside) violations.push(`${where} (outside the package or missing)`);
      else queue.push(resolved);
      continue;
    }
    const name = packageName(specifier);
    if (!ALLOWED.has(name)) violations.push(`${where} (not in the allowlist)`);
  }
}

/** The installed directory of `name` as Node resolves it from `fromDir`, its real path. */
function findPackage(fromDir: string, name: string): string | undefined {
  let dir = fromDir;
  for (;;) {
    const candidate =
      basename(dir) === "node_modules" ? join(dir, name) : join(dir, "node_modules", name);
    if (isFile(join(candidate, "package.json"))) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function runtimeDependencies(pkg: Manifest): string[] {
  return [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies].flatMap((deps) =>
    Object.keys(deps ?? {}),
  );
}

const walk: Array<[name: string, from: string, via: string]> = runtimeDependencies(manifest).map(
  (name) => [name, root, "the package"],
);
const visited = new Set<string>();
while (walk.length > 0) {
  const [name, from, via] = walk.shift() as [string, string, string];
  if (FORBIDDEN.some((pattern) => pattern.test(name))) {
    violations.push(`${name} (in the installed closure, through ${via})`);
    continue;
  }
  const dir = findPackage(from, name);
  if (!dir || visited.has(dir)) continue;
  visited.add(dir);
  const dependency = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
  for (const next of runtimeDependencies(dependency)) walk.push([next, dir, name]);
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  process.exit(1);
}
console.log(`clean: ${seen.size} files, ${visited.size} installed packages`);
