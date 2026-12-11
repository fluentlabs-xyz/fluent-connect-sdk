/**
 * Checks that the repository configuration the widget and its demos build and test through is
 * the base revision's, apart from what the package and its adoption add: every lockfile importer
 * but the package's own equals the base's, except that the SDK and the three demos that read its
 * source each gain exactly one `@fluent.xyz/connect-ui` workspace devDependency, linked to the
 * package, in the lockfile and in their manifests; every resolution, the root manifest's scripts,
 * dependencies, overrides and engines, every turbo task, the workspace globs and the Vitest
 * projects stay the base's. The comparison is checked against its own negative controls first.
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
const PACKAGE = "@fluent.xyz/connect-ui";

/** The four adopters, each with the one lockfile entry its importer gains. */
const ADOPTERS: Record<string, { specifier: string; version: string }> = {
  "packages/connect": { specifier: "workspace:*", version: "link:../connect-ui" },
  "apps/sdk-showcase": { specifier: "workspace:*", version: "link:../../packages/connect-ui" },
  "apps/storybook": { specifier: "workspace:*", version: "link:../../packages/connect-ui" },
  "apps/widget-preview": { specifier: "workspace:*", version: "link:../../packages/connect-ui" },
};

/** The dependency fields of a manifest the adoption may touch only by its one addition. */
const MANIFEST_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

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

/**
 * `value` as JSON with every object's keys sorted: two values are the same configuration exactly
 * when their canonical forms are equal, whatever order a tool wrote their keys in. Array order
 * still counts.
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/** Every key either side has whose value the other does not hold unchanged, key order aside. */
export function changedKeys(was: Json, is: Json): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(
    (key) => canonical(was[key]) !== canonical(is[key]),
  );
}

/** `importer` with its `devDependencies` gaining `entry` under the package's name. */
function withLink(importer: Json, entry: unknown): Json {
  const dev = section(importer, "devDependencies");
  return { ...importer, devDependencies: { ...dev, [PACKAGE]: entry } };
}

/**
 * Every lockfile importer that is not as the adoption allows: an adopter must equal its base
 * importer plus exactly its link, every other importer but the package's own must equal its base.
 */
export function importerDrift(was: Json, is: Json): string[] {
  const legacy = (key: string) => key !== OWN_IMPORTER && !key.startsWith(`${OWN_IMPORTER}/`);
  const drift: string[] = [];
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (!legacy(key)) continue;
    const before = was[key] as Json | undefined;
    const link = ADOPTERS[key];
    const expected = before && link ? withLink(before, link) : before;
    if (canonical(expected) !== canonical(is[key])) drift.push(key);
  }
  return drift;
}

/** Every dependency field of an adopter's manifest that is not its base's plus the one addition. */
export function manifestDrift(path: string, was: Json, is: Json): string[] {
  const drift: string[] = [];
  for (const field of MANIFEST_FIELDS) {
    const expected = { ...section(was, field) };
    if (field === "devDependencies" && path in MANIFEST_ADOPTERS) expected[PACKAGE] = "workspace:*";
    if (canonical(expected) !== canonical(section(is, field))) drift.push(`${path} ${field}`);
  }
  return drift;
}

const MANIFEST_ADOPTERS: Record<string, true> = Object.fromEntries(
  Object.keys(ADOPTERS).map((key) => [`${key}/package.json`, true]),
);

test("legacy: the importer comparison refuses every change but the four links", () => {
  const sdk = { devDependencies: { tsup: { specifier: "^8", version: "8.5.0" } } };
  const app = { dependencies: { react: { specifier: "^18", version: "18.3.1" } } };
  const was: Json = {
    "packages/connect": sdk,
    "apps/storybook": app,
    "apps/sdk-showcase": app,
    "apps/widget-preview": app,
    "apps/chess": app,
    "packages/connect-ui": {},
  };
  const adopted: Json = {
    ...was,
    "packages/connect": withLink(sdk, ADOPTERS["packages/connect"]),
    "apps/storybook": withLink(app, ADOPTERS["apps/storybook"]),
    "apps/sdk-showcase": withLink(app, ADOPTERS["apps/sdk-showcase"]),
    "apps/widget-preview": withLink(app, ADOPTERS["apps/widget-preview"]),
    "packages/connect-ui": { dependencies: { clsx: { specifier: "^2", version: "2.1.1" } } },
  };
  assert.deepEqual(importerDrift(was, adopted), []);
  // A missing link, a wrong link, a changed or removed entry, an unrelated addition, an
  // unrelated importer's change and a new importer are each refused.
  assert.deepEqual(importerDrift(was, { ...adopted, "apps/storybook": app }), ["apps/storybook"]);
  assert.deepEqual(
    importerDrift(was, {
      ...adopted,
      "apps/storybook": withLink(app, { specifier: "workspace:*", version: "link:../connect-ui" }),
    }),
    ["apps/storybook"],
  );
  assert.deepEqual(
    importerDrift(was, {
      ...adopted,
      "packages/connect": withLink(
        { devDependencies: { tsup: { specifier: "^8", version: "8.6.0" } } },
        ADOPTERS["packages/connect"],
      ),
    }),
    ["packages/connect"],
  );
  assert.deepEqual(
    importerDrift(was, {
      ...adopted,
      "packages/connect": withLink({}, ADOPTERS["packages/connect"]),
    }),
    ["packages/connect"],
  );
  assert.deepEqual(
    importerDrift(was, {
      ...adopted,
      "apps/widget-preview": {
        ...(adopted["apps/widget-preview"] as Json),
        dependencies: {
          react: app.dependencies.react,
          zod: { specifier: "^3", version: "3.25.76" },
        },
      },
    }),
    ["apps/widget-preview"],
  );
  assert.deepEqual(
    importerDrift(was, { ...adopted, "apps/chess": withLink(app, ADOPTERS["apps/storybook"]) }),
    ["apps/chess"],
  );
  assert.deepEqual(importerDrift(was, { ...adopted, "apps/new": app }), ["apps/new"]);
});

test("legacy: the manifest comparison refuses every dependency change but the one addition", () => {
  const was = { devDependencies: { tsup: "^8.5.0" }, dependencies: { clsx: "^2.1.1" } };
  const path = "packages/connect/package.json";
  const adopted = { ...was, devDependencies: { ...was.devDependencies, [PACKAGE]: "workspace:*" } };
  assert.deepEqual(manifestDrift(path, was, adopted), []);
  assert.deepEqual(manifestDrift(path, was, was), [`${path} devDependencies`]);
  assert.deepEqual(
    manifestDrift(path, was, {
      ...adopted,
      dependencies: { [PACKAGE]: "workspace:*", clsx: "^2.1.1" },
    }),
    [`${path} dependencies`],
  );
  assert.deepEqual(
    manifestDrift(path, was, {
      ...adopted,
      devDependencies: { tsup: "^8.6.0", [PACKAGE]: "workspace:*" },
    }),
    [`${path} devDependencies`],
  );
  assert.deepEqual(manifestDrift("apps/chess/package.json", was, adopted), [
    "apps/chess/package.json devDependencies",
  ]);
});

test("legacy: key order is not a change, and nothing else is ignored with it", () => {
  const link = ADOPTERS["apps/storybook"];
  const was: Json = {
    "apps/storybook": {
      dependencies: { react: { specifier: "^18", version: "18.3.1" } },
      devDependencies: { vite: { specifier: "^6", version: "6.4.3" } },
    },
  };
  // pnpm writes the new link in name order, ahead of the entries the base had.
  const reordered: Json = {
    "apps/storybook": {
      devDependencies: { [PACKAGE]: link, vite: { version: "6.4.3", specifier: "^6" } },
      dependencies: { react: { version: "18.3.1", specifier: "^18" } },
    },
  };
  assert.deepEqual(importerDrift(was, reordered), []);
  assert.deepEqual(
    importerDrift(was, {
      "apps/storybook": {
        devDependencies: { [PACKAGE]: link, vite: { version: "6.4.4", specifier: "^6" } },
        dependencies: { react: { version: "18.3.1", specifier: "^18" } },
      },
    }),
    ["apps/storybook"],
  );
  const path = "apps/storybook/package.json";
  const manifest = { devDependencies: { vite: "^6.4.3", zod: "^4" } };
  assert.deepEqual(
    manifestDrift(path, manifest, {
      devDependencies: { [PACKAGE]: "workspace:*", zod: "^4", vite: "^6.4.3" },
    }),
    [],
  );
  assert.deepEqual(
    manifestDrift(path, manifest, {
      devDependencies: { [PACKAGE]: "workspace:^", zod: "^4", vite: "^6.4.3" },
    }),
    [`${path} devDependencies`],
  );
  assert.deepEqual(changedKeys({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), []);
  assert.deepEqual(changedKeys({ a: [1, 2] }, { a: [2, 1] }), ["a"]);
  // A key only the working tree has, such as a new script, task or resolution, is a change.
  assert.deepEqual(changedKeys({ a: 1 }, { a: 1, b: 2 }), ["b"]);
  assert.deepEqual(changedKeys({ a: 1, b: 2 }, { a: 1 }), ["b"]);
});

test("legacy: the base revision is given and resolves", () => {
  assert.notEqual(base, "", "usage: legacyBaseline.ts <base revision>");
  execFileSync("git", ["rev-parse", "--verify", `${base}^{commit}`], { cwd: REPO_ROOT });
});

test("legacy: every lockfile importer is the base's, the four adopters gaining only their link", () => {
  const was = section(parse(atBase("pnpm-lock.yaml")) as Json, "importers");
  const is = section(parse(now("pnpm-lock.yaml")) as Json, "importers");
  assert.deepEqual(importerDrift(was, is), []);
});

test("legacy: every package and demo manifest keeps the base's dependencies but the one addition", () => {
  const paths = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", base, "--", "packages", "apps"],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter((path) => /^(packages|apps)\/[^/]+\/package\.json$/.test(path))
    .filter((path) => path !== `${OWN_IMPORTER}/package.json`);
  const drift = paths.flatMap((path) =>
    manifestDrift(path, JSON.parse(atBase(path)) as Json, JSON.parse(now(path)) as Json),
  );
  assert.deepEqual(drift, []);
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
