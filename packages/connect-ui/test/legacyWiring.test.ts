/**
 * The widget and its demos do not consume `@fluent.xyz/connect-ui`: they keep rendering the
 * widget's own components from `packages/connect/src`, as Storybook's aliases wire them. A
 * failure means a change rewired a legacy consumer onto the presentation package.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { isFile, REPO_ROOT } from "./harness.ts";

const LEGACY = ["packages/connect", "packages/connect-sdk", "packages/registry", "apps"];

const read = (relative: string) => readFileSync(join(REPO_ROOT, relative), "utf8");

test("legacy: no tracked or new file of the widget, its packages or the demos names connect-ui", () => {
  let found = "";
  try {
    found = execFileSync(
      "git",
      ["grep", "--untracked", "-l", "-e", "connect-ui", "--", ...LEGACY],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
  } catch {
    // git grep exits 1 when nothing matches.
  }
  assert.equal(found.trim(), "");
});

test("legacy: Storybook still aliases the widget's components and styles to their source", () => {
  const config = read("apps/storybook/vite.config.ts");
  for (const target of [
    'source("connect/src/styles/globals.css")',
    '"connect/src/widget/portalContainer.tsx"',
    'source("connect/src/components/ui")',
    'source("connect/src/components")',
  ]) {
    assert.ok(config.includes(target), `apps/storybook/vite.config.ts lost ${target}`);
  }
});

test("legacy: no package or demo manifest depends on @fluent.xyz/connect-ui", () => {
  const manifests = [
    "packages/connect/package.json",
    "packages/connect-sdk/package.json",
    "packages/registry/package.json",
    ...readdirSync(join(REPO_ROOT, "apps")).map((app) => `apps/${app}/package.json`),
  ].filter((path) => isFile(join(REPO_ROOT, path)));
  const dependents = manifests.filter((path) => read(path).includes("@fluent.xyz/connect-ui"));
  assert.deepEqual(dependents, []);
});

test("legacy: Vitest still runs the widget's and the demos' projects", () => {
  const workspace = read("vitest.workspace.ts");
  for (const project of [
    "packages/connect",
    "packages/connect-sdk",
    "packages/registry",
    "apps/sponsorship-demo",
    "apps/chess",
    "apps/paymaster-transfer",
  ]) {
    assert.ok(workspace.includes(`"${project}"`), `vitest.workspace.ts lost ${project}`);
  }
});
