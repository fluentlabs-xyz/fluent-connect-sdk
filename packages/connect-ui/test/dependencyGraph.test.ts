/**
 * `scripts/check-dependency-graph.ts <packageDir>`, the allowlist check of a package's runtime
 * graph: it follows the files the package's exports name (JavaScript, declarations and CSS)
 * through their relative imports, and every package they import through its installed
 * `dependencies` and `peerDependencies`. It exits 0 for a clean graph and 1 with each offending
 * specifier on stderr otherwise.
 *
 * The fixtures are small packages written into the OS temp directory, each with its own
 * `node_modules`, so the closure the checker walks is the one written here. The last case runs the
 * checker on the built package itself.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";

import { isFile, PACKAGE_ROOT, type RunResult, runScript } from "./harness.ts";

const CHECKER = join(PACKAGE_ROOT, "scripts", "check-dependency-graph.ts");

let work = "";

before(() => {
  work = mkdtempSync(join(tmpdir(), "connect-ui-graph-"));
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

type Files = Record<string, string>;

const SAFE_INDEX = [
  'import { jsx } from "react/jsx-runtime";',
  'import { clsx } from "clsx";',
  'import { label } from "./label.js";',
  "export function FluentBadge(props) {",
  '  return jsx("span", { className: clsx("fluent-badge", props.className), children: label });',
  "}",
].join("\n");

/** A package the allowlist accepts: React as a peer, clsx as a dependency, one stylesheet. */
function safePackage(): Files {
  return {
    "package.json": JSON.stringify({
      name: "fixture-ui",
      version: "0.0.0",
      type: "module",
      exports: {
        ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
        "./styles.css": "./dist/styles.css",
        "./package.json": "./package.json",
      },
      dependencies: { clsx: "2.1.1" },
      peerDependencies: { react: ">=18" },
    }),
    "dist/index.js": SAFE_INDEX,
    "dist/label.js": 'export const label = "Fluent";\n',
    "dist/index.d.ts": [
      'import type { ReactNode } from "react";',
      "export declare function FluentBadge(props: { className?: string }): ReactNode;",
    ].join("\n"),
    "dist/styles.css": ".fluent-root .fluent-badge { color: red; }\n",
    "node_modules/clsx/package.json": JSON.stringify({ name: "clsx", version: "2.1.1" }),
    "node_modules/react/package.json": JSON.stringify({ name: "react", version: "18.3.1" }),
  };
}

/** Writes `files` as a package directory named `name` and returns its path. */
function writePackage(name: string, files: Files): string {
  const root = join(work, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function check(dir: string): RunResult {
  assert.ok(isFile(CHECKER), "scripts/check-dependency-graph.ts does not exist");
  return runScript("check-dependency-graph.ts", [dir]);
}

function expectClean(name: string, files: Files) {
  const result = check(writePackage(name, files));
  assert.equal(result.status, 0, result.output);
}

function expectRefused(name: string, files: Files, offender: string) {
  const result = check(writePackage(name, files));
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.stderr.includes(offender),
    `the refusal does not name ${offender}:\n${result.output}`,
  );
}

test("graph: a package of allowlisted imports passes", () => {
  expectClean("safe", safePackage());
});

test("graph: an import cycle between the package's own modules passes and terminates", () => {
  expectClean("cycle", {
    ...safePackage(),
    "dist/label.js": 'import "./index.js";\nexport const label = "Fluent";\n',
  });
});

test("graph: a forbidden package named only in strings and comments passes", () => {
  expectClean("text-only", {
    ...safePackage(),
    "dist/label.js": [
      "// The widget's own login goes through @privy-io/react-auth and wagmi.",
      "export const note = 'import(\"@privy-io/react-auth\")';",
      'export const label = "from \\"viem\\"";',
    ].join("\n"),
  });
});

test("graph: a direct runtime import of a forbidden package is refused", () => {
  const files = safePackage();
  expectRefused(
    "direct",
    {
      ...files,
      "dist/label.js":
        'import { usePrivy } from "@privy-io/react-auth";\nexport const label = usePrivy;\n',
    },
    "@privy-io/react-auth",
  );
});

test("graph: a re-export through export * deep in the module graph is refused", () => {
  expectRefused(
    "reexport",
    {
      ...safePackage(),
      "dist/label.js": 'export * from "./deep/wallet.js";\nexport const label = "Fluent";\n',
      "dist/deep/wallet.js": 'export * from "wagmi";\n',
    },
    "wagmi",
  );
});

test("graph: a dynamic import of a forbidden package is refused", () => {
  expectRefused(
    "dynamic",
    {
      ...safePackage(),
      "dist/label.js": [
        'export const label = "Fluent";',
        'export const loadClient = () => import("viem");',
      ].join("\n"),
    },
    "viem",
  );
});

test("graph: a type import of a private SDK package in the declarations is refused", () => {
  expectRefused(
    "type-import",
    {
      ...safePackage(),
      "dist/index.d.ts": [
        'import type { ReactNode } from "react";',
        'import type { FluentNetwork } from "@fluent.xyz/connect-sdk";',
        "export declare function FluentBadge(props: { network?: FluentNetwork }): ReactNode;",
      ].join("\n"),
    },
    "@fluent.xyz/connect-sdk",
  );
});

test("graph: a re-export of the SDK widget package is refused", () => {
  expectRefused(
    "sdk-reexport",
    {
      ...safePackage(),
      "dist/label.js": [
        'export { useFluentWidget } from "@fluent.xyz/connect";',
        'export const label = "Fluent";',
      ].join("\n"),
    },
    "@fluent.xyz/connect",
  );
});

test("graph: a relative import escaping into a sibling package's source is refused", () => {
  expectRefused(
    "sibling",
    {
      ...safePackage(),
      "dist/label.js": [
        'import "../../connect/src/widget/privyAdapter.js";',
        'export const label = "Fluent";',
      ].join("\n"),
    },
    "privyAdapter",
  );
});

test("graph: a source alias specifier is refused", () => {
  expectRefused(
    "alias",
    {
      ...safePackage(),
      "dist/label.js": 'export { cn } from "@/lib/utils";\nexport const label = "Fluent";\n',
    },
    "@/lib/utils",
  );
});

test("graph: an import of a package outside the allowlist is refused", () => {
  expectRefused(
    "unlisted",
    {
      ...safePackage(),
      "dist/label.js": 'import pad from "left-pad";\nexport const label = pad("Fluent", 8);\n',
      "node_modules/left-pad/package.json": JSON.stringify({ name: "left-pad", version: "1.3.0" }),
    },
    "left-pad",
  );
});

test("graph: a forbidden package in an allowlisted dependency's closure is refused", () => {
  expectRefused(
    "transitive",
    {
      ...safePackage(),
      "node_modules/clsx/package.json": JSON.stringify({
        name: "clsx",
        version: "2.1.1",
        dependencies: { "@zerodev/sdk": "5.5.10" },
      }),
      "node_modules/@zerodev/sdk/package.json": JSON.stringify({
        name: "@zerodev/sdk",
        version: "5.5.10",
      }),
    },
    "@zerodev/sdk",
  );
});

test("graph: a stylesheet importing the RainbowKit styles is refused", () => {
  expectRefused(
    "css-import",
    {
      ...safePackage(),
      "dist/styles.css": [
        '@import "@rainbow-me/rainbowkit/styles.css";',
        ".fluent-root .fluent-badge { color: red; }",
      ].join("\n"),
    },
    "@rainbow-me/rainbowkit",
  );
});

test("graph: the built @fluent.xyz/connect-ui and its installed closure pass", () => {
  assert.ok(
    isFile(join(PACKAGE_ROOT, "package.json")),
    "packages/connect-ui/package.json is missing",
  );
  const result = check(PACKAGE_ROOT);
  assert.equal(result.status, 0, result.output);
});
