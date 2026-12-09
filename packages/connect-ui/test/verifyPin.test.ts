/**
 * `scripts/verify-pin.ts` against a pin manifest whose source identity is false: a tree, a dirty
 * state or an upstream the repository does not have. The tarball is packed for real into the OS
 * temp directory; only the manifest's `source` field is altered.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { type PackResult, type PinManifest, packInto, runScript } from "./harness.ts";

let work = "";
let pack: PackResult | undefined;

before(() => {
  work = mkdtempSync(join(tmpdir(), "connect-ui-verify-"));
  pack = packInto(work);
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

function verifyWithSource(name: string, source: Partial<PinManifest["source"]>) {
  assert.ok(pack?.manifest, pack?.error ?? "the pack did not run");
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "pin.json");
  const manifest = { ...pack.manifest, source: { ...pack.manifest.source, ...source } };
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  return runScript("verify-pin.ts", ["--manifest", path, "--tarball", pack.tarball]);
}

test("verify-pin: the unaltered source identity is accepted", () => {
  const verdict = verifyWithSource("same", {});
  assert.equal(verdict.status, 0, verdict.output);
});

test("verify-pin: a manifest claiming another source tree is refused", () => {
  const verdict = verifyWithSource("tree", { tree: "0".repeat(40) });
  assert.notEqual(verdict.status, 0, verdict.output);
  assert.match(verdict.stderr, /source\.tree/);
});

test("verify-pin: a manifest claiming the other dirty state is refused", () => {
  assert.ok(pack?.manifest, pack?.error);
  const verdict = verifyWithSource("dirty", { dirty: !pack.manifest.source.dirty });
  assert.notEqual(verdict.status, 0, verdict.output);
  assert.match(verdict.stderr, /source\.dirty/);
});

test("verify-pin: a manifest claiming another upstream is refused", () => {
  const verdict = verifyWithSource("upstream", { upstream: "origin/fabricated" });
  assert.notEqual(verdict.status, 0, verdict.output);
  assert.match(verdict.stderr, /source\.upstream/);
});
