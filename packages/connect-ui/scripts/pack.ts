/**
 * Builds `@fluent.xyz/connect-ui` into a fresh staging directory, packs it and writes the pin
 * manifest beside the tarball:
 *
 *   node --experimental-strip-types scripts/pack.ts --out-dir <dir>
 *
 * The build goes to the staging directory, never to the package's own `dist/`, so a pack running
 * beside a test that reads `dist/`, or beside another pack, changes nothing under it. The manifest
 * records the tarball's name, SHA-256 and SHA-512 integrity, the Git commit, tree and dirty state
 * it was packed from, the branch's upstream, the packed dependency ranges and the licenses the
 * tarball carries. Exits 1 when the build or the pack fails.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { digests, PACKAGE_ROOT, type PinManifest, readPackedManifest, sourceState } from "./pin.ts";

const { values } = parseArgs({ options: { "out-dir": { type: "string" } } });
const outDir = values["out-dir"];
if (!outDir) {
  console.error("usage: pack.ts --out-dir <dir>");
  process.exit(1);
}
const out = resolve(outDir);
mkdirSync(out, { recursive: true });

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
  name: string;
  version: string;
};
const tarballName = `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
const tarball = join(out, tarballName);

const pnpm = (args: string[], cwd: string) =>
  execFileSync("pnpm", args, { cwd, stdio: ["ignore", "inherit", "inherit"] });

const stage = mkdtempSync(join(tmpdir(), "connect-ui-stage-"));
try {
  const dist = join(stage, "dist");
  // The same three steps as the `build` script, with `dist/` moved into the staging directory.
  pnpm(["exec", "tsup", "--out-dir", dist], PACKAGE_ROOT);
  pnpm(
    [
      "exec",
      "tailwindcss",
      "-i",
      "./src/styles/globals.css",
      "-o",
      join(dist, "styles.css"),
      "--minify",
    ],
    PACKAGE_ROOT,
  );
  cpSync(join(PACKAGE_ROOT, "src/styles/fonts"), join(dist, "fonts"), { recursive: true });
  for (const file of ["package.json", "README.md", "LICENSE", "provenance.json"]) {
    copyFileSync(join(PACKAGE_ROOT, file), join(stage, file));
  }
  pnpm(["pack", "--pack-destination", out], stage);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
if (!existsSync(tarball)) {
  console.error(`pnpm pack did not write ${tarball}`);
  process.exit(1);
}

const packed = readPackedManifest(tarball);
const dependencies = packed.dependencies ?? {};

function installedLicense(name: string): { license: string; version: string } {
  const dependencyManifest = JSON.parse(
    readFileSync(join(PACKAGE_ROOT, "node_modules", name, "package.json"), "utf8"),
  ) as { license?: string | { type?: string }; version: string };
  const license =
    typeof dependencyManifest.license === "string"
      ? dependencyManifest.license
      : (dependencyManifest.license?.type ?? "");
  if (!license) throw new Error(`${name} declares no license`);
  return { license, version: dependencyManifest.version };
}

const pin: PinManifest = {
  name: packed.name,
  version: packed.version,
  tarball: tarballName,
  ...digests(readFileSync(tarball)),
  source: sourceState(),
  dependencies,
  peerDependencies: packed.peerDependencies ?? {},
  licenses: [
    { name: packed.name, version: packed.version, license: packed.license ?? "", path: "LICENSE" },
    { name: "Inter", license: "OFL-1.1", path: "dist/fonts/LICENSE-Inter.txt" },
    ...Object.keys(dependencies).map((name) => ({ name, ...installedLicense(name) })),
  ],
};

const pinPath = join(out, `${tarballName.replace(/\.tgz$/, "")}.pin.json`);
writeFileSync(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
console.log(`${tarball}\n${pinPath}\n${pin.integrity}`);
