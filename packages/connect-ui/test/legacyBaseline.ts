/**
 * Checks that the repository configuration the widget and its demos build and test through is
 * the base revision's, apart from what adding `@fluent.xyz/connect-ui` adds: every lockfile
 * importer but the package's own, every resolution, the root manifest's scripts, dependencies,
 * overrides and engines, every turbo task, the workspace globs and the Vitest projects.
 *
 *   node --experimental-strip-types packages/connect-ui/test/legacyBaseline.ts <base revision>
 *
 * Reads the base from Git and the working tree from disk; writes nothing. Exits 1 on any
 * difference, as every node:test run does.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { REPO_ROOT } from "./harness.ts";

const base = process.argv[2] ?? "";
const OWN_IMPORTER = "packages/connect-ui";

function atBase(path: string): string {
  return execFileSync("git", ["show", `${base}:${path}`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
}

function now(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

type Json = Record<string, unknown>;

function section(document: Json, key: string): Json {
  return (document[key] ?? {}) as Json;
}

/** Every key of `was` whose value `is` does not hold unchanged. */
function changedKeys(was: Json, is: Json): string[] {
  return Object.keys(was).filter((key) => JSON.stringify(was[key]) !== JSON.stringify(is[key]));
}

test("legacy: the base revision is given and resolves", () => {
  assert.notEqual(base, "", "usage: legacyBaseline.ts <base revision>");
  execFileSync("git", ["rev-parse", "--verify", `${base}^{commit}`], { cwd: REPO_ROOT });
});

test("legacy: every lockfile importer but the package's own is the base's", () => {
  const was = section(parse(atBase("pnpm-lock.yaml")) as Json, "importers");
  const is = section(parse(now("pnpm-lock.yaml")) as Json, "importers");
  const legacy = (key: string) => key !== OWN_IMPORTER && !key.startsWith(`${OWN_IMPORTER}/`);
  const added = Object.keys(is).filter((key) => legacy(key) && !(key in was));
  assert.deepEqual(changedKeys(was, is).filter(legacy), []);
  assert.deepEqual(added, []);
});

test("legacy: every package and snapshot the base resolves is resolved the same way", () => {
  const was = parse(atBase("pnpm-lock.yaml")) as Json;
  const is = parse(now("pnpm-lock.yaml")) as Json;
  for (const key of ["lockfileVersion", "settings", "overrides"]) {
    assert.deepEqual(is[key], was[key], `the lockfile's ${key} changed`);
  }
  for (const key of ["packages", "snapshots"]) {
    assert.deepEqual(changedKeys(section(was, key), section(is, key)), [], `${key} changed`);
  }
});

test("legacy: the root manifest keeps the base's scripts, dependencies, overrides and engines", () => {
  const was = JSON.parse(atBase("package.json")) as Json;
  const is = JSON.parse(now("package.json")) as Json;
  for (const key of ["scripts", "devDependencies", "dependencies", "engines"]) {
    assert.deepEqual(changedKeys(section(was, key), section(is, key)), [], `${key} changed`);
  }
  assert.deepEqual(section(is, "pnpm"), section(was, "pnpm"));
  assert.equal(is.packageManager, was.packageManager);
  assert.equal(is.type, was.type);
});

test("legacy: turbo.json keeps every task the base defines", () => {
  const was = JSON.parse(atBase("turbo.json")) as Json;
  const is = JSON.parse(now("turbo.json")) as Json;
  assert.deepEqual(changedKeys(section(was, "tasks"), section(is, "tasks")), []);
});

test("legacy: the workspace globs are the base's", () => {
  assert.equal(now("pnpm-workspace.yaml"), atBase("pnpm-workspace.yaml"));
});

test("legacy: Vitest still runs every project the base runs", () => {
  const projects = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
  const is = projects(now("vitest.workspace.ts"));
  const lost = projects(atBase("vitest.workspace.ts")).filter((p) => !is.includes(p));
  assert.deepEqual(lost, []);
});
