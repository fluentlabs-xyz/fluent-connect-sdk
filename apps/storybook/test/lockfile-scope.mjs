/**
 * Checks that the worktree's pnpm-lock.yaml differs from HEAD's only in the `apps/storybook`
 * importer, and there only by entries it adds: every other importer is unchanged, and every
 * package and snapshot HEAD's lockfile holds is still there, unchanged. Prints every offender and
 * exits 1 when there is one.
 *
 *   node test/lockfile-scope.mjs      from apps/storybook
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

const APP = "apps/storybook";
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const before = parse(
  execFileSync("git", ["show", "HEAD:pnpm-lock.yaml"], { cwd: root }).toString(),
);
const after = parse(readFileSync(`${root}/pnpm-lock.yaml`, "utf8"));

const offenders = [];
const importers = new Set([
  ...Object.keys(before.importers ?? {}),
  ...Object.keys(after.importers ?? {}),
]);
for (const name of importers) {
  const was = before.importers?.[name];
  const is = after.importers?.[name];
  if (name !== APP) {
    if (!isDeepStrictEqual(was, is)) offenders.push(`importer changed: ${name}`);
    continue;
  }
  for (const [group, deps] of Object.entries(was ?? {})) {
    for (const [dep, entry] of Object.entries(deps ?? {})) {
      if (!isDeepStrictEqual(entry, is?.[group]?.[dep])) {
        offenders.push(`${APP} entry changed or removed: ${group}.${dep}`);
      }
    }
  }
}
for (const section of ["packages", "snapshots"]) {
  for (const [key, entry] of Object.entries(before[section] ?? {})) {
    if (!isDeepStrictEqual(entry, after[section]?.[key])) {
      offenders.push(`${section} entry changed or removed: ${key}`);
    }
  }
}

if (offenders.length > 0) {
  console.log(offenders.join("\n"));
  process.exit(1);
}
