/**
 * Checks a tarball of `@fluent.xyz/connect-ui` against the pin manifest `pack.ts` wrote for it:
 *
 *   node --experimental-strip-types scripts/verify-pin.ts --manifest <pin.json> --tarball <tgz>
 *
 * The tarball's SHA-256 and integrity, its file name, the name, version, dependencies and peers
 * packed inside it, and the whole source identity (the commit, which must be the repository's
 * `HEAD`, the working tree, the dirty state and the branch's upstream, recomputed from Git) all have
 * to match the manifest. Exits 0 when they do and 1 naming each mismatch otherwise.
 */
import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

import { digests, type PinManifest, readPackedManifest, sourceState } from "./pin.ts";

const { values } = parseArgs({
  options: { manifest: { type: "string" }, tarball: { type: "string" } },
});
if (!values.manifest || !values.tarball) {
  console.error("usage: verify-pin.ts --manifest <pin.json> --tarball <tgz>");
  process.exit(1);
}

const pin = JSON.parse(readFileSync(values.manifest, "utf8")) as PinManifest;
const actual = digests(readFileSync(values.tarball));
const packed = readPackedManifest(values.tarball);
const source = sourceState();

const mismatches = [
  ["sha256", pin.sha256, actual.sha256],
  ["integrity", pin.integrity, actual.integrity],
  ["tarball", pin.tarball, basename(values.tarball)],
  ["name", pin.name, packed.name],
  ["version", pin.version, packed.version],
  ["dependencies", pin.dependencies, packed.dependencies ?? {}],
  ["peerDependencies", pin.peerDependencies, packed.peerDependencies ?? {}],
  ["source.commit", pin.source?.commit, source.commit],
  ["source.tree", pin.source?.tree, source.tree],
  ["source.dirty", pin.source?.dirty, source.dirty],
  ["source.upstream", pin.source?.upstream, source.upstream],
].filter(([, expected, found]) => !isDeepStrictEqual(expected, found));

for (const [field, expected, found] of mismatches) {
  console.error(
    `${field}: the pin says ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`,
  );
}
if (mismatches.length > 0) process.exit(1);
console.log(`verified ${pin.name}@${pin.version} ${pin.integrity}`);
