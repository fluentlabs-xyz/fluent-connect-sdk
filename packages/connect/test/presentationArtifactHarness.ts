/**
 * Stages the working tree, packs `@fluent.xyz/connect` there and installs the tarball into an
 * external App, with Node and the package manager only; no browser.
 *
 * Nothing builds, packs or installs in this checkout. The harness copies the working tree,
 * uncommitted changes and new files included, into a staged workspace in the OS temp directory;
 * installs it frozen from the copied lockfile; builds the SDK and its workspace dependencies with
 * Turbo, forced; and packs the SDK there, its own `prepack` included. It then installs the tarball
 * into a copy of `test/fixtures/presentation-consumer` outside any workspace, with a byte-for-byte
 * copy of `apps/e2e-harness/src/fakePrivy.tsx` as its login boundary, typechecks it and builds it
 * with Vite.
 *
 * `presentationArtifact.test.ts` checks the tarball and the build. The installed-SDK browser
 * scenarios of `apps/e2e-harness` run against the same build: the default export is the global
 * setup of `apps/e2e-harness/playwright.presentation.config.ts`, which serves the built App on a
 * free local port.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const SDK_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const REPO_ROOT = normalize(join(SDK_ROOT, "..", ".."));
const FIXTURE = join(SDK_ROOT, "test", "fixtures", "presentation-consumer");
const FAKE_PRIVY = join(REPO_ROOT, "apps", "e2e-harness", "src", "fakePrivy.tsx");

/** The variable the global setup hands the served App's origin to the browser scenarios in. */
export const ORIGIN_VARIABLE = "FLUENT_PRESENTATION_CONSUMER_ORIGIN";

/** Generated and dependency directories the stage leaves out; everything else is copied. */
export const GENERATED = new Set([
  ".git",
  "node_modules",
  "dist",
  ".turbo",
  "storybook-static",
  "coverage",
  "test-results",
  "playwright-report",
]);

/** The checkout's shared outputs and manifests, which the harness must leave byte for byte. */
const GUARDED = [
  "packages/connect/dist",
  "packages/connect-ui/dist",
  "package.json",
  "pnpm-lock.yaml",
  "packages/connect/package.json",
  "packages/connect-ui/package.json",
];

/** Upper bounds per child, not sleeps. */
export const LIMITS = {
  install: 240_000,
  build: 240_000,
  pack: 180_000,
  lock: 120_000,
  consumerInstall: 180_000,
  tsc: 60_000,
  vite: 120_000,
  server: 30_000,
  cleanup: 30_000,
};

type Child = {
  command: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  error?: string;
  output: string;
};

export type Stage = "stage" | "install" | "build" | "pack" | "consumer" | "typecheck" | "vite";

export type Json = Record<string, unknown>;

export type ArtifactState = {
  error?: string;
  reached: Set<Stage>;
  roots: string[];
  stage: string;
  tarballs: string;
  consumer: string;
  copied: number;
  /** Every staged file, with the digest of the checkout's bytes and of the staged copy. */
  sources: Array<{ path: string; source: string; staged: string }>;
  /** The inventory as the run's output keeps it, after the stage is gone. */
  receipt: string;
  tarball?: string;
  extracted: string;
  packed?: Json;
  candidate?: Json;
  workspaceVersions: Record<string, string>;
  modules: string[];
  digests: Record<string, string>;
  pnpmVersion?: string;
  prepackRan?: boolean;
};

export function newState(): ArtifactState {
  return {
    reached: new Set(),
    roots: [],
    stage: "",
    tarballs: "",
    consumer: "",
    copied: 0,
    sources: [],
    receipt: "",
    extracted: "",
    workspaceVersions: {},
    modules: [],
    digests: {},
  };
}

/** The environment of every child: this run's own package-manager, Turbo and Vitest state removed. */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(npm_|pnpm_|TURBO_|VITEST|NODE_ENV$|NODE_OPTIONS$)/i.test(key)) continue;
    env[key] = value;
  }
  env.TURBO_TELEMETRY_DISABLED = "1";
  return env;
}

function run(command: string, args: string[], cwd: string, timeout: number): Child {
  const result = spawnSync(command, args, {
    cwd,
    env: childEnv(),
    encoding: "utf8",
    timeout,
    maxBuffer: 256 * 1024 * 1024,
  });
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return {
    command: `${command} ${args.join(" ")} (in ${cwd})`,
    status: result.status,
    signal: result.signal,
    timedOut,
    error: result.error?.message,
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-20_000),
  };
}

/** Runs a required stage child; anything but exit 0 stops the harness with its record. */
function must(child: Child): void {
  if (child.status === 0) return;
  throw new Error(
    `${child.command} exited ${child.status}, signal ${child.signal}, timed out ${child.timedOut}` +
      `${child.error ? `, spawn error ${child.error}` : ""}:\n${child.output}`,
  );
}

/** Files under `root`, relative to it, sorted. */
export function listFiles(root: string, dir = root): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? listFiles(root, path) : [relative(root, path)];
    })
    .sort();
}

/** One digest over the relative paths and bytes of a file or of every file under a directory. */
export function digest(path: string): string {
  const hash = createHash("sha256");
  if (!existsSync(path)) return "missing";
  if (statSync(path).isDirectory()) {
    for (const file of listFiles(path)) {
      hash.update(file);
      hash.update(readFileSync(join(path, file)));
    }
  } else {
    hash.update(readFileSync(path));
  }
  return hash.digest("hex");
}

export function guardedDigests(): Record<string, string> {
  return Object.fromEntries(GUARDED.map((path) => [path, digest(join(REPO_ROOT, path))]));
}

/** The working tree's tracked and new files, deleted ones and generated directories left out. */
export function candidateFiles(): string[] {
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return [...new Set(listed.stdout.split("\0").filter(Boolean))]
    .filter((path) => !path.split("/").some((part) => GENERATED.has(part)))
    .filter(
      (path) => existsSync(join(REPO_ROOT, path)) && statSync(join(REPO_ROOT, path)).isFile(),
    );
}

/**
 * Stages, installs, builds, packs, installs the tarball into the external App, typechecks it and
 * builds it, recording each stage it reaches in `state`. Throws the record of the first child
 * that does not exit 0.
 */
export async function prepareArtifact(state: ArtifactState): Promise<void> {
  state.digests = guardedDigests();
  const root = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    state.roots.push(dir);
    return dir;
  };
  state.stage = root("fluent-connect-stage-");
  state.tarballs = root("fluent-connect-tarball-");
  state.consumer = root("fluent-connect-consumer-");

  // The stage: the candidate's bytes in the same layout, nothing linked back to this checkout.
  const files = candidateFiles();
  for (const file of files) {
    const target = join(state.stage, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), target);
    state.sources.push({
      path: file,
      source: digest(join(REPO_ROOT, file)),
      staged: digest(target),
    });
  }
  state.copied = files.length;
  // The inventory outlives the stage: the run's output keeps which bytes built the tarball,
  // each file with the digest of the checkout's bytes and of the staged copy.
  state.receipt = JSON.stringify({
    files: state.sources.length,
    digest: createHash("sha256")
      .update(
        state.sources.map(({ path, source, staged }) => `${source} ${staged}  ${path}\n`).join(""),
      )
      .digest("hex"),
    sources: state.sources.map(({ path, source, staged }) => [path, source, staged]),
  });
  console.log(`staged source inventory ${state.receipt}`);
  for (const required of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "turbo.json"]) {
    if (!existsSync(join(state.stage, required))) throw new Error(`the stage has no ${required}`);
  }
  state.reached.add("stage");

  const version = run("pnpm", ["--version"], state.stage, LIMITS.cleanup);
  must(version);
  state.pnpmVersion = version.output.trim();

  must(
    run(
      "pnpm",
      ["install", "--frozen-lockfile", "--filter", "@fluent.xyz/connect...", "--filter", "."],
      state.stage,
      LIMITS.install,
    ),
  );
  state.reached.add("install");

  must(
    run(
      "pnpm",
      [
        "exec",
        "turbo",
        "run",
        "build",
        "--filter=@fluent.xyz/connect...",
        "--force",
        "--no-daemon",
      ],
      state.stage,
      LIMITS.build,
    ),
  );
  state.reached.add("build");

  const sdk = join(state.stage, "packages", "connect");
  const built = statSync(join(sdk, "dist", "fluent-connect.css")).mtimeMs;
  must(run("pnpm", ["pack", "--pack-destination", state.tarballs], sdk, LIMITS.pack));
  // `prepack` runs the SDK's build again: the staged stylesheet is written anew.
  state.prepackRan = statSync(join(sdk, "dist", "fluent-connect.css")).mtimeMs > built;
  const tarball = readdirSync(state.tarballs).find((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error("pnpm pack wrote no tarball");
  state.tarball = join(state.tarballs, tarball);
  state.extracted = join(state.tarballs, "extracted");
  mkdirSync(state.extracted);
  must(run("tar", ["-xzf", state.tarball, "-C", state.extracted], state.tarballs, LIMITS.cleanup));
  state.packed = JSON.parse(readFileSync(join(state.extracted, "package", "package.json"), "utf8"));
  state.candidate = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8"));
  for (const dir of readdirSync(join(state.stage, "packages"))) {
    const manifest = join(state.stage, "packages", dir, "package.json");
    if (!existsSync(manifest)) continue;
    const { name, version } = JSON.parse(readFileSync(manifest, "utf8")) as Json;
    if (typeof name === "string" && typeof version === "string") {
      state.workspaceVersions[name] = version;
    }
  }
  state.reached.add("pack");

  // The external App, outside the checkout and the stage, with the tarball vendored in.
  for (const file of listFiles(FIXTURE)) {
    if (file.split(sep).some((part) => GENERATED.has(part) || part === "pnpm-lock.yaml")) continue;
    const target = join(state.consumer, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(FIXTURE, file), target);
  }
  copyFileSync(FAKE_PRIVY, join(state.consumer, "src", "fakePrivy.tsx"));
  mkdirSync(join(state.consumer, "vendor"));
  copyFileSync(state.tarball, join(state.consumer, "vendor", "fluent.xyz-connect.tgz"));
  must(run("pnpm", ["install", "--lockfile-only"], state.consumer, LIMITS.lock));
  must(run("pnpm", ["install", "--frozen-lockfile"], state.consumer, LIMITS.consumerInstall));
  state.reached.add("consumer");

  must(run("pnpm", ["exec", "tsc", "--noEmit", "-p", "tsconfig.json"], state.consumer, LIMITS.tsc));
  state.reached.add("typecheck");

  must(run("pnpm", ["exec", "vite", "build"], state.consumer, LIMITS.vite));
  state.modules = JSON.parse(
    readFileSync(join(state.consumer, "dist", "bundle-modules.json"), "utf8"),
  ) as string[];
  state.reached.add("vite");
}

export function removeRoots(state: ArtifactState): void {
  for (const root of state.roots) rmSync(root, { recursive: true, force: true });
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

type Served = { origin: string; close: () => Promise<void> };

/**
 * Serves the files under `root` on 127.0.0.1, on a free port unless `port` names one. A listen that
 * throws, reports an error or misses `deadline` rejects with that error, and the server is closed
 * then, or as soon as a late listen completes, so no server outlives the rejection. `server`
 * exists for this harness's own lifecycle cases.
 *
 * @throws The listen error, or the deadline error; an `AggregateError` of it and the close error
 *   when closing the failed server fails too.
 */
export function serve(
  root: string,
  {
    server = createServer(),
    port = 0,
    deadline = LIMITS.server,
  }: { server?: Server; port?: number; deadline?: number } = {},
): Promise<Served> {
  server.on("request", (request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const file = normalize(join(root, path === "/" ? "index.html" : path));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const listening = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const address = server.address();
      const bound = typeof address === "object" && address ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${bound}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    };
    // Stays attached: an error after the first settles nothing and must not crash the process.
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.off("listening", listening);
      server.once("listening", () => {
        try {
          server.close();
        } catch (late) {
          // The setup already failed with `error`; a warning keeps this one visible.
          process.emitWarning(late instanceof Error ? late : String(late));
        }
      });
      // A server that never listened reports ERR_SERVER_NOT_RUNNING here; that is not a failure.
      const closed = (closeError?: Error & { code?: string }) =>
        closeError && closeError.code !== "ERR_SERVER_NOT_RUNNING"
          ? reject(
              new AggregateError([error, closeError], "the server failed and so did its close"),
            )
          : reject(error);
      try {
        server.close(closed);
      } catch (closeError) {
        reject(new AggregateError([error, closeError], "the server failed and so did its close"));
      }
    };
    const timer = setTimeout(
      () => fail(new Error(`the server did not listen within ${deadline} ms`)),
      deadline,
    );
    server.once("listening", listening);
    server.on("error", fail);
    try {
      server.listen(port, "127.0.0.1");
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** The two steps of the global setup, replaceable only by this harness's own lifecycle cases. */
export type SetupSteps = {
  prepare: (state: ArtifactState) => Promise<void>;
  serve: (root: string) => Promise<Served>;
};

/**
 * Stops the server, removes the temporary directories and checks the checkout's guarded outputs,
 * read by `readCheckout`, each whether or not an earlier one failed.
 *
 * @throws The one failure, or an `AggregateError` of all of them in that order.
 */
export async function tearDown(
  state: ArtifactState,
  close: () => Promise<void>,
  readCheckout: () => Record<string, string> = guardedDigests,
): Promise<void> {
  const failures: unknown[] = [];
  try {
    await close();
  } catch (error) {
    failures.push(error);
  }
  try {
    removeRoots(state);
  } catch (error) {
    failures.push(error);
  }
  try {
    const now = readCheckout();
    const changed = Object.keys(now).filter((path) => now[path] !== state.digests[path]);
    if (changed.length > 0) {
      failures.push(new Error(`the run changed the checkout's ${changed.join(", ")}`));
    }
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "the teardown failed more than once");
}

/**
 * Prepares the artifact and serves the built App, handing its origin to the scenarios in
 * `ORIGIN_VARIABLE`, and returns the teardown. When either step fails, it removes every
 * directory prepared so far and rethrows that step's error.
 *
 * @throws The failed step's error, or an `AggregateError` of it and the cleanup's own failure.
 */
export async function setUpConsumer(
  steps: SetupSteps = { prepare: prepareArtifact, serve: (root) => serve(root) },
): Promise<() => Promise<void>> {
  const state = newState();
  let served: Served;
  try {
    await steps.prepare(state);
    served = await steps.serve(join(state.consumer, "dist"));
  } catch (error) {
    try {
      removeRoots(state);
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "the setup failed and so did its cleanup");
    }
    throw error;
  }
  process.env[ORIGIN_VARIABLE] = served.origin;
  return () => tearDown(state, served.close);
}

/**
 * The global setup of the installed-SDK browser scenarios: `setUpConsumer` with the real steps.
 * Playwright runs the teardown it returns after the scenarios, and fails the run on its error,
 * which a change to the checkout's guarded outputs raises.
 *
 * @throws The record of the first stage child that did not exit 0, or the server's listen error.
 */
export default function presentationConsumerSetup(): Promise<() => Promise<void>> {
  return setUpConsumer();
}
