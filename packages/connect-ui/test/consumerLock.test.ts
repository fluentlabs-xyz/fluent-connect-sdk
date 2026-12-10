/**
 * `test/consumerLock.ts`, the browser harnesses' preparation of the external App's lockfile: it
 * verifies a freshly packed tarball against its pin and the package's install contract, rewrites
 * only the vendored package's `resolution.integrity` in the App's temporary copy of the lockfile,
 * and installs frozen from an isolated pnpm store.
 *
 * The `lock` cases call `prepareLockText` on the committed lockfile's text. The `prepare` cases
 * pack the package with `scripts/pack.ts`, copy the App into the OS temp directory and call
 * `prepareConsumerLock` on the copy, with the real tarball and with tarballs repacked from it. The
 * `install` cases run real `pnpm install --frozen-lockfile` processes through `frozenInstall`, into
 * empty stores, and need the registry for the packages the lockfile already pins. The
 * `registration` and `docs` cases read `package.json` and `docs/connect-ui.md` as text.
 * Fakes: none.
 */
import assert from "node:assert/strict";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { after, test } from "node:test";
import { parse } from "yaml";

import {
  PACKAGE_NAME,
  PACKAGE_ROOT,
  type PackResult,
  type PinManifest,
  packInto,
  REPO_ROOT,
  type RunResult,
  readJson,
  run,
  sha512Integrity,
  TARBALL_NAME,
} from "./harness.ts";

/** The part of `test/consumerLock.ts` the cases call. */
interface ConsumerLock {
  /**
   * The lockfile text `lock` with only the vendored package's `resolution.integrity` set to
   * `packed.integrity`, after `packed.manifest` is checked against the install contract and the
   * lockfile's own entries; throws an `Error` naming what it refuses.
   */
  prepareLockText(lock: string, packed: { integrity: string; manifest: Manifest }): string;
  /**
   * Verifies `<consumer>/vendor/<tarball>` against `pin` and the install contract, writes the
   * prepared `<consumer>/pnpm-lock.yaml` and returns its text; throws an `Error` before writing.
   */
  prepareConsumerLock(consumer: string, pin: PinManifest): string;
  /** `pnpm install --frozen-lockfile` in `consumer` from the pnpm store `store`. */
  frozenInstall(consumer: string, store: string, options?: { offline?: boolean }): RunResult;
}

type Manifest = Record<string, unknown> & {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** A specifier TypeScript does not resolve, so the cases load and fail by assertion without it. */
const HELPER = "./consumerLock.ts";

async function helper(): Promise<ConsumerLock> {
  try {
    return (await import(HELPER)) as ConsumerLock;
  } catch (error) {
    assert.fail(`test/consumerLock.ts does not load: ${String(error)}`);
  }
}

const FIXTURE = join(PACKAGE_ROOT, "test", "consumer");
const COMMITTED_LOCK = join(FIXTURE, "pnpm-lock.yaml");
const VENDORED = `vendor/${TARBALL_NAME}`;
const OWN_KEY = `${PACKAGE_NAME}@file:${VENDORED}`;

const committed = (): string => readFileSync(COMMITTED_LOCK, "utf8");
const sourceManifest = (): Manifest => readJson<Manifest>(join(PACKAGE_ROOT, "package.json"));

type Lock = {
  lockfileVersion?: string;
  importers?: Record<string, Record<string, Record<string, { specifier?: string }>>>;
  packages?: Record<string, { resolution?: { integrity?: string; tarball?: string } }>;
  snapshots?: Record<string, { dependencies?: Record<string, string> }>;
};

function ownIntegrity(text: string): string {
  const integrity = (parse(text) as Lock).packages?.[OWN_KEY]?.resolution?.integrity;
  assert.ok(integrity, `the lockfile has no ${OWN_KEY} integrity`);
  return integrity;
}

/** The text of the lockfile's indented block that starts with the line `start`. */
function block(text: string, start: (line: string) => boolean): string {
  const lines = text.split("\n");
  const first = lines.findIndex(start);
  assert.notEqual(first, -1, "the lockfile has no such block");
  const end = lines.findIndex((line, index) => index > first && line.trim() === "");
  return lines.slice(first, end === -1 ? undefined : end).join("\n");
}

const packageBlock = (text: string) => block(text, (line) => line === `  '${OWN_KEY}':`);
const snapshotBlock = (text: string) => block(text, (line) => line.startsWith(`  '${OWN_KEY}(`));

const FRESH = sha512Integrity(Buffer.from("bytes packed after the committed lockfile"));

const temp: string[] = [];

function tempDir(prefix: string): string {
  // Canonical, so paths compare with realpaths (macOS: /var -> /private/var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temp.push(dir);
  return dir;
}

after(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

let packed: PackResult | undefined;

/** One clean pack of the package for the file's cases, with its pin manifest. */
function pack(): PackResult & { manifest: PinManifest } {
  packed ??= packInto(tempDir("connect-ui-lock-pack-"));
  assert.ok(!packed.error && packed.manifest, packed.error ?? "the pin manifest was not read");
  return packed as PackResult & { manifest: PinManifest };
}

/**
 * The packed tarball rebuilt with `edit` applied to its extracted `package/` directory, and a pin
 * manifest for the new bytes; the same pin when `edit` changes nothing the install reads.
 */
function repack(edit: (dir: string) => void): { tarball: string; pin: PinManifest } {
  const { tarball, manifest } = pack();
  const dir = tempDir("connect-ui-lock-repack-");
  const untar = run("tar", ["-xzf", tarball, "-C", dir], dir);
  assert.equal(untar.status, 0, untar.output);
  edit(join(dir, "package"));
  const out = join(dir, TARBALL_NAME);
  const tar = run("tar", ["-czf", out, "-C", dir, "package"], dir);
  assert.equal(tar.status, 0, tar.output);
  const extracted = readJson<Manifest>(join(dir, "package", "package.json"));
  const pin: PinManifest = {
    ...manifest,
    integrity: sha512Integrity(readFileSync(out)),
    dependencies: extracted.dependencies ?? {},
    peerDependencies: extracted.peerDependencies ?? {},
  };
  return { tarball: out, pin };
}

/** The tarball repacked with a changed README: new bytes, the same install contract. */
let readmeRepack: { tarball: string; pin: PinManifest } | undefined;
function freshBytes(): { tarball: string; pin: PinManifest } {
  readmeRepack ??= repack((dir) => {
    appendFileSync(join(dir, "README.md"), "\nRepacked by the consumer lock test.\n");
  });
  return readmeRepack;
}

/** A copy of the external App in the OS temp directory, with `tarball` vendored. */
function consumerWith(tarball: string): string {
  const consumer = join(tempDir("connect-ui-lock-consumer-"), "consumer");
  cpSync(FIXTURE, consumer, {
    recursive: true,
    filter: (source) =>
      !relative(FIXTURE, source)
        .split(sep)
        .some((part) => part === "node_modules" || part === "dist" || part === "vendor"),
  });
  mkdirSync(join(consumer, "vendor"), { recursive: true });
  cpSync(tarball, join(consumer, VENDORED));
  return consumer;
}

const lockOf = (consumer: string) => readFileSync(join(consumer, "pnpm-lock.yaml"), "utf8");

// lock

test("lock: a fresh integrity replaces only the vendored package's resolution integrity", async () => {
  const { prepareLockText } = await helper();
  const lock = committed();
  const old = ownIntegrity(lock);
  assert.equal(lock.split(old).length, 2, "the committed integrity is not unique in the lockfile");
  const prepared = prepareLockText(lock, { integrity: FRESH, manifest: sourceManifest() });
  assert.equal(prepared, lock.replace(old, FRESH));
  const expected = parse(lock) as Lock;
  const own = expected.packages?.[OWN_KEY]?.resolution;
  assert.ok(own);
  own.integrity = FRESH;
  assert.deepEqual(parse(prepared), expected);
});

test("lock: the integrity the lockfile already holds leaves every byte as it was", async () => {
  const { prepareLockText } = await helper();
  const lock = committed();
  const integrity = ownIntegrity(lock);
  assert.equal(prepareLockText(lock, { integrity, manifest: sourceManifest() }), lock);
});

test("lock: changed build scripts and description keep the install contract", async () => {
  const { prepareLockText } = await helper();
  const lock = committed();
  const manifest = sourceManifest();
  manifest.description = "Another description";
  manifest.scripts = { ...manifest.scripts, build: "tsup --minify", test: "node --test" };
  const prepared = prepareLockText(lock, { integrity: FRESH, manifest });
  assert.equal(prepared, lock.replace(ownIntegrity(lock), FRESH));
});

const INCOMPATIBLE: Array<[string, (manifest: Manifest) => void, RegExp]> = [
  [
    "names another package",
    (m) => {
      m.name = `${PACKAGE_NAME}-next`;
    },
    /name/,
  ],
  [
    "has another version",
    (m) => {
      m.version = "0.1.1";
    },
    /version/,
  ],
  [
    "needs another Node",
    (m) => {
      m.engines = { node: ">=18" };
    },
    /engines/,
  ],
  [
    "narrows a peer range",
    (m) => {
      m.peerDependencies = { ...m.peerDependencies, "react-dom": ">=19.0.0" };
    },
    /react-dom/,
  ],
  [
    "adds a peer",
    (m) => {
      m.peerDependencies = { ...m.peerDependencies, vue: "^3.0.0" };
    },
    /vue/,
  ],
  [
    "moves a dependency range",
    (m) => {
      m.dependencies = { ...m.dependencies, "@base-ui/react": "^1.7.0" };
    },
    /@base-ui\/react/,
  ],
  [
    "adds a dependency",
    (m) => {
      m.dependencies = { ...m.dependencies, zod: "^3.0.0" };
    },
    /zod/,
  ],
  [
    "drops a dependency",
    (m) => {
      const { clsx: _clsx, ...rest } = m.dependencies ?? {};
      m.dependencies = rest;
    },
    /clsx/,
  ],
  [
    "declares optional dependencies",
    (m) => {
      m.optionalDependencies = { fsevents: "^2.3.0" };
    },
    /optionalDependencies/,
  ],
  [
    "bundles a dependency",
    (m) => {
      m.bundledDependencies = ["clsx"];
    },
    /bundle/i,
  ],
  [
    "declares peer metadata",
    (m) => {
      m.peerDependenciesMeta = { "react-dom": { optional: true } };
    },
    /peerDependenciesMeta/,
  ],
  [
    "runs a postinstall script",
    (m) => {
      m.scripts = { ...m.scripts, postinstall: "node setup.js" };
    },
    /postinstall/,
  ],
  [
    "runs a preinstall script",
    (m) => {
      m.scripts = { ...m.scripts, preinstall: "node setup.js" };
    },
    /preinstall/,
  ],
  [
    "installs a bin",
    (m) => {
      m.bin = { "connect-ui": "./dist/cli.js" };
    },
    /bin/,
  ],
];

for (const [what, mutate, reason] of INCOMPATIBLE) {
  test(`lock: a tarball manifest that ${what} is refused`, async () => {
    const { prepareLockText } = await helper();
    const manifest = sourceManifest();
    mutate(manifest);
    assert.throws(
      () => prepareLockText(committed(), { integrity: FRESH, manifest }),
      (error: unknown) => error instanceof Error && reason.test(error.message),
    );
  });
}

test("lock: a locked resolution outside a dependency's range is refused", async () => {
  const { prepareLockText } = await helper();
  const lock = committed();
  const snapshot = snapshotBlock(lock);
  const locked = /^ {6}tailwind-merge: (\S+)$/m.exec(snapshot)?.[1];
  assert.ok(locked, "the vendored package's snapshot does not lock tailwind-merge");
  const moved = lock.replace(
    snapshot,
    snapshot.replace(`      tailwind-merge: ${locked}`, "      tailwind-merge: 4.0.0"),
  );
  assert.throws(
    () => prepareLockText(moved, { integrity: FRESH, manifest: sourceManifest() }),
    (error: unknown) => error instanceof Error && /tailwind-merge/.test(error.message),
  );
});

test("lock: an integrity that is not a SHA-512 SRI is refused", async () => {
  const { prepareLockText } = await helper();
  for (const integrity of ["", "sha1-AAAA", "sha512-not base64!", `${FRESH} ${FRESH}`]) {
    assert.throws(
      () => prepareLockText(committed(), { integrity, manifest: sourceManifest() }),
      Error,
      `the integrity ${JSON.stringify(integrity)} was accepted`,
    );
  }
});

test("lock: malformed or ambiguous own entries are refused rather than guessed", async () => {
  const { prepareLockText } = await helper();
  const lock = committed();
  const own = packageBlock(lock);
  const snapshot = snapshotBlock(lock);
  const other = own.replace(`file:${VENDORED}`, "file:vendor/other.tgz");
  const cases: Array<[string, string]> = [
    ["a duplicate package key", lock.replace(own, `${own}\n\n${own}`)],
    ["a second vendored package", lock.replace(own, `${own}\n\n${other}`)],
    ["no package entry", lock.replace(`${own}\n\n`, "")],
    ["no snapshot entry", lock.replace(`${snapshot}\n\n`, "")],
    [
      "a resolution of another tarball",
      lock.replace(own, own.replace(`tarball: file:${VENDORED}`, "tarball: file:vendor/x.tgz")),
    ],
    [
      "an importer specifier other than the vendored file",
      lock.replace(`specifier: file:${VENDORED}`, "specifier: 0.1.0"),
    ],
    ["another lockfile version", lock.replace("lockfileVersion: '9.0'", "lockfileVersion: '6.0'")],
    ["text that is not YAML", `${lock}\n  : [\n`],
  ];
  for (const [what, text] of cases) {
    assert.notEqual(text, lock, `the case "${what}" did not change the lockfile`);
    assert.throws(
      () => prepareLockText(text, { integrity: FRESH, manifest: sourceManifest() }),
      Error,
      `a lockfile with ${what} was prepared`,
    );
  }
});

// prepare

test("prepare: new tarball bytes with the same install contract change only the copy's integrity", async () => {
  const { prepareConsumerLock } = await helper();
  const before = committed();
  const { tarball, pin } = freshBytes();
  assert.notEqual(pin.integrity, ownIntegrity(before), "the repacked bytes kept the integrity");
  const consumer = consumerWith(tarball);
  const prepared = prepareConsumerLock(consumer, pin);
  assert.equal(lockOf(consumer), prepared);
  assert.equal(prepared, before.replace(ownIntegrity(before), pin.integrity));
  assert.equal(committed(), before, "the committed fixture lockfile changed");
});

test("prepare: the freshly packed tarball is prepared against its own pin", async () => {
  const { prepareConsumerLock } = await helper();
  const { tarball, manifest } = pack();
  const consumer = consumerWith(tarball);
  const prepared = prepareConsumerLock(consumer, manifest);
  assert.equal(ownIntegrity(prepared), manifest.integrity);
  assert.equal(prepared, committed().replace(ownIntegrity(committed()), manifest.integrity));
});

test("prepare: tampered tarball bytes are refused before the lockfile is written", async () => {
  const { prepareConsumerLock } = await helper();
  const { tarball, manifest } = pack();
  const consumer = consumerWith(tarball);
  appendFileSync(join(consumer, VENDORED), Buffer.from([0]));
  const before = lockOf(consumer);
  assert.throws(() => prepareConsumerLock(consumer, manifest), Error);
  assert.equal(lockOf(consumer), before);
});

test("prepare: a pin whose dependencies differ from the tarball's is refused", async () => {
  const { prepareConsumerLock } = await helper();
  const { tarball, manifest } = pack();
  const consumer = consumerWith(tarball);
  const before = lockOf(consumer);
  const pin = { ...manifest, dependencies: { ...manifest.dependencies, clsx: "^3.0.0" } };
  assert.throws(() => prepareConsumerLock(consumer, pin), Error);
  assert.equal(lockOf(consumer), before);
});

test("prepare: packed metadata outside the install contract is refused even with a matching pin", async () => {
  const { prepareConsumerLock } = await helper();
  const { tarball, pin } = repack((dir) => {
    const path = join(dir, "package.json");
    const manifest = readJson<Manifest>(path);
    manifest.scripts = { ...manifest.scripts, postinstall: "node -e 0" };
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  });
  const consumer = consumerWith(tarball);
  const before = lockOf(consumer);
  assert.throws(
    () => prepareConsumerLock(consumer, pin),
    (error: unknown) => error instanceof Error && /postinstall/.test(error.message),
  );
  assert.equal(lockOf(consumer), before);
});

test("prepare: the committed fixture is never written", async () => {
  const { prepareConsumerLock } = await helper();
  const before = committed();
  assert.throws(() => prepareConsumerLock(FIXTURE, pack().manifest), Error);
  assert.equal(committed(), before);
  assert.ok(!existsSync(join(FIXTURE, "node_modules")), "the fixture was installed into");
});

// install

/** The version the committed lockfile pins for a third-party package, from its `packages` key. */
function pinnedVersion(name: string): string {
  const keys = Object.keys((parse(committed()) as Lock).packages ?? {}).filter((key) =>
    key.startsWith(`${name}@`),
  );
  assert.equal(keys.length, 1, `the committed lockfile pins ${name} as ${keys.join(", ")}`);
  return (keys[0] ?? "").slice(name.length + 1);
}

test("install: a prepared lockfile installs frozen into an empty store, then offline from it, unchanged", async () => {
  const { prepareConsumerLock, frozenInstall } = await helper();
  const { tarball, pin } = freshBytes();
  const consumer = consumerWith(tarball);
  const prepared = prepareConsumerLock(consumer, pin);
  const store = join(tempDir("connect-ui-lock-store-"), "store");

  const first = frozenInstall(consumer, store);
  assert.equal(first.status, 0, first.output);
  assert.equal(lockOf(consumer), prepared, "the first install moved the prepared lockfile");
  assert.ok(existsSync(store) && readdirSync(store).length > 0, "the install left the store empty");
  const installed = join(consumer, "node_modules", PACKAGE_NAME);
  assert.match(
    readFileSync(join(installed, "README.md"), "utf8"),
    /Repacked by the consumer lock test\./,
    "the installed package is not the repacked tarball",
  );
  for (const name of ["electron-to-chromium", "browserslist", "vite"]) {
    const version = readJson<{ version: string }>(
      join(consumer, "node_modules", name, "package.json"),
    ).version;
    assert.equal(version, pinnedVersion(name), `${name} is not the committed pin`);
  }

  rmSync(join(consumer, "node_modules"), { recursive: true, force: true });
  const again = frozenInstall(consumer, store, { offline: true });
  assert.equal(again.status, 0, again.output);
  assert.equal(lockOf(consumer), prepared, "the offline reinstall moved the prepared lockfile");
  assert.ok(
    existsSync(join(installed, "package.json")),
    "the offline reinstall missed the package",
  );
});

test("install: an offline reinstall from another empty store fails instead of downloading", async () => {
  const { prepareConsumerLock, frozenInstall } = await helper();
  const { tarball, manifest } = pack();
  const consumer = consumerWith(tarball);
  const prepared = prepareConsumerLock(consumer, manifest);
  const store = join(tempDir("connect-ui-lock-store-"), "store");
  const offline = frozenInstall(consumer, store, { offline: true });
  assert.notEqual(offline.status, 0, "an offline install succeeded from an empty store");
  assert.match(offline.output, /ERR_PNPM_NO_OFFLINE/);
  assert.equal(lockOf(consumer), prepared);
});

test("install: the committed lockfile with new tarball bytes fails frozen instead of re-resolving", async () => {
  const { frozenInstall } = await helper();
  const { tarball } = freshBytes();
  const consumer = consumerWith(tarball);
  const before = lockOf(consumer);
  const store = join(tempDir("connect-ui-lock-store-"), "store");
  const result = frozenInstall(consumer, store);
  assert.notEqual(result.status, 0, "a stale integrity installed");
  assert.match(result.output, /ERR_PNPM_TARBALL_INTEGRITY/);
  assert.equal(lockOf(consumer), before, "the frozen install rewrote the lockfile");
});

test("install: a consumer manifest the prepared lockfile does not satisfy fails frozen", async () => {
  const { prepareConsumerLock, frozenInstall } = await helper();
  const { tarball, manifest } = pack();
  const consumer = consumerWith(tarball);
  const prepared = prepareConsumerLock(consumer, manifest);
  const path = join(consumer, "package.json");
  const app = readJson<{ devDependencies: Record<string, string> }>(path);
  app.devDependencies.typescript = "5.9.2";
  writeFileSync(path, `${JSON.stringify(app, null, 2)}\n`);
  const store = join(tempDir("connect-ui-lock-store-"), "store");
  const result = frozenInstall(consumer, store);
  assert.notEqual(result.status, 0, "a drifted manifest installed frozen");
  assert.equal(lockOf(consumer), prepared, "the frozen install rewrote the lockfile");
});

// registration

/** The test files a `node --test` script runs, in order. */
function testFiles(script: string): string[] {
  return script.split(/\s+/).filter((part) => part.endsWith(".test.ts"));
}

test("registration: test:artifact runs this file after every artifact test it ran before", () => {
  const scripts = readJson<{ scripts: Record<string, string> }>(
    join(PACKAGE_ROOT, "package.json"),
  ).scripts;
  const files = testFiles(scripts["test:artifact"] ?? "");
  for (const file of [
    "test/pack.test.ts",
    "test/provenance.test.ts",
    "test/verifyPin.test.ts",
    "test/dependencyGraph.test.ts",
    "test/packOutput.test.ts",
    "test/consumerLock.test.ts",
  ]) {
    assert.equal(files.filter((name) => name === file).length, 1, `test:artifact runs ${file}`);
  }
  assert.match(scripts["test:artifact"] ?? "", /--test-concurrency=1/);
  assert.deepEqual(testFiles(scripts["test:consumer-browser"] ?? ""), [
    "test/browser/consumer.test.ts",
    "test/browser/consumer.darkIsolation.test.ts",
  ]);
});

// docs

/** The body of the guide's `## <heading>` section, lower-cased with whitespace runs as one space. */
function guideSection(heading: string): string {
  const lines = readFileSync(join(REPO_ROOT, "docs", "connect-ui.md"), "utf8").split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  assert.notEqual(start, -1, `docs/connect-ui.md has no "## ${heading}" section`);
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

test("docs: the guide tells the harness's integrity preparation apart from fixture maintenance", () => {
  const build = guideSection("Build, pack and verify");
  for (const phrase of [
    "test/consumerlock.ts",
    "resolution.integrity",
    "--frozen-lockfile",
    "--store-dir",
    "--offline",
    "a change to its `package.json` needs a new `pnpm-lock.yaml`",
  ]) {
    assert.ok(build.includes(phrase), `the build section does not say ${phrase}`);
  }
});
