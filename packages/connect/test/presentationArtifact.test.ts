// @vitest-environment node
/**
 * The packed `@fluent.xyz/connect` tarball carries its Connect and Review presentation through the
 * bundled Presentation package, and an external App installs, typechecks and builds it from the
 * SDK's public entry and stylesheet.
 *
 * `presentationArtifactHarness.ts` stages the working tree in the OS temp directory, packs the SDK
 * there and installs the tarball into a copy of `test/fixtures/presentation-consumer`; nothing
 * builds, packs or installs in this checkout. These cases read the stage, the tarball and the
 * App's build with Node only, and start no browser. The same build runs in Chromium as the
 * Gherkin scenarios of `apps/e2e-harness/e2e/features/presentation/installed-sdk.feature`. A stage
 * that fails is recorded with its output, and every case that needs it fails on that record.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer, Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type ArtifactState,
  candidateFiles,
  digest,
  GENERATED,
  guardedDigests,
  type Json,
  LIMITS,
  listFiles,
  newState,
  ORIGIN_VARIABLE,
  prepareArtifact,
  REPO_ROOT,
  removeRoots,
  type Stage,
  serve,
  setUpConsumer,
  tearDown,
} from "./presentationArtifactHarness";

const TIMEOUT = 1_500_000;
const UI_NAME = "@fluent.xyz/connect-ui";

const state: ArtifactState = newState();

/** `spec` with a `workspace:` range replaced by the version pnpm publishes for it. */
function published(name: string, spec: string, versions: Record<string, string>): string {
  if (!spec.startsWith("workspace:")) return spec;
  const version = versions[name];
  if (!version) return `unresolved ${spec}`;
  const range = spec.slice("workspace:".length);
  if (range === "*" || range === "") return version;
  if (range === "^" || range === "~") return `${range}${version}`;
  return range;
}

/** The pnpm the root manifest pins; the scripts below are this version's. */
const PNPM_VERSION = "9.15.4";

/**
 * The scripts pnpm 9.15.4 leaves out of a packed manifest: `PREPUBLISH_SCRIPTS`, which its
 * `createExportableManifest` omits from `scripts`. `prepublish` is not among them and is kept.
 */
const PNPM_STRIPPED_SCRIPTS = [
  "prepublishOnly",
  "prepack",
  "prepare",
  "postpack",
  "publish",
  "postpublish",
];

/** The candidate manifest as pnpm publishes it: each workspace range made a version. */
function publishedManifest(candidate: Json, versions: Record<string, string>): Json {
  const out: Json = { ...candidate };
  if (candidate.scripts) {
    out.scripts = Object.fromEntries(
      Object.entries(candidate.scripts as Record<string, string>).filter(
        ([name]) => !PNPM_STRIPPED_SCRIPTS.includes(name),
      ),
    );
  }
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const deps = candidate[field] as Record<string, string> | undefined;
    if (!deps) continue;
    out[field] = Object.fromEntries(
      Object.entries(deps).map(([name, spec]) => [name, published(name, spec, versions)]),
    );
  }
  return out;
}

/** `value` as JSON with every object's keys sorted, so key order is not a difference. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/** Every top-level field, and every script, on which the packed manifest differs from `expected`. */
function manifestDrift(packed: Json, expected: Json): string[] {
  const drift: string[] = [];
  for (const field of new Set([...Object.keys(expected), ...Object.keys(packed)])) {
    if (field === "scripts") continue;
    if (canonical(packed[field]) !== canonical(expected[field])) drift.push(field);
  }
  const packedScripts = (packed.scripts ?? {}) as Record<string, string>;
  const expectedScripts = (expected.scripts ?? {}) as Record<string, string>;
  if ("scripts" in packed !== "scripts" in expected) drift.push("scripts");
  for (const name of new Set([...Object.keys(expectedScripts), ...Object.keys(packedScripts)])) {
    if (packedScripts[name] !== expectedScripts[name]) drift.push(`scripts.${name}`);
  }
  return drift;
}

beforeAll(async () => {
  try {
    await prepareArtifact(state);
  } catch (error) {
    state.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
}, TIMEOUT);

afterAll(() => removeRoots(state), TIMEOUT);

/** Asserts the harness reached `stage`, with the failed stage's record otherwise. */
function reached(stage: Stage): void {
  expect(
    state.reached.has(stage),
    `the harness stopped before ${stage} (${state.copied} files staged):\n${state.error ?? ""}`,
  ).toBe(true);
}

describe("the packed SDK", () => {
  it(
    "leaves the checkout's dist trees, manifests and lockfile untouched while it stages",
    () => {
      reached("stage");
      expect(guardedDigests()).toEqual(state.digests);
    },
    TIMEOUT,
  );

  it("keeps a receipt of every staged file's checkout and staged digests", () => {
    reached("stage");
    const receipt = JSON.parse(state.receipt) as {
      files: number;
      digest: string;
      sources: Array<[string, string, string]>;
    };
    expect(receipt.files).toBe(state.copied);
    expect(receipt.sources.map(([path]) => path)).toEqual(candidateFiles());
    // Read back from the disk, not from the harness's own record.
    const unequal = receipt.sources.filter(
      ([path, source, staged]) =>
        source !== digest(join(REPO_ROOT, path)) ||
        staged !== digest(join(state.stage, path)) ||
        source !== staged,
    );
    expect(unequal.map(([path]) => path)).toEqual([]);
    expect(receipt.digest).toBe(
      createHash("sha256")
        .update(
          receipt.sources
            .map(([path, source, staged]) => `${source} ${staged}  ${path}\n`)
            .join(""),
        )
        .digest("hex"),
    );
  });

  it("stages the candidate's exact bytes, uncommitted and new files included", () => {
    reached("stage");
    expect(state.sources.length).toBe(state.copied);
    expect(state.sources.filter(({ source, staged }) => source !== staged)).toEqual([]);
    const paths = new Set(state.sources.map(({ path }) => path));
    for (const required of [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
      "packages/connect/package.json",
      "packages/connect-ui/package.json",
      "packages/connect-ui/src/styles/fonts/inter-latin-wght-normal.woff2",
    ]) {
      expect(paths.has(required), required).toBe(true);
    }
    expect(
      [...paths].filter((path) => path.split("/").some((part) => GENERATED.has(part))),
    ).toEqual([]);
    // Every file the working tree changes or adds is staged as it is now; a deleted one is not.
    const status = spawnSync("git", ["status", "--porcelain", "-z", "-uall"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(status.status).toBe(0);
    for (const entry of status.stdout.split("\0").filter(Boolean)) {
      const path = entry.slice(3);
      if (entry.slice(0, 2).includes("D")) {
        expect(paths.has(path), `${path} is deleted but staged`).toBe(false);
      } else if (!path.split("/").some((part) => GENERATED.has(part))) {
        expect(paths.has(path), `${path} is changed but not staged`).toBe(true);
        expect(
          state.sources.find((source) => source.path === path)?.staged,
          `${path} was staged with other bytes`,
        ).toBe(digest(join(REPO_ROOT, path)));
      }
    }
  });

  it("packs with the pinned pnpm, running the SDK's own prepack", () => {
    reached("pack");
    const root = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as Json;
    expect(root.packageManager).toBe(`pnpm@${PNPM_VERSION}`);
    expect(state.pnpmVersion).toBe(PNPM_VERSION);
    const scripts = (state.candidate!.scripts ?? {}) as Record<string, string>;
    expect(scripts.prepack, "the SDK has a prepack to run").toBeTruthy();
    expect(state.prepackRan, "prepack did not rebuild the staged dist").toBe(true);
  });

  it("publishes the candidate manifest, every workspace range made a version", () => {
    reached("pack");
    const packed = state.packed!;
    const expected = publishedManifest(state.candidate!, state.workspaceVersions);
    expect(manifestDrift(packed, expected)).toEqual([]);
    const scripts = (packed.scripts ?? {}) as Record<string, string>;
    for (const name of PNPM_STRIPPED_SCRIPTS) expect(scripts[name], name).toBeUndefined();
    expect(scripts.build).toBe((state.candidate!.scripts as Record<string, string>).build);
    expect(JSON.stringify(packed)).not.toMatch(/"(workspace|link|file):/);
  });

  it("refuses every manifest difference but pnpm's six scripts and its workspace versions", () => {
    const candidate: Json = {
      name: "@fluent.xyz/connect",
      version: "1.0.0",
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
      files: ["dist"],
      scripts: Object.fromEntries(
        [...PNPM_STRIPPED_SCRIPTS, "prepublish", "build", "postinstall"].map((name) => [
          name,
          `run ${name}`,
        ]),
      ),
      peerDependencies: { react: "^18" },
      dependencies: { viem: "2.52.0" },
      devDependencies: { [UI_NAME]: "workspace:*", tsup: "^8" },
    };
    const versions = { [UI_NAME]: "0.1.0" };
    const expected = publishedManifest(candidate, versions);
    expect(expected.scripts).toEqual({
      prepublish: "run prepublish",
      build: "run build",
      postinstall: "run postinstall",
    });
    expect((expected.devDependencies as Json)[UI_NAME]).toBe("0.1.0");
    expect(manifestDrift(expected, expected)).toEqual([]);
    // Key order is not a difference.
    expect(manifestDrift(Object.fromEntries(Object.entries(expected).reverse()), expected)).toEqual(
      [],
    );
    const drifted = (change: (manifest: Json) => void) => {
      const packed = structuredClone(expected);
      change(packed);
      return manifestDrift(packed, expected);
    };
    const scripts = (packed: Json) => packed.scripts as Record<string, string>;
    expect(drifted((m) => delete scripts(m).prepublish)).toEqual(["scripts.prepublish"]);
    expect(drifted((m) => delete scripts(m).postinstall)).toEqual(["scripts.postinstall"]);
    expect(drifted((m) => (scripts(m).build = "run other"))).toEqual(["scripts.build"]);
    expect(drifted((m) => (scripts(m).prepack = "run prepack"))).toEqual(["scripts.prepack"]);
    expect(drifted((m) => (scripts(m).install = "run install"))).toEqual(["scripts.install"]);
    expect(drifted((m) => delete m.scripts)).toContain("scripts");
    expect(drifted((m) => ((m.devDependencies as Json)[UI_NAME] = "workspace:*"))).toEqual([
      "devDependencies",
    ]);
    expect(drifted((m) => ((m.dependencies as Json).viem = "2.53.0"))).toEqual(["dependencies"]);
    expect(drifted((m) => ((m.peerDependencies as Json)["react-dom"] = "^18"))).toEqual([
      "peerDependencies",
    ]);
    expect(drifted((m) => (m.files = ["dist", "src"]))).toEqual(["files"]);
    expect(drifted((m) => delete m.exports)).toEqual(["exports"]);
    for (const field of [
      "bin",
      "os",
      "cpu",
      "engines",
      "bundledDependencies",
      "optionalDependencies",
    ]) {
      expect(
        drifted((m) => (m[field] = { x: "1" })),
        field,
      ).toEqual([field]);
    }
  });

  it("declares the Presentation package it bundles as a published devDependency", () => {
    reached("pack");
    const devDependencies = (state.packed!.devDependencies ?? {}) as Record<string, string>;
    expect(devDependencies[UI_NAME]).toBe(state.workspaceVersions[UI_NAME]);
    const runtime = {
      ...((state.packed!.dependencies ?? {}) as Record<string, string>),
      ...((state.packed!.peerDependencies ?? {}) as Record<string, string>),
    };
    for (const name of [UI_NAME, "@fluent.xyz/connect-sdk", "@fluent.xyz/registry"]) {
      expect(runtime[name], `${name} is a runtime dependency of the tarball`).toBeUndefined();
    }
  });

  it("ships code and types that import no workspace package and no workspace source", () => {
    reached("pack");
    const dist = join(state.extracted, "package", "dist");
    const code = listFiles(dist).filter((file) => /\.(js|mjs|d\.ts)$/.test(file));
    expect(code.length).toBeGreaterThan(0);
    const offenders = code.filter((file) => {
      const text = readFileSync(join(dist, file), "utf8");
      return (
        /(from|import)\s*\(?\s*["']@fluent\.xyz\/(connect-ui|connect-sdk|registry)(\/[^"']*)?["']/.test(
          text,
        ) || /connect-ui\/src|packages\/connect-ui\/|workspace:/.test(text)
      );
    });
    expect(offenders).toEqual([]);
  });

  it("carries one implementation of the migrated presentation, the Presentation package's", () => {
    reached("pack");
    const dist = join(state.extracted, "package", "dist");
    const code = listFiles(dist)
      .filter((file) => /\.(js|mjs)$/.test(file))
      .map((file) => readFileSync(join(dist, file), "utf8"))
      .join("\n");
    // Each string belongs to one implementation: the connect view only exists in the package,
    // and a second button, badge or spinner would mean the SDK kept its own beside it.
    const count = (marker: string) => code.split(marker).length - 1;
    expect({
      connectView: count("connect-view"),
      button: count("group/button"),
      badge: count("Recommended"),
      spinner: count("size-4 animate-spin"),
    }).toEqual({ connectView: 1, button: 1, badge: 1, spinner: 1 });
  });

  it("ships one self-contained stylesheet whose fonts resolve inside the package", () => {
    reached("pack");
    const dist = join(state.extracted, "package", "dist");
    const css = readFileSync(join(dist, "fluent-connect.css"), "utf8");
    expect(css).not.toMatch(/@import\b/);
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)]
      .map((match) => match[1] ?? "")
      .filter((url) => !url.startsWith("data:"));
    expect(urls.filter((url) => /^(https?:)?\/\//.test(url))).toEqual([]);
    expect(urls.length).toBeGreaterThanOrEqual(2);
    for (const url of urls) {
      expect(existsSync(join(dist, url)), `${url} is not in the package`).toBe(true);
    }
    expect(css.match(/@font-face\{[^}]*font-family:\s*["']?Fluent Inter/g) ?? []).toHaveLength(2);
    // The theme stays scoped: nothing on :root for a host to override or be overridden by.
    expect(css).not.toMatch(/:root,:host\{/);
    expect(css).toContain(".fluent-root .text-primary-foreground{");
  });

  it("ships the Presentation package's fonts and their licence beside the stylesheet", () => {
    reached("pack");
    const fonts = join(state.extracted, "package", "dist", "fonts");
    const ui = join(state.stage, "packages", "connect-ui", "dist", "fonts");
    expect(listFiles(fonts)).toEqual(listFiles(ui));
    expect(listFiles(fonts)).toEqual([
      "LICENSE-Inter.txt",
      "inter-latin-ext-wght-normal.woff2",
      "inter-latin-wght-normal.woff2",
    ]);
    for (const file of listFiles(ui)) {
      expect(digest(join(fonts, file)), file).toBe(digest(join(ui, file)));
    }
  });
});

describe("an external App on the installed tarball", () => {
  it("builds from the SDK's root entry and declared stylesheet only, with no source alias", () => {
    reached("vite");
    const sdkModules = state.modules.filter((id) => id.includes("@fluent.xyz"));
    expect(sdkModules.length).toBeGreaterThan(0);
    for (const id of sdkModules) {
      expect(id, id).toMatch(/node_modules\/.*@fluent\.xyz\/connect\/dist\//);
    }
    const leaked = state.modules.filter(
      (id) =>
        id.startsWith(REPO_ROOT) ||
        id.startsWith(state.stage) ||
        id.includes("connect-ui") ||
        id.includes("connect-sdk/src") ||
        id.includes("registry/src"),
    );
    expect(leaked).toEqual([]);
    const installed = join(state.consumer, "node_modules", "@fluent.xyz");
    expect(readdirSync(installed)).toEqual(["connect"]);
  });

  it(
    "leaves the checkout's dist trees, manifests and lockfile untouched at the end",
    () => {
      reached("stage");
      expect(guardedDigests()).toEqual(state.digests);
    },
    LIMITS.cleanup,
  );
});

/**
 * The browser scenarios' global setup and teardown, on real temporary directories, a real HTTP
 * server and the real checkout digests. Only the expensive preparation is replaced: it makes the
 * three directories the real one makes and records the checkout's digests.
 */
describe("the installed-SDK scenarios' setup and teardown", () => {
  const made: string[][] = [];

  /** A preparation that makes three real directories, its digests changed by `drift`. */
  const prepare =
    (drift: (digests: Record<string, string>) => void = () => undefined) =>
    async (prepared: ArtifactState) => {
      const roots = ["stage", "tarball", "consumer"].map((name) =>
        realpathSync(mkdtempSync(join(tmpdir(), `fluent-connect-lifecycle-${name}-`))),
      );
      prepared.roots.push(...roots);
      [prepared.stage, prepared.tarballs, prepared.consumer] = roots as [string, string, string];
      prepared.digests = guardedDigests();
      drift(prepared.digests);
      made.push(roots);
    };
  const left = () => (made.at(-1) ?? []).filter((root) => existsSync(root));

  afterEach(() => {
    vi.useRealTimers();
    delete process.env[ORIGIN_VARIABLE];
  });

  it("removes every prepared directory and rethrows when the server's listen throws", async () => {
    const refused = new Error("listen refused");
    class Refusing extends Server {
      override listen(): this {
        throw refused;
      }
    }
    const server = new Refusing();
    await expect(
      setUpConsumer({ prepare: prepare(), serve: (root) => serve(root, { server }) }),
    ).rejects.toBe(refused);
    expect(made.at(-1)).toHaveLength(3);
    expect(left()).toEqual([]);
    expect(server.listening).toBe(false);
    expect(process.env[ORIGIN_VARIABLE]).toBeUndefined();
  });

  it("removes every prepared directory and rethrows when the port is taken", async () => {
    const holder = createServer();
    await new Promise<void>((done) => holder.listen(0, "127.0.0.1", done));
    const address = holder.address();
    const taken = typeof address === "object" && address ? address.port : 0;
    const server = createServer();
    try {
      await expect(
        setUpConsumer({
          prepare: prepare(),
          serve: (root) => serve(root, { server, port: taken }),
        }),
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(left()).toEqual([]);
      expect(server.listening).toBe(false);
      expect(process.env[ORIGIN_VARIABLE]).toBeUndefined();
    } finally {
      await new Promise((done) => holder.close(done));
    }
  });

  it("rejects at the deadline and closes a server whose listen completes after it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let listenLate = () => undefined as unknown;
    class Late extends Server {
      override listen(...args: unknown[]): this {
        listenLate = () => super.listen(...(args as [number, string]));
        return this;
      }
    }
    const server = new Late();
    const setUp = expect(
      setUpConsumer({
        prepare: prepare(),
        serve: (root) => serve(root, { server, deadline: 5_000 }),
      }),
    ).rejects.toThrow("the server did not listen within 5000 ms");
    await vi.advanceTimersByTimeAsync(4_999);
    expect(made.at(-1)).toHaveLength(3);
    expect(left()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await setUp;
    expect(left()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(process.env[ORIGIN_VARIABLE]).toBeUndefined();

    // The late listen binds a real port; the server closes it again on its own.
    const closed = new Promise((done) => server.once("close", done));
    listenLate();
    await closed;
    expect(server.listening).toBe(false);
  });

  it("serves the App's origin, then closes it and removes every directory on teardown", async () => {
    const teardown = await setUpConsumer({ prepare: prepare(), serve: (root) => serve(root) });
    const origin = process.env[ORIGIN_VARIABLE] ?? "";
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${origin}/missing`)).status).toBe(404);
    await teardown();
    expect(left()).toEqual([]);
    await expect(fetch(origin)).rejects.toThrow();
  });

  it("fails its teardown on a changed checkout, after closing and removing everything", async () => {
    const teardown = await setUpConsumer({
      prepare: prepare((digests) => {
        digests["pnpm-lock.yaml"] = "the lockfile before the run";
      }),
      serve: (root) => serve(root),
    });
    const origin = process.env[ORIGIN_VARIABLE] ?? "";
    await expect(teardown()).rejects.toThrow("the run changed the checkout's pnpm-lock.yaml");
    expect(left()).toEqual([]);
    await expect(fetch(origin)).rejects.toThrow();
  });

  it("removes every directory and reports both failures when closing fails on a changed checkout", async () => {
    const refused = new Error("close refused");
    let close: () => Promise<void> = async () => undefined;
    const teardown = await setUpConsumer({
      prepare: prepare((digests) => {
        digests["package.json"] = "the manifest before the run";
      }),
      serve: async (root) => {
        const served = await serve(root);
        close = served.close;
        return {
          origin: served.origin,
          close: () => Promise.reject(refused),
        };
      },
    });
    const failure = await teardown().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    const errors = (failure as AggregateError).errors as Error[];
    expect(errors[0]).toBe(refused);
    expect(errors[1]?.message).toBe("the run changed the checkout's package.json");
    expect(errors).toHaveLength(2);
    expect(left()).toEqual([]);
    await close();
  });

  it("keeps the listen error first when closing the failed server also throws", async () => {
    const refused = new Error("listen refused");
    const closeFailed = new Error("close refused");
    class Unclosable extends Server {
      override listen(): this {
        throw refused;
      }
      override close(): this {
        throw closeFailed;
      }
    }
    const failure = await setUpConsumer({
      prepare: prepare(),
      serve: (root) => serve(root, { server: new Unclosable() }),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([refused, closeFailed]);
    expect((failure as AggregateError).errors[0]).toBe(refused);
    expect((failure as AggregateError).errors[1]).toBe(closeFailed);
    expect(left()).toEqual([]);
    expect(process.env[ORIGIN_VARIABLE]).toBeUndefined();
  });

  it("keeps a close failure first when reading the checkout's digests also throws", async () => {
    const closeFailed = new Error("close refused");
    const unreadable = new Error("the checkout could not be read");
    const unreadableCheckout = () => {
      throw unreadable;
    };
    const state = newState();
    await prepare()(state);
    const failure = await tearDown(
      state,
      () => Promise.reject(closeFailed),
      unreadableCheckout,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors[0]).toBe(closeFailed);
    expect((failure as AggregateError).errors[1]).toBe(unreadable);
    expect((failure as AggregateError).errors).toHaveLength(2);
    expect(left()).toEqual([]);

    // Alone, the read failure is the teardown's own error.
    const alone = newState();
    await prepare()(alone);
    await expect(tearDown(alone, async () => undefined, unreadableCheckout)).rejects.toBe(
      unreadable,
    );
    expect(left()).toEqual([]);
  });
});
