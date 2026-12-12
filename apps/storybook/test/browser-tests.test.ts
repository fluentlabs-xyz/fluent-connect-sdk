/**
 * The stories as browser tests, read from the files that set them up: the Vitest addon and its
 * Playwright provider are declared and loaded, the interactive primitives' `Playground` stories
 * act and assert in a `play` function, CI runs the browser tests on Node 24, the README says how,
 * and the `test` script this file runs under stays a jsdom run that starts no browser. That the
 * preview fails a story on any axe-core violation is in `preview.test.ts`, which imports the
 * preview in jsdom.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import config from "../.storybook/main";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "../..");
const README = readFileSync(path.join(APP_DIR, "README.md"), "utf8");
const MANIFEST = JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const DECLARED = { ...MANIFEST.dependencies, ...MANIFEST.devDependencies };

/** Storybook's packages move in lockstep, so the addon is pinned to the version of `storybook`. */
const STORYBOOK_VERSION = "10.6.9";

/** The primitives a user acts on, by story file. */
const INTERACTIVE = ["Button", "Dialog", "Drawer", "Select", "Switch", "Tabs", "Toast", "Tooltip"];

/** The command CI and the README name for the browser run with coverage. */
const STORIES_WITH_COVERAGE = "pnpm --filter app-storybook run test:stories -- --coverage";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** The `addons` entries that load a package: its name, or a path that ends in it. */
function listed(pkg: string): string[] {
  const [scope, name] = pkg.split("/");
  const asPath = new RegExp(`[\\\\/]${scope}[\\\\/]${name}[\\\\/]?$`);
  return (config.addons ?? [])
    .map((addon) => (typeof addon === "string" ? addon : addon.name))
    .filter((entry) => entry === pkg || asPath.test(entry));
}

describe("the Vitest addon", () => {
  it("is declared in the app's package file at the Storybook version", () => {
    expect(DECLARED["@storybook/addon-vitest"]).toBe(STORYBOOK_VERSION);
  });

  it("is listed once in the addons, by package name or a path to the package", () => {
    expect(listed("@storybook/addon-vitest")).toHaveLength(1);
  });

  it("has a Vitest browser provider on Playwright declared beside it", () => {
    expect(DECLARED).toHaveProperty("@vitest/browser-playwright");
    expect(DECLARED).toHaveProperty("playwright");
  });

  it("is run by a test:stories script that is not the test script", () => {
    expect(MANIFEST.scripts?.["test:stories"]).toEqual(expect.any(String));
    expect(MANIFEST.scripts?.test).not.toContain("test:stories");
  });
});

describe("the test script", () => {
  it("runs this jsdom config, which enables no browser", async () => {
    const vitestConfig = record((await import("../vitest.config")).default);
    const test = record(vitestConfig.test);
    expect(record(test.browser).enabled).not.toBe(true);
    expect(test.projects).toBeUndefined();
    expect(MANIFEST.scripts?.test).not.toMatch(/--browser|--project/);
  });
});

describe("the Playground story of each interactive primitive", () => {
  it.each(INTERACTIVE)(
    "%s has a play function that acts as a user would and asserts",
    async (name) => {
      const module = record(await import(`../src/primitives/${name}.stories.tsx`));
      const play = record(module.Playground).play;
      expect(play, `${name}: Playground.play`).toEqual(expect.any(Function));
      const body = String(play);
      expect(body, `${name}: a user action`).toMatch(
        /userEvent\s*\.\s*(click|dblClick|type|hover|keyboard|tab|selectOptions|pointer)\s*\(/,
      );
      expect(body, `${name}: an assertion`).toMatch(/expect\)?\s*\(/);
    },
  );
});

describe("CI", () => {
  type Step = { run?: string; uses?: string; with?: Record<string, unknown> };
  const workflow = record(
    parse(readFileSync(path.join(REPO_DIR, ".github/workflows/ci.yml"), "utf8")),
  );
  const steps = (record(record(workflow.jobs).stories).steps as Step[] | undefined) ?? [];

  it("installs Playwright Chromium on Node 24, then runs the stories with coverage", () => {
    expect(
      steps.find((step) => step.uses?.startsWith("actions/setup-node@"))?.with?.["node-version"],
    ).toBe(24);
    const install = steps.findIndex((step) =>
      /playwright install\b.*\bchromium\b/.test(step.run ?? ""),
    );
    const run = steps.findIndex((step) => step.run?.trim() === STORIES_WITH_COVERAGE);
    expect(install, "a Node 24 step installing Playwright Chromium").toBeGreaterThanOrEqual(0);
    expect(run, "a Node 24 step running the stories with coverage").toBeGreaterThan(install);
  });
});

describe("Turbo inputs", () => {
  const config = JSON.parse(readFileSync(path.join(APP_DIR, "turbo.json"), "utf8")) as {
    tasks?: Record<string, { inputs?: string[] }>;
  };

  it.each(["build", "test", "typecheck"])("%s changes when aliased source changes", (task) => {
    expect(config.tasks?.[task]?.inputs).toEqual(
      expect.arrayContaining([
        "$TURBO_DEFAULT$",
        "$TURBO_ROOT$/packages/connect/src/**",
        "$TURBO_ROOT$/packages/connect-sdk/src/**",
        "$TURBO_ROOT$/packages/registry/src/**",
      ]),
    );
  });

  it("reruns tests when the CI workflow changes", () => {
    expect(config.tasks?.test?.inputs).toContain("$TURBO_ROOT$/.github/workflows/ci.yml");
  });
});

describe("the README", () => {
  it("says how to run the stories as browser tests locally and what CI runs", () => {
    expect(README).toContain("pnpm --filter app-storybook run test:stories");
    expect(README).toMatch(/playwright install/);
    expect(README).toContain(STORIES_WITH_COVERAGE);
    expect(README).toMatch(/^.*\bCI\b.*$/m);
  });
});
