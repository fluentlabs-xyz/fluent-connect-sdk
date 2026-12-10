/**
 * The pin manifest `scripts/pack.ts` writes beside the tarball, `scripts/verify-pin.ts`, which
 * recomputes it, and `provenance.json`, the record of the SDK files the package is derived
 * from. Altered tarballs and manifests are written into the OS temp directory; Git is read, never
 * written.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  isFile,
  PACKAGE_NAME,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
  type PackResult,
  type PinManifest,
  packInto,
  readJson,
  REPO_ROOT,
  run,
  runScript,
  sha256Hex,
  sha512Integrity,
  TARBALL_NAME,
  UPSTREAM_COMMIT,
} from "./harness.ts";

type Provenance = {
  upstream?: { repository?: string; commit?: string };
  files?: Array<{ source?: string; sha256?: string; derived?: string[] }>;
};

/** The SDK files the presentation code, styles and fonts must be traced to. */
const REQUIRED_SOURCES = [
  "packages/connect/src/components/ui/button.tsx",
  "packages/connect/src/components/ui/field.tsx",
  "packages/connect/src/components/ui/label.tsx",
  "packages/connect/src/components/ui/spinner.tsx",
  "packages/connect/src/components/ReviewDialog.tsx",
  "packages/connect/src/widget/portalContainer.tsx",
  "packages/connect/src/styles/theme.css",
  "packages/connect/src/styles/widget-base.css",
  "packages/connect/src/styles/fonts.css",
  "packages/connect/src/styles/fonts/LICENSE-Inter.txt",
  "packages/connect/src/styles/fonts/inter-latin-wght-normal.woff2",
  "packages/connect/src/styles/fonts/inter-latin-ext-wght-normal.woff2",
];

let work = "";
let pack: PackResult | undefined;

before(() => {
  work = mkdtempSync(join(tmpdir(), "connect-ui-pin-"));
  pack = packInto(work);
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

function packed(): { pack: PackResult; manifest: PinManifest } {
  assert.ok(pack, "the pack did not run");
  assert.equal(pack.error, undefined, pack.error);
  assert.ok(pack.manifest, "the pin manifest was not read");
  return { pack, manifest: pack.manifest };
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function verify(manifestPath: string, tarball: string) {
  assert.ok(
    isFile(join(PACKAGE_ROOT, "scripts", "verify-pin.ts")),
    "scripts/verify-pin.ts does not exist",
  );
  return runScript("verify-pin.ts", ["--manifest", manifestPath, "--tarball", tarball]);
}

/** Writes `manifest` as a new file in a fresh directory and returns its path. */
function writeManifest(name: string, manifest: PinManifest): string {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "pin.json");
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  return path;
}

test("pin: the manifest names the package, its concrete version and the tarball", () => {
  const { pack: result, manifest } = packed();
  const packedManifest = readJson<{ name: string; version: string }>(
    join(result.extracted, "package.json"),
  );
  assert.equal(manifest.name, PACKAGE_NAME);
  assert.equal(manifest.version, PACKAGE_VERSION);
  assert.equal(packedManifest.version, manifest.version);
  assert.equal(manifest.tarball, TARBALL_NAME);
});

test("pin: the manifest's SHA-256 and SHA-512 integrity are the tarball's bytes", () => {
  const { pack: result, manifest } = packed();
  const bytes = readFileSync(result.tarball);
  assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.sha256, sha256Hex(bytes));
  assert.equal(manifest.integrity, sha512Integrity(bytes));
});

test("pin: the manifest records the source commit, tree, dirty state and upstream reference", () => {
  const { manifest } = packed();
  assert.equal(manifest.source.commit, git("rev-parse", "HEAD"));
  assert.match(manifest.source.tree, /^[0-9a-f]{40}$/);
  const dirty = git("status", "--porcelain") !== "";
  assert.equal(manifest.source.dirty, dirty);
  if (!dirty) assert.equal(manifest.source.tree, git("rev-parse", "HEAD^{tree}"));
  assert.equal(typeof manifest.source.upstream, "string");
  assert.notEqual(manifest.source.upstream.trim(), "");
});

test("pin: the manifest's dependency and peer versions are the packed manifest's", () => {
  const { pack: result, manifest } = packed();
  const packedManifest = readJson<{
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  }>(join(result.extracted, "package.json"));
  assert.deepEqual(manifest.dependencies, packedManifest.dependencies ?? {});
  assert.deepEqual(manifest.peerDependencies, packedManifest.peerDependencies ?? {});
});

test("pin: the license inventory covers the package, the Inter font and every dependency", () => {
  const { manifest } = packed();
  const licenses = manifest.licenses;
  assert.ok(Array.isArray(licenses), "the manifest has no licenses list");
  assert.ok(
    licenses.some((entry) => entry.name === PACKAGE_NAME && entry.license === "Apache-2.0"),
    "the package's own Apache-2.0 license is not listed",
  );
  assert.ok(
    licenses.some(
      (entry) => entry.license === "OFL-1.1" && (entry.path ?? "").endsWith("LICENSE-Inter.txt"),
    ),
    "the Inter font's OFL-1.1 license file is not listed",
  );
  for (const name of Object.keys(manifest.dependencies)) {
    const entry = licenses.find((candidate) => candidate.name === name);
    assert.ok(entry, `dependency ${name} has no license entry`);
    assert.notEqual(entry.license.trim(), "", `dependency ${name} has an empty license`);
  }
});

test("pin: verify-pin accepts the tarball and manifest the pack wrote", () => {
  const { pack: result } = packed();
  const verdict = verify(result.manifestPath, result.tarball);
  assert.equal(verdict.status, 0, verdict.output);
});

test("pin: verify-pin rejects a tarball whose bytes changed", () => {
  const { pack: result } = packed();
  const bytes = Buffer.from(readFileSync(result.tarball));
  const last = bytes.length - 1;
  bytes[last] = (bytes[last] ?? 0) ^ 0xff;
  const dir = join(work, "modified");
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, TARBALL_NAME);
  writeFileSync(tarball, bytes);
  const verdict = verify(result.manifestPath, tarball);
  assert.notEqual(verdict.status, 0, verdict.output);
  assert.ok(isFile(result.tarball));
});

test("pin: verify-pin rejects a manifest whose version differs from the packed version", () => {
  const { pack: result, manifest } = packed();
  const path = writeManifest("version", { ...manifest, version: "0.1.1" });
  const verdict = verify(path, result.tarball);
  assert.notEqual(verdict.status, 0, verdict.output);
});

test("pin: verify-pin rejects a repacked tarball whose packed version differs, digests matching", () => {
  const { pack: result, manifest } = packed();
  const dir = join(work, "repacked");
  mkdirSync(dir, { recursive: true });
  const untar = run("tar", ["-xzf", result.tarball, "-C", dir], dir);
  assert.equal(untar.status, 0, untar.output);
  const manifestFile = join(dir, "package", "package.json");
  const packedManifest = readJson(manifestFile);
  writeFileSync(manifestFile, JSON.stringify({ ...packedManifest, version: "0.1.1" }, null, 2));
  const tarball = join(dir, TARBALL_NAME);
  const tar = run("tar", ["-czf", tarball, "-C", dir, "package"], dir);
  assert.equal(tar.status, 0, tar.output);
  const bytes = readFileSync(tarball);
  const path = writeManifest("repacked-pin", {
    ...manifest,
    sha256: sha256Hex(bytes),
    integrity: sha512Integrity(bytes),
  });
  const verdict = verify(path, tarball);
  assert.notEqual(verdict.status, 0, verdict.output);
});

test("pin: verify-pin rejects a manifest that claims another source commit", () => {
  const { pack: result, manifest } = packed();
  const path = writeManifest("commit", {
    ...manifest,
    source: { ...manifest.source, commit: "0".repeat(40) },
  });
  const verdict = verify(path, result.tarball);
  assert.notEqual(verdict.status, 0, verdict.output);
});

test("pin: verify-pin rejects a manifest with a changed integrity", () => {
  const { pack: result, manifest } = packed();
  const path = writeManifest("integrity", {
    ...manifest,
    integrity: sha512Integrity(Buffer.from("other bytes")),
  });
  const verdict = verify(path, result.tarball);
  assert.notEqual(verdict.status, 0, verdict.output);
});

test("provenance: the tarball ships provenance.json naming the upstream SDK commit", () => {
  const { pack: result } = packed();
  const path = join(result.extracted, "provenance.json");
  assert.ok(isFile(path), "the tarball has no provenance.json");
  const provenance = readJson<Provenance>(path);
  assert.equal(provenance.upstream?.commit, UPSTREAM_COMMIT);
  assert.equal(provenance.upstream?.repository, "fluentlabs-xyz/fluent-connect-sdk");
});

test("provenance: every derived source's digest is its bytes at the upstream commit", () => {
  const path = join(PACKAGE_ROOT, "provenance.json");
  assert.ok(isFile(path), "the package has no provenance.json");
  const provenance = readJson<Provenance>(path);
  const files = provenance.files ?? [];
  const sources = files.map((file) => file.source ?? "");
  for (const required of REQUIRED_SOURCES) {
    assert.ok(sources.includes(required), `provenance.json does not list ${required}`);
  }
  assert.ok(
    sources.some((source) =>
      /components\/(?:InlineConnectModal|ConnectBranches)\.tsx$/.test(source),
    ),
    "provenance.json lists no source of the connect layout",
  );
  for (const file of files) {
    const bytes = execFileSync("git", ["show", `${UPSTREAM_COMMIT}:${file.source}`], {
      cwd: REPO_ROOT,
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(file.sha256, sha256Hex(bytes), `the digest of ${file.source} is not its bytes`);
    assert.ok((file.derived ?? []).length > 0, `${file.source} names no derived file`);
    for (const derived of file.derived ?? []) {
      assert.ok(isFile(join(PACKAGE_ROOT, derived)), `${derived}, from ${file.source}, is missing`);
    }
  }
});
