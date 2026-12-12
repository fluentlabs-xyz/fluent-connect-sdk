/**
 * How the browser harnesses install a freshly packed tarball into their copy of the external App
 * (`test/consumer`) without moving a third-party pin of its committed lockfile.
 *
 * A fresh pack has new bytes whenever a packed file changes, so the committed lockfile's integrity
 * for the vendored tarball goes stale. Letting pnpm repair it re-resolves the whole lockfile
 * against the registry, which moves unrelated packages. Instead, the tarball is verified against
 * its pin and the package's install contract, only its `resolution.integrity` is rewritten in the
 * temporary copy of the lockfile, and pnpm installs frozen from a store of the harness's own.
 */
import { realpathSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

import {
  isInside,
  PACKAGE_NAME,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
  type PinManifest,
  REPO_ROOT,
  type RunResult,
  run,
  satisfiesRange,
  sha512Integrity,
  TARBALL_NAME,
} from "./harness.ts";

/** What the consumer's install of the package depends on; a tarball that changes it is refused. */
const INSTALL_CONTRACT = {
  engines: { node: "^22 || ^24" },
  peerDependencies: { react: ">=18.0.0", "react-dom": ">=18.0.0" },
  dependencies: {
    "@base-ui/react": "^1.6.0",
    "class-variance-authority": "^0.7.1",
    clsx: "^2.1.1",
    "lucide-react": "^1.23.0",
    "tailwind-merge": "^3.6.0",
  } as Record<string, string>,
};

/** Manifest fields that would change what installing the package does. */
const REFUSED_FIELDS = [
  "optionalDependencies",
  "bundleDependencies",
  "bundledDependencies",
  "peerDependenciesMeta",
  "bin",
];

/** The lifecycle scripts pnpm runs when it installs a tarball dependency. */
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];

const VENDORED = `file:vendor/${TARBALL_NAME}`;
const OWN_KEY = `${PACKAGE_NAME}@${VENDORED}`;
const SRI = /^sha512-[A-Za-z0-9+/]{86}==$/;

type Manifest = Record<string, unknown>;

type Lock = {
  lockfileVersion?: unknown;
  importers?: Record<
    string,
    Record<string, Record<string, { specifier?: string; version?: string }>>
  >;
  packages?: Record<
    string,
    {
      resolution?: { integrity?: string; tarball?: string };
      version?: string;
      engines?: unknown;
      peerDependencies?: unknown;
    }
  >;
  snapshots?: Record<string, { dependencies?: Record<string, string> }>;
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The names whose entry differs between two name-to-range records. */
function differing(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => a[name] !== b[name]);
}

/** Throws unless `manifest` keeps the package's install contract. */
function checkManifest(manifest: Manifest, source: string): void {
  if (manifest.name !== PACKAGE_NAME) {
    throw new Error(`${source}: name ${String(manifest.name)} is not ${PACKAGE_NAME}`);
  }
  if (manifest.version !== PACKAGE_VERSION) {
    throw new Error(`${source}: version ${String(manifest.version)} is not ${PACKAGE_VERSION}`);
  }
  if (!same(manifest.engines, INSTALL_CONTRACT.engines)) {
    throw new Error(`${source}: engines ${JSON.stringify(manifest.engines)} changed`);
  }
  const peers = differing(
    (manifest.peerDependencies ?? {}) as Record<string, string>,
    INSTALL_CONTRACT.peerDependencies,
  );
  if (peers.length > 0) throw new Error(`${source}: peerDependencies changed: ${peers.join(", ")}`);
  const dependencies = differing(
    (manifest.dependencies ?? {}) as Record<string, string>,
    INSTALL_CONTRACT.dependencies,
  );
  if (dependencies.length > 0) {
    throw new Error(`${source}: dependencies changed: ${dependencies.join(", ")}`);
  }
  for (const field of REFUSED_FIELDS) {
    if (field in manifest) throw new Error(`${source}: declares ${field}`);
  }
  const scripts = (manifest.scripts ?? {}) as Record<string, string>;
  for (const script of INSTALL_SCRIPTS) {
    if (script in scripts) throw new Error(`${source}: runs a ${script} script`);
  }
}

/** Throws unless the lockfile's own entries are the single, consistent vendored package. */
function checkLock(lock: Lock): string {
  if (lock.lockfileVersion !== "9.0") {
    throw new Error(`lockfileVersion ${String(lock.lockfileVersion)} is not 9.0`);
  }
  const app = lock.importers?.["."];
  const importer = app?.dependencies?.[PACKAGE_NAME];
  if (importer?.specifier !== VENDORED) {
    throw new Error(`the importer specifier ${String(importer?.specifier)} is not ${VENDORED}`);
  }
  // The importer's version is the vendored tarball followed by its peer context, and names the
  // package's snapshot; it must not point anywhere else.
  const importerVersion = importer.version ?? "";
  const peerContext = importerVersion.startsWith(VENDORED)
    ? peerGroups(importerVersion.slice(VENDORED.length))
    : undefined;
  if (peerContext === undefined) {
    throw new Error(`the importer version ${importerVersion} is not ${VENDORED} with its peers`);
  }
  const ownPackages = Object.keys(lock.packages ?? {}).filter((key) =>
    key.startsWith(`${PACKAGE_NAME}@`),
  );
  if (ownPackages.length !== 1 || ownPackages[0] !== OWN_KEY) {
    throw new Error(`the lockfile resolves ${PACKAGE_NAME} as [${ownPackages.join(", ")}]`);
  }
  const own = lock.packages?.[OWN_KEY];
  if (own?.resolution?.tarball !== VENDORED) {
    throw new Error(
      `the resolution tarball ${String(own?.resolution?.tarball)} is not ${VENDORED}`,
    );
  }
  const integrity = own.resolution.integrity ?? "";
  if (!SRI.test(integrity)) throw new Error(`the locked integrity ${integrity} is not SHA-512`);
  if (own.version !== PACKAGE_VERSION) {
    throw new Error(`the locked version ${String(own.version)} is not ${PACKAGE_VERSION}`);
  }
  if (!same(own.engines, INSTALL_CONTRACT.engines)) {
    throw new Error(`the locked engines ${JSON.stringify(own.engines)} changed`);
  }
  if (!same(own.peerDependencies, INSTALL_CONTRACT.peerDependencies)) {
    throw new Error(`the locked peerDependencies ${JSON.stringify(own.peerDependencies)} changed`);
  }

  const ownSnapshots = Object.keys(lock.snapshots ?? {}).filter((key) =>
    key.startsWith(`${PACKAGE_NAME}@`),
  );
  const snapshotKey = `${PACKAGE_NAME}@${importerVersion}`;
  if (ownSnapshots.length !== 1 || ownSnapshots[0] !== snapshotKey) {
    throw new Error(`the lockfile snapshots ${PACKAGE_NAME} as [${ownSnapshots.join(", ")}]`);
  }
  const locked = lock.snapshots?.[snapshotKey]?.dependencies ?? {};
  const ranges = { ...INSTALL_CONTRACT.dependencies, ...INSTALL_CONTRACT.peerDependencies };
  for (const [name, resolved] of Object.entries(locked)) {
    const range = ranges[name as keyof typeof ranges];
    // A resolution carries its peer context after the version: `1.9.0(react@18.3.1)`.
    const version = resolved.split("(")[0] ?? "";
    if (range === undefined) throw new Error(`the snapshot locks ${name}, outside the contract`);
    if (!satisfiesRange(version, range)) {
      throw new Error(`the snapshot locks ${name} ${version}, outside ${range}`);
    }
  }
  for (const name of Object.keys(ranges)) {
    if (!(name in locked)) throw new Error(`the snapshot does not lock ${name}`);
  }
  // Every peer in the importer's context is named once and resolves to the App's own copy.
  const appVersion = (name: string) =>
    (app?.dependencies?.[name] ?? app?.devDependencies?.[name])?.version;
  const contextPeers = new Set<string>();
  for (const group of peerContext) {
    const at = group.indexOf("@", 1);
    const name = at > 0 ? group.slice(0, at) : group;
    if (contextPeers.has(name)) {
      throw new Error(`the importer's peer context names ${name} more than once`);
    }
    contextPeers.add(name);
    const version = appVersion(name);
    if (typeof version !== "string" || version === "" || group !== `${name}@${version}`) {
      throw new Error(`the importer's peer context resolves ${group}, not the App's ${name}`);
    }
  }
  // Each contract peer resolves to the App's own copy in the snapshot and in the context.
  for (const peer of Object.keys(INSTALL_CONTRACT.peerDependencies)) {
    if (locked[peer] !== appVersion(peer)) {
      throw new Error(
        `the snapshot locks ${peer} ${locked[peer]}, the App ${String(appVersion(peer))}`,
      );
    }
    if (!contextPeers.has(peer)) {
      throw new Error(`the importer's peer context does not name ${peer}`);
    }
  }
  return integrity;
}

/**
 * The top-level `(...)` groups of a pnpm peer context such as `(a@1)(b@2(a@1))`, without their
 * parentheses; undefined when the text is anything else.
 */
function peerGroups(context: string): string[] | undefined {
  const groups: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < context.length; index += 1) {
    const char = context[index];
    if (char === "(") {
      if (depth === 0) start = index + 1;
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth < 0) return undefined;
      if (depth === 0) groups.push(context.slice(start, index));
    } else if (depth === 0) {
      return undefined;
    }
  }
  return depth === 0 ? groups : undefined;
}

/**
 * Returns `lock` with only the vendored package's `resolution.integrity` replaced by
 * `packed.integrity`, every other byte kept.
 *
 * @throws Error when `packed.integrity` is not a SHA-512 SRI, when `packed.manifest` (the
 * tarball's `package.json`) breaks the install contract, or when the lockfile is not YAML, is not
 * version 9.0, or its entries for the vendored package are missing, duplicated, point elsewhere or
 * lock a resolution outside the contract's ranges.
 */
export function prepareLockText(
  lock: string,
  packed: { integrity: string; manifest: Manifest },
): string {
  if (!SRI.test(packed.integrity)) {
    throw new Error(`the integrity ${JSON.stringify(packed.integrity)} is not SHA-512`);
  }
  checkManifest(packed.manifest, "the tarball's package.json");
  // `parse` refuses duplicate keys, so an ambiguous lockfile never reaches the checks.
  const parsed = parse(lock) as Lock;
  const old = checkLock(parsed);
  if (lock.split(old).length !== 2) throw new Error(`the integrity ${old} is not unique`);
  const prepared = lock.replace(old, packed.integrity);
  const own = parsed.packages?.[OWN_KEY]?.resolution;
  if (own) own.integrity = packed.integrity;
  if (!same(parse(prepared), parsed))
    throw new Error("the rewrite changed more than the integrity");
  return prepared;
}

/**
 * Verifies `<consumer>/vendor/<tarball>` and writes `<consumer>/pnpm-lock.yaml` with the tarball's
 * integrity; returns the written text.
 *
 * @throws Error before writing when `consumer` is inside the repository, when the tarball's bytes
 * do not match `pin.integrity`, when the pin's name, version, dependencies or peers differ from
 * the packed `package.json`, when the source or the packed `package.json` breaks the install
 * contract, or when {@link prepareLockText} refuses the lockfile.
 */
export function prepareConsumerLock(consumer: string, pin: PinManifest): string {
  if (isInside(realpathSync(consumer), REPO_ROOT)) {
    throw new Error(`${consumer} is inside the repository; only a temporary copy is prepared`);
  }
  const tarball = join(consumer, "vendor", TARBALL_NAME);
  const integrity = sha512Integrity(readFileSync(tarball));
  if (integrity !== pin.integrity) {
    throw new Error(`the tarball's integrity ${integrity} is not the pin's ${pin.integrity}`);
  }
  const extracted = run("tar", ["-xzOf", tarball, "package/package.json"], consumer);
  if (extracted.status !== 0)
    throw new Error(`the tarball has no package.json:\n${extracted.output}`);
  const packed = JSON.parse(extracted.stdout) as Manifest;
  if (pin.name !== packed.name || pin.version !== packed.version) {
    throw new Error(`the pin names ${pin.name}@${pin.version}, the tarball another package`);
  }
  for (const field of ["dependencies", "peerDependencies"] as const) {
    if (!same(pin[field], packed[field] ?? {})) {
      throw new Error(`the pin's ${field} differ from the tarball's`);
    }
  }
  checkManifest(
    JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")),
    "package.json",
  );
  const path = join(consumer, "pnpm-lock.yaml");
  const prepared = prepareLockText(readFileSync(path, "utf8"), { integrity, manifest: packed });
  writeFileSync(path, prepared);
  return prepared;
}

/**
 * Runs `pnpm install --frozen-lockfile` in `consumer` with `store` as the pnpm store, `--offline`
 * when asked; pnpm fails rather than touch a lockfile that does not match.
 */
export function frozenInstall(
  consumer: string,
  store: string,
  options: { offline?: boolean } = {},
): RunResult {
  const offline = options.offline ? ["--offline"] : [];
  return run("pnpm", ["install", "--frozen-lockfile", ...offline, "--store-dir", store], consumer);
}
