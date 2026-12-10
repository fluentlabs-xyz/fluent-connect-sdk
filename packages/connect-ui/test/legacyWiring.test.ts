/**
 * Who consumes `@fluent.xyz/connect-ui` inside this repository, and how. The SDK widget bundles
 * the package's built entry, reached by its package name from its private presentation modules
 * only; three demos that read the widget's source declare it for build ordering alone; no other
 * package or demo names it; nothing aliases or copies its source; and the package itself reaches
 * no SDK, auth or controller code. A failure means a change wired a consumer another way.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { isFile, PACKAGE_NAME, REPO_ROOT } from "./harness.ts";

/** The manifests that declare the package, each as a workspace devDependency and nothing else. */
const AUTHORIZED_MANIFESTS = [
  "apps/sdk-showcase/package.json",
  "apps/storybook/package.json",
  "apps/widget-preview/package.json",
  "packages/connect/package.json",
];

/** The SDK modules that import the package: the presentation it forwards to or composes. */
const PRESENTATION_MODULES = [
  "packages/connect/src/components/ConnectBranches.tsx",
  "packages/connect/src/components/InlineConnectModal.tsx",
  "packages/connect/src/components/ReviewDialog.tsx",
  "packages/connect/src/components/ui/button.tsx",
  "packages/connect/src/components/ui/label.tsx",
  "packages/connect/src/components/ui/spinner.tsx",
  "packages/connect/src/styles/globals.css",
];

/**
 * The SDK's build configuration that names the package: tsup bundles its built entry by name, and
 * the font copier resolves its public stylesheet to copy the fonts beside it. Neither is runtime
 * code, and each names only a public entry.
 */
const BUILD_MODULES = [
  "packages/connect/scripts/copy-presentation-fonts.mjs",
  "packages/connect/tsup.config.ts",
];

const CONSUMERS = ["packages/connect", "packages/connect-sdk", "packages/registry", "apps"];

const read = (relative: string) => readFileSync(join(REPO_ROOT, relative), "utf8");

/** Tracked and new files under `paths` whose text matches `pattern`, deleted ones left out. */
function grep(pattern: string, paths: string[]): string[] {
  try {
    return execFileSync("git", ["grep", "--untracked", "-l", "-E", "-e", pattern, "--", ...paths], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean)
      .filter((path) => isFile(join(REPO_ROOT, path)));
  } catch {
    // git grep exits 1 when nothing matches.
    return [];
  }
}

const isTest = (path: string) =>
  /(^|\/)(test|e2e)\//.test(path) || /\.test\.tsx?$/.test(path) || path.endsWith(".md");

const manifests = () =>
  [
    "packages/connect/package.json",
    "packages/connect-sdk/package.json",
    "packages/registry/package.json",
    ...readdirSync(join(REPO_ROOT, "apps")).map((app) => `apps/${app}/package.json`),
  ].filter((path) => isFile(join(REPO_ROOT, path)));

test("legacy: exactly the SDK and the three source-reading demos declare the package", () => {
  const dependents = manifests().filter((path) => read(path).includes(PACKAGE_NAME));
  assert.deepEqual(dependents.sort(), AUTHORIZED_MANIFESTS);
});

test("legacy: each declaration is a workspace devDependency and never a runtime one", () => {
  for (const path of AUTHORIZED_MANIFESTS) {
    const manifest = JSON.parse(read(path)) as Record<string, Record<string, string> | undefined>;
    assert.equal(manifest.devDependencies?.[PACKAGE_NAME], "workspace:*", path);
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      assert.equal(manifest[field]?.[PACKAGE_NAME], undefined, `${path} ${field}`);
    }
  }
});

test("legacy: only the SDK's presentation modules import the package, by its public entries", () => {
  const importers = grep(`["']${PACKAGE_NAME}(/[^"']*)?["']`, CONSUMERS).filter(
    (path) => !isTest(path) && !path.endsWith("package.json"),
  );
  assert.deepEqual(importers.sort(), [...PRESENTATION_MODULES, ...BUILD_MODULES].sort());
  for (const path of [...PRESENTATION_MODULES, ...BUILD_MODULES]) {
    const entries = [...read(path).matchAll(new RegExp(`["'](${PACKAGE_NAME}[^"']*)["']`, "g"))]
      .map((match) => match[1])
      .filter((entry) => entry !== PACKAGE_NAME && entry !== `${PACKAGE_NAME}/styles.css`);
    assert.deepEqual(entries, [], `${path} imports a private entry of the package`);
  }
});

test("legacy: no consumer aliases, imports or copies the package's source", () => {
  assert.deepEqual(
    grep("connect-ui/src|\\.\\./connect-ui/", CONSUMERS).filter((path) => !isTest(path)),
    [],
  );
  // A copied component would carry the package's own export names.
  assert.deepEqual(
    grep(
      "function Fluent(Button|Label|Spinner|Field|ConnectView|ReviewDialog)\\b|const Fluent(Button|Field)\\b",
      ["packages/connect/src", "apps"],
    ).filter((path) => !isTest(path)),
    [],
  );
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
  assert.ok(!config.includes("connect-ui"), "Storybook aliases the presentation package");
});

test("legacy: the package's source reaches no SDK, auth, session or controller code", () => {
  assert.deepEqual(
    grep(
      "@fluent\\.xyz/(connect|connect-sdk|registry)[\"'/]|@privy-io|@zerodev|wagmi|@reown|packages/connect/",
      ["packages/connect-ui/src"],
    ),
    [],
  );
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

test("legacy: the adoption's own checks run in the normal test tasks", () => {
  const workspace = readFileSync(join(REPO_ROOT, "vitest.workspace.ts"), "utf8");
  assert.ok(workspace.includes('"packages/connect"'), "Vitest no longer runs the SDK's project");
  const sdkConfig = readFileSync(join(REPO_ROOT, "packages/connect/vitest.config.ts"), "utf8");
  for (const file of [
    "packages/connect/test/presentationWiring.test.ts",
    "packages/connect/test/presentationArtifact.test.ts",
    "packages/connect/src/components/ReviewDialog.test.tsx",
    "packages/connect/src/components/InlineConnectModal.test.tsx",
  ]) {
    assert.ok(isFile(join(REPO_ROOT, file)), `${file} is missing`);
    const name = file.split("/").at(-1) ?? file;
    assert.ok(!sdkConfig.includes(name), `the SDK's Vitest configuration names ${name}`);
  }
  const scripts = JSON.parse(
    readFileSync(join(REPO_ROOT, "packages/connect-ui/package.json"), "utf8"),
  ).scripts as Record<string, string>;
  for (const file of ["test/legacyWiring.test.ts", "test/docs.test.ts"]) {
    assert.ok(scripts.test?.includes(file), `the package's test script does not run ${file}`);
  }
});
