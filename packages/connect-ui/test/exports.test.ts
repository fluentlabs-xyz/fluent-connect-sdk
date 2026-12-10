/**
 * The API lock of `@fluent.xyz/connect-ui`: the names its built root entry exports at runtime
 * and in its declarations. A failure means a change added, renamed or removed a public name.
 * Reads `dist/` as `pnpm --filter @fluent.xyz/connect-ui run build` writes it.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

import { isFile, PACKAGE_ROOT, readJson, TYPE_EXPORTS, VALUE_EXPORTS } from "./harness.ts";

type RootExport = { types?: string; import?: string };

function rootEntry(): { js: string; types: string } {
  const manifestPath = join(PACKAGE_ROOT, "package.json");
  assert.ok(isFile(manifestPath), "packages/connect-ui/package.json does not exist");
  const root = readJson<{ exports?: Record<string, RootExport> }>(manifestPath).exports?.["."];
  assert.ok(root?.import && root.types, 'package.json#exports["."] lacks import or types');
  const js = join(PACKAGE_ROOT, root.import);
  const types = join(PACKAGE_ROOT, root.types);
  assert.ok(isFile(js), `${root.import} is not built`);
  assert.ok(isFile(types), `${root.types} is not built`);
  return { js, types };
}

test("api: the root entry's runtime exports are exactly the seven components", async () => {
  const { js } = rootEntry();
  const module = (await import(pathToFileURL(js).href)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(module).sort(), VALUE_EXPORTS);
  for (const name of VALUE_EXPORTS) {
    const value = module[name];
    assert.ok(
      typeof value === "function" || (typeof value === "object" && value !== null),
      `${name} is not a component`,
    );
  }
});

test("api: the root declarations export the components and exactly their Props types", () => {
  const { types } = rootEntry();
  const program = ts.createProgram([types], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    skipLibCheck: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(types);
  assert.ok(source, "the declarations do not load");
  const symbol = checker.getSymbolAtLocation(source);
  assert.ok(symbol, "the declarations are not a module");
  const names = checker
    .getExportsOfModule(symbol)
    .map((exported) => exported.getName())
    .sort();
  assert.deepEqual(names, [...VALUE_EXPORTS, ...TYPE_EXPORTS].sort());
});
