// @vitest-environment node
/**
 * The packed `@fluent.xyz/connect` tarball, installed by an external App, renders its Connect and
 * Review presentation through the bundled Presentation package, in real Chromium.
 *
 * Nothing here builds, packs or installs in this checkout. The harness copies the working tree,
 * uncommitted changes and new files included, into a staged workspace in the OS temp directory;
 * installs it frozen from the copied lockfile; builds the SDK and its workspace dependencies with
 * Turbo, forced; and packs the SDK there, its own `prepack` included. It checks the tarball's
 * manifest, code, stylesheet and fonts, then installs the tarball into a copy of
 * `test/fixtures/presentation-consumer` outside any workspace, typechecks and builds it with
 * Vite, serves the build on a local port and drives it with Playwright.
 *
 * The login boundary is faked with the e2e harness's own fakes: the consumer gets a byte-for-byte
 * copy of `apps/e2e-harness/src/fakePrivy.tsx`, and the e2e harness's `FakeNetwork` answers every
 * request the page makes to a service, with Quick sign off so signatures go through the Review.
 * The widget's controller, its signing policy and its presentation run for real; a scenario reads
 * only what the page's public API settled. A stage that fails is recorded with its output, and
 * every case that needs it fails on that record.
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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TIMEOUT = 1_500_000;
const SDK_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = normalize(join(SDK_ROOT, "..", ".."));
const FIXTURE = join(SDK_ROOT, "test", "fixtures", "presentation-consumer");
const FAKE_PRIVY = join(REPO_ROOT, "apps", "e2e-harness", "src", "fakePrivy.tsx");
const FAKE_NETWORK = join(REPO_ROOT, "apps", "e2e-harness", "e2e", "fakeNetwork.ts");
const UI_NAME = "@fluent.xyz/connect-ui";
const EMAIL = "e2e@fluent.test";
/** The code `fakePrivy.tsx` accepts. */
const LOGIN_CODE = "123456";
/** `SMART_ACCOUNT` of `fakeNetwork.ts`, as the widget shortens it. */
const ACCOUNT_LABEL = "0x092A...334A";
const MESSAGE = "Sign in to the presentation consumer";

/** Generated and dependency directories the stage leaves out; everything else is copied. */
const GENERATED = new Set([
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
const LIMITS = {
  install: 240_000,
  build: 240_000,
  pack: 180_000,
  lock: 120_000,
  consumerInstall: 180_000,
  tsc: 60_000,
  vite: 120_000,
  server: 30_000,
  browser: 90_000,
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

type Stage = "stage" | "install" | "build" | "pack" | "consumer" | "typecheck" | "vite" | "browser";

type Json = Record<string, unknown>;

const state: {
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
  origin: string;
  close?: () => Promise<void>;
  browser?: Browser;
  digests: Record<string, string>;
  pnpmVersion?: string;
  prepackRan?: boolean;
} = {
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
  origin: "",
  digests: {},
};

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
function listFiles(root: string, dir = root): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory() ? listFiles(root, path) : [relative(root, path)];
    })
    .sort();
}

/** One digest over the relative paths and bytes of a file or of every file under a directory. */
function digest(path: string): string {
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

function guardedDigests(): Record<string, string> {
  return Object.fromEntries(GUARDED.map((path) => [path, digest(join(REPO_ROOT, path))]));
}

/** The working tree's tracked and new files, deleted ones and generated directories left out. */
function candidateFiles(): string[] {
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

function serve(root: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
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
    const timer = setTimeout(() => reject(new Error("the server did not listen")), LIMITS.server);
    server.listen(0, "127.0.0.1", () => {
      clearTimeout(timer);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function prepare(): Promise<void> {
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

  const server = await serve(join(state.consumer, "dist"));
  state.origin = server.origin;
  state.close = server.close;
  state.browser = await chromium.launch({ headless: true });
  state.reached.add("browser");
}

beforeAll(async () => {
  try {
    await prepare();
  } catch (error) {
    state.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
}, TIMEOUT);

afterAll(async () => {
  await state.browser?.close().catch(() => undefined);
  await state.close?.().catch(() => undefined);
  for (const root of state.roots) rmSync(root, { recursive: true, force: true });
}, TIMEOUT);

/** Asserts the harness reached `stage`, with the failed stage's record otherwise. */
function reached(stage: Stage): void {
  expect(
    state.reached.has(stage),
    `the harness stopped before ${stage} (${state.copied} files staged):\n${state.error ?? ""}`,
  ).toBe(true);
}

type Session = {
  context: BrowserContext;
  page: Page;
  network: { settings: { quick_sign: boolean }; unhandled: string[] };
  requests: Array<{ url: string; type: string }>;
  failures: Array<{ url: string; type: string; error: string }>;
  pageErrors: string[];
};

/** A fresh browser context on the consumer page, its network faked, the widget not mounted yet. */
async function open(viewport?: { width: number; height: number }, path = "/"): Promise<Session> {
  reached("browser");
  const context = await state.browser!.newContext(viewport ? { viewport } : {});
  const page = await context.newPage();
  const { FakeNetwork } = (await import(/* @vite-ignore */ FAKE_NETWORK)) as {
    FakeNetwork: new (page: Page) => Session["network"] & { install(): Promise<void> };
  };
  const network = new FakeNetwork(page);
  network.settings.quick_sign = false;
  await network.install();
  const session: Session = { context, page, network, requests: [], failures: [], pageErrors: [] };
  page.on("request", (request) =>
    session.requests.push({ url: request.url(), type: request.resourceType() }),
  );
  page.on("requestfailed", (request) =>
    session.failures.push({
      url: request.url(),
      type: request.resourceType(),
      error: request.failure()?.errorText ?? "",
    }),
  );
  page.on("pageerror", (error) => session.pageErrors.push(String(error)));
  await page.goto(`${state.origin}${path}`);
  await page.waitForFunction("window.__consumerReady === true", undefined, { timeout: 15_000 });
  return session;
}

/** What a host's rules give its own text, link and button, read from the computed styles. */
async function hostStyles(page: Page) {
  return page.evaluate(() => {
    const pick = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        color: style.color,
        fontFamily: style.fontFamily,
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderTopLeftRadius,
        textTransform: style.textTransform,
        textDecoration: style.textDecorationLine,
      };
    };
    return {
      root: getComputedStyle(document.documentElement).fontSize,
      body: pick("body"),
      text: pick("#host-probe"),
      link: pick("#host-probe a"),
      button: pick("#host-button"),
    };
  });
}

async function log(page: Page): Promise<Array<{ name: string; detail?: unknown }>> {
  return page.evaluate("window.__consumer.log()");
}

async function mount(session: Session): Promise<void> {
  await session.page.getByRole("button", { name: "Mount widget" }).click();
  await session.page.getByRole("button", { name: "Open connect" }).waitFor({ timeout: 15_000 });
}

const signInDialog = (page: Page) => page.locator("[role=dialog][data-slot=dialog-content]");

async function connectByEmail(session: Session): Promise<void> {
  const { page } = session;
  await page.getByRole("button", { name: "Open connect" }).click();
  const dialog = signInDialog(page);
  await dialog.getByRole("button", { name: "Continue with email" }).click();
  await dialog.getByLabel("Email address").fill(EMAIL);
  await dialog.getByRole("button", { name: "Send code" }).click();
  await dialog.getByText(`Enter the code sent to ${EMAIL}.`).waitFor();
  await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await page
    .locator('[data-testid=account][data-account-type="smart"]')
    .waitFor({ timeout: 30_000 });
  await page.locator('[data-testid=account][data-signing-mode="prompt"]').waitFor();
  await signInDialog(page).waitFor({ state: "hidden" });
}

/** The page's settlements of `name`, read from the consumer's own record. */
async function settled(page: Page, name: string) {
  return (await log(page)).filter((entry) => entry.name.startsWith(`${name}:`));
}

async function eventually(check: () => Promise<boolean>, message: string): Promise<void> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect.fail(message);
}

/**
 * Resolves once no finite animation is still running on the page and `locator`'s box has held
 * still across two animation frames, so geometry is read from the settled layout.
 */
async function layoutSettled(locator: Locator): Promise<void> {
  await locator.evaluate(async (node) => {
    const running = () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)),
        );
    for (let pending = running(); pending.length > 0; pending = running()) {
      await Promise.all(pending.map((animation) => animation.finished.catch(() => undefined)));
    }
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let last = "";
    for (;;) {
      await frame();
      const rect = node.getBoundingClientRect();
      const now = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (now === last) return;
      last = now;
    }
  });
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
    "connects by email through the presentation connect view, refusing a wrong code first",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        await mount(session);
        await page.getByRole("button", { name: "Open connect" }).click();
        const dialog = signInDialog(page);
        await dialog.waitFor();
        expect(await page.getByRole("dialog", { name: "Sign in" }).count(), "dialog name").toBe(1);
        expect(await dialog.locator('[data-slot="connect-view"]').count(), "the connect view").toBe(
          1,
        );
        const labels = await dialog.getByRole("button").allTextContents();
        expect(labels.slice(0, 3)).toEqual([
          "Continue with X",
          "Continue with Google",
          "Continue with email",
        ]);
        const slots = await dialog
          .locator('button:not([data-slot="dialog-close"])')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-slot")));
        expect(slots.filter((slot) => slot !== "button")).toEqual([]);
        // Focus moves into the dialog when it opens.
        await eventually(
          () => dialog.evaluate((node) => node.contains(document.activeElement)),
          "focus did not move into the sign-in dialog",
        );

        await dialog.getByRole("button", { name: "Continue with email" }).click();
        const email = dialog.getByLabel("Email address");
        await eventually(
          () => email.evaluate((node) => node === document.activeElement),
          "the email screen did not focus its input",
        );
        await email.pressSequentially(EMAIL);
        await page.keyboard.press("Enter");
        await dialog.getByText(`Enter the code sent to ${EMAIL}.`).waitFor();

        await dialog.getByLabel("Verification code").fill("000000");
        await dialog.getByRole("button", { name: "Sign in" }).click();
        await page
          .getByRole("region", { name: "Notifications" })
          .getByText("Invalid code. Please try again.")
          .waitFor();
        expect(await dialog.getByLabel("Verification code").isVisible()).toBe(true);

        await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
        await dialog.getByRole("button", { name: "Sign in" }).click();
        await page
          .locator('[data-testid=account][data-account-type="smart"]')
          .waitFor({ timeout: 30_000 });
        await signInDialog(page).waitFor({ state: "hidden" });
        expect(session.pageErrors).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "opens one sign-in dialog for repeated activation and closes it on Escape, reopening clean",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        await mount(session);
        await page.getByRole("button", { name: "Open connect" }).dblclick();
        await signInDialog(page).waitFor();
        expect(await signInDialog(page).count()).toBe(1);
        await page.keyboard.press("Escape");
        await signInDialog(page).waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Open connect" }).click();
        await signInDialog(page).waitFor();
        expect(await signInDialog(page).locator('[data-slot="connect-view"]').count()).toBe(1);
        await signInDialog(page).getByRole("button", { name: "Continue with email" }).click();
        await page.keyboard.press("Escape");
        await signInDialog(page).waitFor({ state: "hidden" });
        expect(session.pageErrors).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "settles every signature through the Review: refused three ways, then confirmed once each",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        await mount(session);
        await connectByEmail(session);
        const review = page.getByRole("dialog", { name: "Confirm Fluent signature" });
        const topLayerOpen = () =>
          page.evaluate(() =>
            Boolean(
              document.querySelector<HTMLDialogElement>("dialog[data-fluent-top-layer]")?.open,
            ),
          );
        const rejected = { name: "FluentReviewRejectedError", code: "signature_review_rejected" };

        await page.getByRole("button", { name: "Sign message" }).click();
        await review.waitFor();
        expect(await review.getByText("Fluent signature review").count()).toBe(1);
        expect(await review.getByRole("heading", { name: "Sign message" }).count()).toBe(1);
        expect(await review.getByText(ACCOUNT_LABEL).count()).toBe(1);
        expect(await review.getByText(state.origin).count()).toBe(1);
        expect(await review.getByRole("document", { name: "Message" }).textContent()).toBe(MESSAGE);
        expect(
          await review.evaluate((node) => Boolean(node.closest("dialog[data-fluent-top-layer]"))),
        ).toBe(true);
        expect(await topLayerOpen()).toBe(true);
        expect(await settled(page, "signMessage")).toEqual([]);

        await review.getByRole("button", { name: "Cancel" }).click();
        await review.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Sign message" }).click();
        await review.getByRole("button", { name: "Close" }).click();
        await review.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Sign message" }).click();
        await review.waitFor();
        // The backdrop around the panel is a pointer shortcut for Cancel.
        await page.mouse.click(4, 4);
        await review.waitFor({ state: "hidden" });
        await eventually(
          async () => (await settled(page, "signMessage")).length === 3,
          "the three refusals did not settle",
        );
        expect(await settled(page, "signMessage")).toEqual([
          { name: "signMessage:rejected", detail: rejected },
          { name: "signMessage:rejected", detail: rejected },
          { name: "signMessage:rejected", detail: rejected },
        ]);
        expect(await topLayerOpen()).toBe(false);

        // Confirmed from the keyboard, a trusted activation.
        await page.getByRole("button", { name: "Sign message" }).click();
        await review.getByRole("button", { name: "Confirm and sign" }).focus();
        await page.keyboard.press("Enter");
        await review.waitFor({ state: "hidden" });
        // Confirmed by a double click: the second click finds no Review to confirm again.
        await page.getByRole("button", { name: "Sign message" }).click();
        await review.getByRole("button", { name: "Confirm and sign" }).dblclick();
        await review.waitFor({ state: "hidden" });
        await eventually(
          async () => (await settled(page, "signMessage")).length >= 5,
          "the confirmed signatures did not settle",
        );
        const confirmed = (await settled(page, "signMessage")).slice(3);
        expect(confirmed.map((entry) => entry.name)).toEqual([
          "signMessage:resolved",
          "signMessage:resolved",
        ]);
        for (const entry of confirmed) expect(String(entry.detail)).toMatch(/^0x[0-9a-f]+$/i);

        await page.getByRole("button", { name: "Sign typed data" }).click();
        await review.waitFor();
        expect(await review.getByRole("heading", { name: "Sign typed data" }).count()).toBe(1);
        expect(await review.getByText("Order", { exact: true }).count()).toBe(1);
        expect(await settled(page, "signTypedData")).toEqual([]);
        await review.getByRole("button", { name: "Confirm and sign" }).click();
        await review.waitFor({ state: "hidden" });
        await eventually(
          async () => (await settled(page, "signTypedData")).length === 1,
          "the typed-data signature did not settle",
        );
        const typed = await settled(page, "signTypedData");
        expect(typed[0]?.name).toBe("signTypedData:resolved");
        // The typed-data request was asked and settled after the double click: a second
        // confirmation from it would have settled by now, so the five stand.
        expect((await settled(page, "signMessage")).length).toBe(5);
        expect(await topLayerOpen()).toBe(false);
        expect(
          await page.evaluate(() => document.activeElement?.isConnected ?? true),
          "focus was left on a removed element",
        ).toBe(true);
        expect(session.pageErrors).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "keeps the host's styles through mount, Connect and unmount, and loads its own fonts locally",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        const before = await hostStyles(page);
        expect(before.root).toBe("10px");
        expect(before.button?.backgroundColor).toBe("rgb(255, 0, 255)");

        await mount(session);
        await page.getByRole("button", { name: "Open connect" }).click();
        const dialog = signInDialog(page);
        await dialog.waitFor();
        expect(await hostStyles(page)).toEqual(before);
        const widgetFont = await dialog
          .getByRole("button", { name: "Continue with email" })
          .evaluate((node) => getComputedStyle(node).fontFamily);
        expect(widgetFont).toContain("Fluent Inter");
        const widgetButton = await dialog
          .getByRole("button", { name: "Continue with email" })
          .evaluate((node) => getComputedStyle(node).backgroundColor);
        expect(widgetButton).not.toBe("rgb(255, 0, 255)");

        const faces = await page.evaluate(async () => {
          const loaded = await document.fonts.load('16px "Fluent Inter"', "aā");
          return loaded.map((face) => face.status);
        });
        expect(faces).toEqual(["loaded", "loaded"]);
        const origin = new RegExp(`^${state.origin.replaceAll(".", "\\.")}/`);
        // The widget's own faces; a wallet vendor's modal may fetch its fonts from its own host.
        const interRequests = session.requests.filter((request) =>
          request.url.includes("inter-latin"),
        );
        expect(interRequests.map((request) => request.type)).toEqual(["font", "font"]);
        for (const request of interRequests) expect(request.url, "font origin").toMatch(origin);
        const required = session.failures.filter((failure) => origin.test(failure.url));
        expect(required).toEqual([]);

        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Unmount widget" }).click();
        await page.getByRole("button", { name: "Mount widget" }).waitFor();
        expect(await hostStyles(page)).toEqual(before);
        const leftovers = await page.evaluate(() => ({
          roots: document.querySelectorAll(".fluent-root").length,
          portals: document.querySelectorAll("[data-fluent-portal-root]").length,
          topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
          toasts: document.querySelectorAll("[data-fluent-toast-layer]").length,
        }));
        expect(leftovers).toEqual({ roots: 0, portals: 0, topLayers: 0, toasts: 0 });
        expect(session.pageErrors).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "routes toasts, the Review and focus through the widget's own layers, fetching no new host",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        await mount(session);
        await page.getByRole("button", { name: "Open connect" }).click();
        const dialog = signInDialog(page);
        await dialog.getByRole("button", { name: "Continue with email" }).click();
        await dialog.getByLabel("Email address").fill(EMAIL);
        await dialog.getByRole("button", { name: "Send code" }).click();
        await dialog.getByLabel("Verification code").fill("000000");
        await dialog.getByRole("button", { name: "Sign in" }).click();
        const toast = page.getByText("Invalid code. Please try again.");
        await toast.waitFor();
        // A toast sits inside the open widget dialog, under the widget's theme root.
        expect(
          await toast.evaluate((node) => ({
            inDialog: Boolean(node.closest("[role=dialog][data-slot=dialog-content]")),
            inRoot: Boolean(node.closest(".fluent-root")),
          })),
        ).toEqual({ inDialog: true, inRoot: true });
        await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
        await dialog.getByRole("button", { name: "Sign in" }).click();
        await page
          .locator('[data-testid=account][data-account-type="smart"]')
          .waitFor({ timeout: 30_000 });
        await dialog.waitFor({ state: "hidden" });
        await eventually(
          () => page.evaluate(() => document.activeElement?.textContent === "Open connect"),
          "focus did not return to the control that opened Connect",
        );

        await page.getByRole("button", { name: "Sign message" }).click();
        const review = page.getByRole("dialog", { name: "Confirm Fluent signature" });
        await review.waitFor();
        expect(
          await review.evaluate((node) => ({
            label: node.getAttribute("aria-label"),
            labelledBy: node.getAttribute("aria-labelledby"),
            inTopLayer: Boolean(node.closest("dialog[data-fluent-top-layer]")),
            inRoot: Boolean(node.closest(".fluent-root")),
            portalRoots: document.querySelectorAll("[data-fluent-portal-root]").length,
            topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
          })),
        ).toEqual({
          label: "Confirm Fluent signature",
          labelledBy: null,
          inTopLayer: true,
          inRoot: true,
          portalRoots: 1,
          topLayers: 1,
        });
        await review.getByRole("button", { name: "Cancel" }).click();
        await review.waitFor({ state: "hidden" });
        await eventually(
          () => page.evaluate(() => document.activeElement?.textContent === "Sign message"),
          "focus did not return to the control that asked for the signature",
        );

        // The bundled wallet modal reaches its own hosts, which the fake network aborts; nothing
        // else, and no script, stylesheet or font, leaves the page's origin.
        const foreign = session.requests
          .filter((request) => ["script", "stylesheet", "font"].includes(request.type))
          .map((request) => new URL(request.url).host)
          .filter((host) => !state.origin.endsWith(host));
        expect([...new Set(foreign)].filter((host) => host !== "fonts.reown.com")).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
        expect(session.pageErrors).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "keeps a nested overlay over the open drawer, closing it alone before the drawer",
    async () => {
      const session = await open();
      try {
        const { page } = session;
        await mount(session);
        await connectByEmail(session);
        await page.getByRole("button", { name: "Open account" }).click();
        const drawer = page.locator("[data-slot=drawer-popup]");
        await drawer.waitFor();
        await eventually(
          () => drawer.evaluate((node) => node.contains(document.activeElement)),
          "focus did not move into the drawer",
        );
        const layered = (node: Element) => ({
          inRoot: Boolean(node.closest(".fluent-root")),
          inWidgetLayer: Boolean(
            node.closest("[data-fluent-portal-root], dialog[data-fluent-top-layer]"),
          ),
          inDocument: node.getRootNode() === document,
        });
        expect(await drawer.evaluate(layered)).toEqual({
          inRoot: true,
          inWidgetLayer: true,
          inDocument: true,
        });

        // The account menu's popup opens over the drawer, in the widget's layers; Escape closes
        // the popup alone and gives focus back to its trigger inside the drawer.
        const menu = drawer.getByRole("combobox", { name: "Account actions" });
        await menu.click();
        const settings = page.getByRole("option", { name: "Settings" });
        await settings.waitFor();
        expect(await settings.evaluate(layered)).toEqual({
          inRoot: true,
          inWidgetLayer: true,
          inDocument: true,
        });
        await page.keyboard.press("Escape");
        await settings.waitFor({ state: "hidden" });
        expect(await drawer.isVisible()).toBe(true);
        await eventually(
          () => menu.evaluate((node) => node === document.activeElement),
          "focus did not return to the account menu",
        );

        // A second nested popup, the Gas token list on the Settings page, behaves the same.
        await menu.click();
        await settings.click();
        const gasToken = drawer.locator("#gas-payment");
        await eventually(() => gasToken.isEnabled(), "the Gas token control stayed disabled");
        await gasToken.click();
        const options = page.getByRole("listbox");
        await options.waitFor();
        expect(await options.evaluate(layered)).toEqual({
          inRoot: true,
          inWidgetLayer: true,
          inDocument: true,
        });
        await page.keyboard.press("Escape");
        await options.waitFor({ state: "hidden" });
        expect(await drawer.isVisible()).toBe(true);
        await eventually(
          () => gasToken.evaluate((node) => node === document.activeElement),
          "focus did not return to the Gas token control",
        );

        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        await eventually(
          () => page.evaluate(() => document.activeElement?.textContent === "Open account"),
          "focus did not return to the control that opened the drawer",
        );
        await page.getByRole("button", { name: "Unmount widget" }).click();
        await page.getByRole("button", { name: "Mount widget" }).waitFor();
        expect(
          await page.evaluate(() => ({
            roots: document.querySelectorAll(".fluent-root").length,
            portals: document.querySelectorAll("[data-fluent-portal-root]").length,
            topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
            toasts: document.querySelectorAll("[data-fluent-toast-layer]").length,
          })),
        ).toEqual({ roots: 0, portals: 0, topLayers: 0, toasts: 0 });
        expect(session.pageErrors).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "runs inside an App's shadow root, its overlays in the widget's own layers, cleaning up",
    async () => {
      const session = await open(undefined, "/?shadow");
      try {
        const { page } = session;
        const shadowHost = () =>
          page.evaluate(() => {
            const shadow = document.getElementById("shadow-host")?.shadowRoot;
            const button = shadow?.querySelector("#host-button");
            const style = button ? getComputedStyle(button) : null;
            return {
              button: style && {
                fontFamily: style.fontFamily,
                backgroundColor: style.backgroundColor,
                textTransform: style.textTransform,
              },
              widgetRoots: shadow?.querySelectorAll(".fluent-root").length ?? -1,
              focused: shadow?.activeElement?.textContent ?? null,
            };
          });
        const before = await shadowHost();
        expect(before.button?.backgroundColor).toBe("rgb(255, 0, 255)");
        const documentBefore = await hostStyles(page);
        expect(
          await page.evaluate(() => document.getElementById("root")?.childElementCount),
          "the App rendered outside its shadow root",
        ).toBe(0);

        await mount(session);
        await page.getByRole("button", { name: "Open connect" }).click();
        const dialog = signInDialog(page);
        await dialog.waitFor();
        expect(
          await dialog.evaluate((node) => ({
            inDocument: node.getRootNode() === document,
            inRoot: Boolean(node.closest(".fluent-root")),
            views: node.querySelectorAll('[data-slot="connect-view"]').length,
            font: getComputedStyle(node).fontFamily.includes("Fluent Inter"),
          })),
        ).toEqual({ inDocument: true, inRoot: true, views: 1, font: true });
        expect(
          await dialog
            .getByRole("button", { name: "Continue with email" })
            .evaluate((node) => getComputedStyle(node).backgroundColor),
        ).not.toBe("rgb(255, 0, 255)");
        await eventually(
          () => dialog.evaluate((node) => node.contains(document.activeElement)),
          "focus did not move into the sign-in dialog",
        );

        // A refusal's toast sits inside the open dialog, then the right code signs in.
        await dialog.getByRole("button", { name: "Continue with email" }).click();
        await dialog.getByLabel("Email address").fill(EMAIL);
        await dialog.getByRole("button", { name: "Send code" }).click();
        await dialog.getByLabel("Verification code").fill("000000");
        await dialog.getByRole("button", { name: "Sign in" }).click();
        const toast = page.getByText("Invalid code. Please try again.");
        await toast.waitFor();
        expect(
          await toast.evaluate((node) =>
            Boolean(node.closest("[role=dialog][data-slot=dialog-content]")),
          ),
        ).toBe(true);
        await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
        await dialog.getByRole("button", { name: "Sign in" }).click();
        await page
          .locator('[data-testid=account][data-account-type="smart"]')
          .waitFor({ timeout: 30_000 });
        await dialog.waitFor({ state: "hidden" });
        await eventually(
          async () => (await shadowHost()).focused === "Open connect",
          "focus did not return into the shadow root's Open connect",
        );

        // The Review opens in the document's top layer and hands focus back into the shadow root.
        await page.getByRole("button", { name: "Sign message" }).click();
        const review = page.getByRole("dialog", { name: "Confirm Fluent signature" });
        await review.waitFor();
        expect(
          await review.evaluate((node) => ({
            inDocument: node.getRootNode() === document,
            inTopLayer: Boolean(node.closest("dialog[data-fluent-top-layer]")),
          })),
        ).toEqual({ inDocument: true, inTopLayer: true });
        await review.getByRole("button", { name: "Cancel" }).click();
        await review.waitFor({ state: "hidden" });
        await eventually(
          async () => (await settled(page, "signMessage")).length === 1,
          "the refusal did not settle",
        );
        expect((await settled(page, "signMessage"))[0]?.name).toBe("signMessage:rejected");
        await eventually(
          async () => (await shadowHost()).focused === "Sign message",
          "focus did not return into the shadow root's Sign message",
        );

        await page.getByRole("button", { name: "Open account" }).click();
        const drawer = page.locator("[data-slot=drawer-popup]");
        await drawer.waitFor();
        expect(await drawer.evaluate((node) => node.getRootNode() === document)).toBe(true);
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });

        const faces = await page.evaluate(async () =>
          (await document.fonts.load('16px "Fluent Inter"', "aā")).map((face) => face.status),
        );
        expect(faces).toEqual(["loaded", "loaded"]);
        const origin = new RegExp(`^${state.origin.replaceAll(".", "\\.")}/`);
        const interRequests = session.requests.filter((request) =>
          request.url.includes("inter-latin"),
        );
        expect(interRequests.length).toBeGreaterThan(0);
        for (const request of interRequests) expect(request.url, "font origin").toMatch(origin);

        await page.getByRole("button", { name: "Unmount widget" }).click();
        await page.getByRole("button", { name: "Mount widget" }).waitFor();
        const after = await shadowHost();
        expect(after.button).toEqual(before.button);
        expect(after.widgetRoots).toBe(0);
        expect(await hostStyles(page)).toEqual(documentBefore);
        expect(
          await page.evaluate(() => ({
            roots: document.querySelectorAll(".fluent-root").length,
            portals: document.querySelectorAll("[data-fluent-portal-root]").length,
            topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
            toasts: document.querySelectorAll("[data-fluent-toast-layer]").length,
          })),
        ).toEqual({ roots: 0, portals: 0, topLayers: 0, toasts: 0 });
        expect(session.pageErrors).toEqual([]);
        expect(session.network.unhandled).toEqual([]);
      } finally {
        await session.context.close();
      }
    },
    LIMITS.browser,
  );

  it(
    "leaves the checkout's dist trees, manifests and lockfile untouched at the end",
    () => {
      reached("stage");
      expect(guardedDigests()).toEqual(state.digests);
    },
    LIMITS.cleanup,
  );
});

/** The two widths the Storybook reference states are drawn at. */
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, dialog: 384, review: 520 },
  { name: "mobile", width: 390, height: 844, dialog: 358, review: 342 },
];

type Box = { x: number; y: number; width: number; height: number };

/** `actual` within two pixels of `expected`, the rounding a renderer may move a box by. */
function near(actual: number, expected: number, what: string): void {
  expect(Math.abs(actual - expected), `${what}: ${actual} against ${expected}`).toBeLessThanOrEqual(
    2,
  );
}

describe("the widget's reference appearance", () => {
  for (const viewport of VIEWPORTS) {
    it(
      `keeps the Connect and Review reference states on ${viewport.name}`,
      async () => {
        const session = await open({ width: viewport.width, height: viewport.height });
        try {
          const { page } = session;
          await mount(session);
          await page.getByRole("button", { name: "Open connect" }).click();
          const dialog = signInDialog(page);
          await dialog.waitFor();
          await layoutSettled(dialog);
          const facts = await dialog.evaluate((node) => {
            const box = (element: Element | null | undefined) => {
              const rect = element?.getBoundingClientRect();
              return rect
                ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
                : { x: Number.NaN, y: Number.NaN, width: Number.NaN, height: Number.NaN };
            };
            const byText = (text: string) =>
              [...node.querySelectorAll("*")].find(
                (element) => element.children.length === 0 && element.textContent === text,
              );
            const button = (text: string) =>
              [...node.querySelectorAll("button")].find(
                (element) => element.textContent?.trim() === text,
              );
            const badge = byText("Recommended");
            const panel = badge?.parentElement;
            const ring = panel ? getComputedStyle(panel, "::before") : undefined;
            const methods = ["Continue with X", "Continue with Google", "Continue with email"].map(
              (text) => {
                const element = button(text);
                const style = element ? getComputedStyle(element) : undefined;
                const icon = element?.querySelector("svg");
                return {
                  text,
                  box: box(element),
                  background: style?.backgroundColor,
                  color: style?.color,
                  // The icon leads the label: drawn, and wholly left of the button's centre.
                  icon: icon
                    ? box(icon).width > 0 &&
                      box(icon).x + box(icon).width < box(element).x + box(element).width / 2
                    : false,
                  inPanel: Boolean(panel && element && panel.contains(element)),
                };
              },
            );
            const footer = [...node.querySelectorAll("p")].find((element) =>
              element.textContent?.startsWith("Gasless transactions"),
            );
            const wallet = button("Connect with other wallets");
            return {
              dialog: box(node),
              radius: getComputedStyle(node).borderTopLeftRadius,
              background: getComputedStyle(node).backgroundColor,
              font: getComputedStyle(node).fontFamily,
              title: box([...node.querySelectorAll("h2")].find((h) => h.textContent === "Sign in")),
              badges: [...node.querySelectorAll("*")].filter(
                (element) => element.children.length === 0 && element.textContent === "Recommended",
              ).length,
              badge: box(badge),
              panel: box(panel),
              ring: ring ? ring.maskImage || ring.getPropertyValue("-webkit-mask-image") : "none",
              methods,
              footer: box(footer),
              footerInPanel: Boolean(panel && footer && panel.contains(footer)),
              links: ["Terms of Use", "Privacy Policy"].map((text) => {
                const link = [...node.querySelectorAll("a")].find((a) => a.textContent === text);
                return { text, inPanel: Boolean(panel && link && panel.contains(link)) };
              }),
              wallet: box(wallet),
              walletBackground: wallet ? getComputedStyle(wallet).backgroundColor : undefined,
            };
          });

          // The dialog: its width per viewport, centred, rounded and black.
          near(facts.dialog.width, viewport.dialog, "dialog width");
          near(facts.dialog.x, (viewport.width - viewport.dialog) / 2, "dialog left");
          expect(facts.dialog.y + facts.dialog.height).toBeLessThanOrEqual(viewport.height);
          expect(facts.radius).toBe("24px");
          expect(facts.background).toBe("oklch(0 0 0)");
          expect(facts.font).toContain("Fluent Inter");

          // The title sits above the panel; one Recommended badge astride the panel's top edge.
          expect(facts.title.height).toBeGreaterThan(0);
          expect(facts.title.y + facts.title.height).toBeLessThanOrEqual(facts.badge.y);
          expect(facts.badges).toBe(1);
          near(facts.badge.width, 104, "badge width");
          near(
            facts.badge.x + facts.badge.width / 2,
            facts.panel.x + facts.panel.width / 2,
            "badge centre",
          );
          near(facts.badge.y + facts.badge.height / 2, facts.panel.y, "badge across the top edge");
          near(facts.panel.x - facts.dialog.x, 26, "panel inset");
          near(facts.panel.width, viewport.dialog - 52, "panel width");
          near(facts.panel.height, 208, "panel height");
          // The ring: the gradient border masked open behind the badge.
          expect(facts.ring).toContain("calc(50% - 60px)");
          expect(facts.ring).toContain("calc(50% + 60px)");

          // The methods: X emphasised in white, the others on the translucent button colour,
          // each with its icon on the left, stacked inside the panel.
          const [x, google, email] = facts.methods;
          expect(x?.background).toBe("rgb(255, 255, 255)");
          expect(x?.color).toBe("oklch(0.205 0 0)");
          for (const method of [google, email]) {
            expect(method?.background, method?.text).toBe(google?.background);
            expect(method?.background, method?.text).not.toBe(x?.background);
            expect(method?.color, method?.text).toBe("oklch(0.985 0 0)");
          }
          for (const [index, method] of facts.methods.entries()) {
            expect(method.inPanel, method.text).toBe(true);
            expect(method.icon, `${method.text} has its icon`).toBe(true);
            near(method.box.height, 40, `${method.text} height`);
            near(method.box.width, facts.panel.width - 40, `${method.text} width`);
            near(method.box.y, facts.panel.y + 20 + index * 48, `${method.text} top`);
          }
          // The footer and the legal links inside the panel, under the methods; the wallet row
          // outside it, under the panel, without a fill.
          expect(facts.footerInPanel).toBe(true);
          expect(facts.footer.y).toBeGreaterThanOrEqual((email?.box.y ?? 0) + 40);
          expect(facts.links).toEqual([
            { text: "Terms of Use", inPanel: true },
            { text: "Privacy Policy", inPanel: true },
          ]);
          expect(facts.wallet.y).toBeGreaterThanOrEqual(facts.panel.y + facts.panel.height);
          expect(facts.walletBackground).toBe("rgba(0, 0, 0, 0)");

          // The keyboard walks the methods, the links, the wallet row and Close, in that order.
          const order: string[] = [];
          for (let step = 0; step < 7; step++) {
            await page.keyboard.press("Tab");
            order.push(
              await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""),
            );
          }
          expect(order).toEqual([
            "Continue with X",
            "Continue with Google",
            "Continue with email",
            "Terms of Use",
            "Privacy Policy",
            "Connect with other wallets",
            "Close",
          ]);

          // Drawn by the Presentation package: its connect view and its button on every control.
          expect(
            await dialog.locator('[data-slot="connect-view"]').count(),
            "the connect view",
          ).toBe(1);
          const slots = await dialog
            .locator('button:not([data-slot="dialog-close"])')
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-slot")));
          expect(
            slots.filter((slot) => slot !== "button"),
            "controls not drawn by the package",
          ).toEqual([]);

          // The Review, by its legacy name, centred at its width for this viewport.
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await connectByEmail(session);
          await page.getByRole("button", { name: "Sign message" }).click();
          const review = page.getByRole("dialog", { name: "Confirm Fluent signature" });
          await review.waitFor();
          await layoutSettled(review);
          const reviewBox = (await review.boundingBox()) as Box;
          near(reviewBox.width, viewport.review, "Review width");
          near(reviewBox.x, (viewport.width - viewport.review) / 2, "Review left");
          expect(reviewBox.y + reviewBox.height).toBeLessThanOrEqual(viewport.height);
          await review.getByRole("button", { name: "Cancel" }).click();
          await review.waitFor({ state: "hidden" });

          expect(session.pageErrors).toEqual([]);
          expect(session.network.unhandled).toEqual([]);
        } finally {
          await session.context.close();
        }
      },
      LIMITS.browser,
    );
  }
});
