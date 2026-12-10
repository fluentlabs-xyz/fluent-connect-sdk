/**
 * The packed artifact of `@fluent.xyz/connect-ui`, read from the tarball `scripts/pack.ts`
 * writes: its manifest, the files its exports name, its stylesheet and fonts, and the package
 * validation of `lint:pack`. Nothing is faked; the tarball is extracted into the OS temp
 * directory.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { after, before, test } from "node:test";

import {
  isFile,
  listFiles,
  PACKAGE_NAME,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
  type PackResult,
  packInto,
  readJson,
  run,
  satisfiesRange,
  TYPE_EXPORTS,
  VALUE_EXPORTS,
} from "./harness.ts";

type PackedManifest = {
  name?: string;
  version?: string;
  type?: string;
  license?: string;
  exports?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  publishConfig?: { access?: string; registry?: string };
  scripts?: Record<string, string>;
};

let work = "";
let pack: PackResult | undefined;

before(() => {
  work = mkdtempSync(join(tmpdir(), "connect-ui-pack-"));
  pack = packInto(work);
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/** The extracted `package/` directory, once the pack has succeeded. */
function packed(): string {
  assert.ok(pack, "the pack did not run");
  assert.equal(pack.error, undefined, pack.error);
  return pack.extracted;
}

function packedManifest(): PackedManifest {
  return readJson<PackedManifest>(join(packed(), "package.json"));
}

/** Every file path an `exports` value names, through nested conditions. */
function exportTargets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(exportTargets);
  return [];
}

function exportTarget(subpath: string, condition: "import" | "types"): string {
  const entry = packedManifest().exports?.[subpath];
  if (typeof entry === "string") return entry;
  const target = (entry as Record<string, unknown> | undefined)?.[condition];
  assert.equal(typeof target, "string", `exports["${subpath}"] has no "${condition}" path`);
  return target as string;
}

function stylesheet(): { path: string; text: string } {
  const path = join(packed(), exportTarget("./styles.css", "import"));
  assert.ok(isFile(path), `the styles.css export names ${path}, which is not in the tarball`);
  return { path, text: readFileSync(path, "utf8") };
}

test("package: the tarball's manifest names @fluent.xyz/connect-ui 0.1.0 as a public ESM package", () => {
  const manifest = packedManifest();
  assert.equal(manifest.name, PACKAGE_NAME);
  assert.equal(manifest.version, PACKAGE_VERSION);
  assert.equal(manifest.type, "module");
  assert.equal(manifest.license, "Apache-2.0");
  assert.equal(manifest.publishConfig?.access, "public");
  assert.equal(manifest.publishConfig?.registry, "https://registry.npmjs.org/");
});

test("package: the exports are exactly the root entry, ./styles.css and ./package.json", () => {
  const exportsField = packedManifest().exports ?? {};
  assert.deepEqual(Object.keys(exportsField).sort(), [".", "./package.json", "./styles.css"]);
  exportTarget(".", "import");
  exportTarget(".", "types");
});

test("package: every file the exports name is in the tarball", () => {
  const root = packed();
  const missing = exportTargets(packedManifest().exports).filter(
    (target) => !isFile(join(root, target)),
  );
  assert.deepEqual(missing, []);
});

test("package: the root entry is an ES module of React components with declarations for each", () => {
  const root = packed();
  const js = readFileSync(join(root, exportTarget(".", "import")), "utf8");
  assert.match(js, /\bexport\s*\{|\bexport\s+(?:function|const)\b/);
  assert.doesNotMatch(js, /\brequire\(|module\.exports/);
  assert.match(
    js,
    /from\s*["']react(?:\/jsx-runtime)?["']/,
    "the root entry does not import React",
  );
  const types = readFileSync(join(root, exportTarget(".", "types")), "utf8");
  for (const name of [...VALUE_EXPORTS, ...TYPE_EXPORTS]) {
    assert.match(types, new RegExp(`\\b${name}\\b`), `the root declarations do not name ${name}`);
  }
});

test("package: React and react-dom are peers whose ranges accept React 18 and refuse 17", () => {
  const manifest = packedManifest();
  for (const name of ["react", "react-dom"]) {
    const range = manifest.peerDependencies?.[name];
    assert.equal(typeof range, "string", `${name} is not a peer dependency`);
    assert.equal(
      satisfiesRange("18.3.1", range as string),
      true,
      `${name}@${range} refuses 18.3.1`,
    );
    assert.equal(
      satisfiesRange("18.0.0", range as string),
      true,
      `${name}@${range} refuses 18.0.0`,
    );
    assert.equal(satisfiesRange("17.0.2", range as string), false, `${name}@${range} accepts 17`);
    assert.equal(manifest.dependencies?.[name], undefined, `${name} is a dependency`);
  }
});

test("package: the source manifest names the package and declares the packed exports", () => {
  const source = join(PACKAGE_ROOT, "package.json");
  assert.ok(isFile(source), "packages/connect-ui/package.json does not exist");
  const manifest = readJson<PackedManifest>(source);
  assert.equal(manifest.name, PACKAGE_NAME);
  assert.equal(manifest.version, PACKAGE_VERSION);
  assert.deepEqual(manifest.exports, packedManifest().exports);
});

test("package: no workspace: or file: specifier remains in the packed manifest", () => {
  const text = readFileSync(join(packed(), "package.json"), "utf8");
  assert.doesNotMatch(text, /workspace:/);
  assert.doesNotMatch(text, /"(?:file|link):/);
});

test("package: every bare import of the packed JavaScript is a declared dependency or peer", () => {
  const root = packed();
  const manifest = packedManifest();
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const undeclared = new Set<string>();
  for (const file of listFiles(root).filter((f) => /\.m?js$/.test(f))) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"'./][^"']*)["']/g)) {
      const specifier = match[1] ?? "";
      const name = specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : (specifier.split("/")[0] ?? "");
      if (!declared.has(name)) undeclared.add(`${file}: ${specifier}`);
    }
  }
  assert.deepEqual([...undeclared], []);
});

test("package: the source manifest declares the build, check, pack and pin scripts", () => {
  const source = join(PACKAGE_ROOT, "package.json");
  assert.ok(isFile(source), "packages/connect-ui/package.json does not exist");
  const scripts = readJson<PackedManifest>(source).scripts ?? {};
  for (const name of [
    "build",
    "typecheck",
    "test",
    "lint:pack",
    "test:artifact",
    "test:consumer-browser",
    "pack:pin",
    "verify:pin",
  ]) {
    assert.equal(typeof scripts[name], "string", `package.json has no ${name} script`);
  }
});

test("package: lint:pack validates the package and exits 0", () => {
  packed();
  const result = run("pnpm", ["--filter", PACKAGE_NAME, "run", "lint:pack"], PACKAGE_ROOT);
  assert.equal(result.status, 0, result.output);
});

test("css: the stylesheet is compiled, scoped under .fluent-root and free of imports", () => {
  const { text } = stylesheet();
  assert.ok(text.includes(".fluent-root"), "the stylesheet has no .fluent-root scope");
  assert.doesNotMatch(text, /@import\b/);
  assert.doesNotMatch(text, /@tailwind\b|@source\b|@apply\b/);
});

test("css: the stylesheet omits the Privy theme and the RainbowKit and bridge styles", () => {
  const { text } = stylesheet();
  assert.doesNotMatch(text, /privy/i);
  assert.doesNotMatch(text, /rainbow|data-rk/i);
  assert.doesNotMatch(text, /swapper|bridge/i);
});

test("css: every url() of the stylesheet is a packed file beside it, never a remote one", () => {
  const { path, text } = stylesheet();
  const root = packed();
  const urls = [...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1] ?? "");
  const unresolved = urls
    .filter((url) => !url.startsWith("data:") && !url.startsWith("#"))
    .filter((url) => {
      if (/^(?:[a-z]+:)?\/\//i.test(url) || url.startsWith("/")) return true;
      const file = normalize(join(dirname(path), url.split(/[?#]/)[0] ?? ""));
      return !file.startsWith(root) || !isFile(file);
    });
  assert.deepEqual(unresolved, []);
});

test("css: the Fluent Inter faces point at packed woff2 files, shipped with their license", () => {
  const { path, text } = stylesheet();
  assert.match(text, /@font-face\s*\{[^}]*font-family:\s*["']?Fluent Inter/);
  const fonts = [...text.matchAll(/url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/g)].map(
    (m) => m[1] ?? "",
  );
  assert.ok(fonts.length >= 2, `the stylesheet references ${fonts.length} woff2 files`);
  for (const font of fonts) {
    assert.ok(isFile(join(dirname(path), font)), `${font} is not in the tarball`);
  }
  const licenses = listFiles(packed()).filter((f) => f.endsWith("LICENSE-Inter.txt"));
  assert.equal(licenses.length, 1, "the tarball has no LICENSE-Inter.txt");
  const license = readFileSync(join(packed(), licenses[0] ?? ""), "utf8");
  assert.match(license, /SIL OPEN FONT LICENSE/i);
});

test("css: the packed JavaScript imports no stylesheet", () => {
  const root = packed();
  const offenders = listFiles(root)
    .filter((f) => /\.m?js$/.test(f))
    .filter((f) => /["'][^"']+\.css["']/.test(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(offenders, []);
});
