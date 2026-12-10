/**
 * The external App's exact Vite pin (`test/consumer`): its manifest and its own lockfile name
 * Vite 6.4.4 with the registry's integrity, its lockfile carries a tarball integrity packed after
 * the pre-repair one, and nothing else in either file, in the workspace manifests or in the
 * workspace lockfile moves with it. Reads the committed files only; the install, frozen reinstall,
 * build and browser checks of the same App are `test/browser/consumer.test.ts`.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { PACKAGE_NAME, REPO_ROOT } from "./harness.ts";
import { CONSUMER_FIXTURE } from "./browser/manifest.ts";

const VITE = "6.4.4";

/** `npm view vite@6.4.4 dist.integrity` on the public registry. */
const VITE_INTEGRITY =
  "sha512-xGjU/SyjeNyb0E4KxXBvYz/1C+3JXuujvf2hXNOtnlcE+58o5ajd9N2/n2VhkiJvpCP2qQasnUpx5PXNeI+p1Q==";

/**
 * SHA-256 of the lockfile in `canonical(withoutViteAndPackage(lock))` form: every entry other
 * than Vite's own version and integrity and the vendored package's. A deliberate change to
 * another pin of the App changes this digest with it.
 */
const UNRELATED_LOCK_SHA256 = "d631fb5a14c12ea964db2ae370f6211fe9ca0401da663b024cd81119b5abf7eb";

/**
 * The vendored tarball's integrity in the lockfile before this repair. A changed stylesheet
 * changes the tarball's bytes, so a lockfile still carrying this value was not refreshed from a
 * fresh pack.
 */
const PRE_REPAIR_PACKAGE_INTEGRITY =
  "sha512-O7kPVsfSvb5zBGa3xRkexfEPbqlxPQqICcPJlYecdAXuRRP0R82J7OgLTzomhjBGWmc6XHGiSqIIQrXXv5Yo2A==";

/**
 * Every Vite and Vite plugin specifier the workspace's own manifests declare. The Vite bump is
 * the external App's alone: none of these move with it.
 */
const WORKSPACE_VITE_PINS: Record<string, Record<string, string>> = {
  "package.json": {},
  "packages/connect/package.json": { vite: "6.4.3" },
  "packages/connect-sdk/package.json": {},
  "packages/connect-ui/package.json": {},
  "packages/registry/package.json": {},
  "apps/auth-demo/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/chess/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/erc4626-vault/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/paymaster-transfer/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/sdk-showcase/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/sponsorship-demo/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/storybook/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/style-harness/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
  "apps/widget-preview/package.json": { vite: "^6.3.5", "@vitejs/plugin-react": "^4.5.2" },
};

type Lock = Record<string, unknown>;

function readLock(path: string): Lock {
  return parse(readFileSync(path, "utf8")) as Lock;
}

function record(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>;
}

/** JSON with every object's keys sorted, so equal data gives equal text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The lockfile with the vendored package's entries removed and every Vite version and Vite's
 * integrity replaced by a placeholder: what must stay as it was when only the Vite pin moves.
 */
function withoutViteAndPackage(lock: Lock): unknown {
  const viteRef = /vite@6\.4\.\d+/g;
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") {
      if (key === "vite" && /^6\.4\.\d+$/.test(value)) return "VITE";
      return value.replace(viteRef, "vite@VITE");
    }
    if (Array.isArray(value)) return value.map((item) => walk(item));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
        if (name.startsWith(`${PACKAGE_NAME}@`) || name === PACKAGE_NAME) continue;
        out[name.replace(viteRef, "vite@VITE")] = walk(item, name);
      }
      return out;
    }
    return value;
  };
  const copy = walk(lock) as Lock;
  const importer = record(record(copy.importers)["."]);
  delete record(importer.devDependencies).vite;
  const vitePackage = record(record(copy.packages)["vite@VITE"]);
  if (vitePackage.resolution) record(vitePackage.resolution).integrity = "VITE_INTEGRITY";
  return copy;
}

const manifest = JSON.parse(readFileSync(join(CONSUMER_FIXTURE, "package.json"), "utf8")) as {
  name: string;
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const lockPath = join(CONSUMER_FIXTURE, "pnpm-lock.yaml");

test("manifest: the external App pins Vite 6.4.4 exactly", () => {
  assert.equal(manifest.devDependencies?.vite, VITE);
});

test("manifest: every other pin, script and the package manager stay as they are", () => {
  assert.equal(manifest.name, "connect-ui-consumer");
  assert.equal(manifest.packageManager, "pnpm@9.15.4");
  assert.deepEqual(manifest.scripts, {
    typecheck: "tsc --noEmit -p tsconfig.json",
    build: "vite build",
  });
  assert.deepEqual(manifest.dependencies, {
    "@fluent.xyz/connect-ui": "file:vendor/fluent.xyz-connect-ui-0.1.0.tgz",
    react: "18.3.1",
    "react-dom": "18.3.1",
  });
  const { vite: _vite, ...others } = manifest.devDependencies ?? {};
  assert.deepEqual(others, {
    "@types/react": "18.3.30",
    "@types/react-dom": "18.3.7",
    "@vitejs/plugin-react": "4.7.0",
    playwright: "1.65.1",
    typescript: "5.9.3",
  });
});

test("lock: the App's own lockfile resolves Vite 6.4.4 with the registry's integrity", () => {
  const lock = readLock(lockPath);
  const importer = record(record(lock.importers)["."]);
  assert.deepEqual(record(importer.devDependencies).vite, { specifier: VITE, version: VITE });
  assert.equal(
    record(record(importer.devDependencies)["@vitejs/plugin-react"]).version,
    `4.7.0(vite@${VITE})`,
  );
  const vitePackage = record(record(lock.packages)[`vite@${VITE}`]);
  assert.equal(record(vitePackage.resolution).integrity, VITE_INTEGRITY);
  assert.ok(record(lock.snapshots)[`vite@${VITE}`], `the lockfile has no vite@${VITE} snapshot`);
  const plugin = record(record(lock.snapshots)[`@vitejs/plugin-react@4.7.0(vite@${VITE})`]);
  assert.equal(record(plugin.dependencies).vite, VITE);
});

test("lock: no entry of the App's lockfile still names Vite 6.4.3", () => {
  const text = readFileSync(lockPath, "utf8");
  const stale = text.split("\n").filter((line) => /vite@6\.4\.3|\b6\.4\.3\b/.test(line));
  assert.deepEqual(stale, []);
});

test("lock: every entry other than Vite's and the vendored package's is unchanged", () => {
  const digest = createHash("sha256")
    .update(canonical(withoutViteAndPackage(readLock(lockPath))))
    .digest("hex");
  assert.equal(digest, UNRELATED_LOCK_SHA256);
});

test("lock: the vendored package entry still installs the local tarball by its integrity", () => {
  const lock = readLock(lockPath);
  const importer = record(record(lock.importers)["."]);
  assert.equal(
    record(record(importer.dependencies)[PACKAGE_NAME]).specifier,
    "file:vendor/fluent.xyz-connect-ui-0.1.0.tgz",
  );
  const entry = record(
    record(lock.packages)[`${PACKAGE_NAME}@file:vendor/fluent.xyz-connect-ui-0.1.0.tgz`],
  );
  const resolution = record(entry.resolution);
  assert.match(String(resolution.integrity), /^sha512-[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(resolution.tarball, "file:vendor/fluent.xyz-connect-ui-0.1.0.tgz");
});

test("lock: the vendored package entry carries an integrity packed after the pre-repair one", () => {
  const lock = readLock(lockPath);
  const entry = record(
    record(lock.packages)[`${PACKAGE_NAME}@file:vendor/fluent.xyz-connect-ui-0.1.0.tgz`],
  );
  assert.notEqual(record(entry.resolution).integrity, PRE_REPAIR_PACKAGE_INTEGRITY);
});

test("root: the workspace lockfile has no importer for the external App", () => {
  const root = readLock(join(REPO_ROOT, "pnpm-lock.yaml"));
  const importers = Object.keys(record(root.importers));
  assert.deepEqual(
    importers.filter((path) => path.includes("test/consumer")),
    [],
  );
});

test("root: the workspace manifests keep every Vite pin they declare", () => {
  const pins: Record<string, Record<string, string>> = {};
  for (const path of Object.keys(WORKSPACE_VITE_PINS)) {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    const found: Record<string, string> = {};
    for (const group of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const name of ["vite", "@vitejs/plugin-react"]) {
        const value = manifest[group]?.[name];
        if (value) found[name] = value;
      }
    }
    pins[path] = found;
  }
  assert.deepEqual(pins, WORKSPACE_VITE_PINS);
});

test("root: the workspace lockfile still resolves Vite 6.4.3 only", () => {
  const root = readLock(join(REPO_ROOT, "pnpm-lock.yaml"));
  const vite = Object.keys(record(root.packages)).filter((key) => key.startsWith("vite@"));
  assert.deepEqual(vite, ["vite@6.4.3"]);
});
