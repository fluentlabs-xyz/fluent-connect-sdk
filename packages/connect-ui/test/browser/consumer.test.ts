/**
 * `@fluent.xyz/connect-ui` as an external App consumes it, end to end and in real Chromium.
 *
 * Before the cases run, the harness packs the package with `scripts/pack.ts`, verifies the pin
 * with `scripts/verify-pin.ts`, copies the consumer fixture (`test/consumer`) into the OS temp
 * directory, outside any workspace, and vendors the tarball there. `test/consumerLock.ts` sets the
 * tarball's integrity in the copy's lockfile, the only entry a fresh tarball changes; the harness
 * installs frozen from an empty pnpm store of its own, reinstalls frozen and offline from that
 * store, requires both installs to leave the lockfile as prepared, typechecks with `tsc`, builds
 * with Vite and serves the production output from a local static server. Playwright and its Chromium come from
 * the consumer's own install. Nothing is faked: every callback the cases read is the consumer's
 * own record of what the package delivered.
 *
 * A stage that fails is recorded rather than thrown, and each case asserts the stages it needs,
 * so a missing build or script fails every case with the stage's output.
 */
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize, relative, sep } from "node:path";
import { after, before, test } from "node:test";
import { parse } from "yaml";

import {
  dependencyClosure,
  isFile,
  isForbiddenPackage,
  isInside,
  listFiles,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  type PackResult,
  packInto,
  REPO_ROOT,
  type RunResult,
  run,
  runScript,
  VALUE_EXPORTS,
} from "../harness.ts";
import { frozenInstall, prepareConsumerLock } from "../consumerLock.ts";
import {
  CONNECT,
  CONSUMER_FIXTURE,
  FIELD,
  METHODS,
  packageOfModule,
  REVIEW,
  VENDORED_TARBALL,
} from "./manifest.ts";

type Box = { x: number; y: number; width: number; height: number };

/** The part of Playwright's `Locator` the cases use. */
interface Locator {
  click(): Promise<void>;
  focus(): Promise<void>;
  press(key: string): Promise<void>;
  pressSequentially(text: string): Promise<void>;
  isDisabled(): Promise<boolean>;
  isVisible(): Promise<boolean>;
  getAttribute(name: string): Promise<string | null>;
  boundingBox(): Promise<Box | null>;
  count(): Promise<number>;
  inputValue(): Promise<string>;
  textContent(): Promise<string | null>;
  allTextContents(): Promise<string[]>;
  first(): Locator;
  locator(selector: string): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByLabel(text: string, options?: { exact?: boolean }): Locator;
  getByText(text: string, options?: { exact?: boolean }): Locator;
}

type Request = { url(): string; method(): string };
type Response = { url(): string; status(): number; headers(): Record<string, string> };

/** The part of Playwright's `Page` the cases use. */
interface Page {
  goto(url: string): Promise<unknown>;
  waitForFunction(
    expression: string,
    arg?: unknown,
    options?: { timeout?: number },
  ): Promise<unknown>;
  evaluate<R>(expression: string): Promise<R>;
  keyboard: { press(key: string): Promise<void> };
  mouse: { click(x: number, y: number): Promise<void> };
  locator(selector: string): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByLabel(text: string, options?: { exact?: boolean }): Locator;
  getByText(text: string, options?: { exact?: boolean }): Locator;
  on(event: "request", handler: (request: Request) => void): void;
  on(event: "response", handler: (response: Response) => void): void;
  on(event: "pageerror", handler: (error: Error) => void): void;
}

interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

type LogEntry = { name: string; detail?: unknown };
type Layers = {
  portalRoots: number;
  portalRootClasses: string[];
  topLayers: number;
  topLayerOpen: boolean[];
  topLayerClasses: string[];
  dialogs: number;
  dialogInTopLayer: boolean;
};

type Stage = "pack" | "verify" | "install" | "frozen" | "typecheck" | "build" | "browser";

const state: {
  error?: string;
  reached: Set<Stage>;
  work: string;
  consumer: string;
  pack?: PackResult;
  lockDrift: string[];
  lockfile?: Record<string, unknown>;
  frozen?: RunResult;
  installed?: string;
  graph?: RunResult;
  modules: string[];
  origin: string;
  close?: () => Promise<void>;
  browser?: Browser;
  page?: Page;
  requests: Array<{ url: string; method: string }>;
  responses: Array<{ url: string; status: number; type: string }>;
  pageErrors: string[];
} = {
  reached: new Set(),
  work: "",
  consumer: "",
  lockDrift: [],
  modules: [],
  origin: "",
  requests: [],
  responses: [],
  pageErrors: [],
};

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

/** Serves `root` on an ephemeral localhost port, the way a static host serves a Vite build. */
function serve(root: string): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const file = normalize(join(root, path === "/" ? "index.html" : path));
    if (!isInside(file, root) || !isFile(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/**
 * The entries of `installed` that differ from `committed` outside the `@fluent.xyz/connect-ui` entries,
 * across importers, packages and snapshots: the third-party pins a fresh tarball must not move.
 */
function lockDrift(
  committed: Record<string, unknown>,
  installed: Record<string, unknown>,
): string[] {
  const drift: string[] = [];
  const own = (key: string) => key.includes(PACKAGE_NAME);
  for (const key of new Set([...Object.keys(committed), ...Object.keys(installed)])) {
    if (["importers", "packages", "snapshots"].includes(key)) continue;
    if (JSON.stringify(committed[key]) !== JSON.stringify(installed[key])) drift.push(key);
  }
  for (const section of ["packages", "snapshots"]) {
    const was = (committed[section] ?? {}) as Record<string, unknown>;
    const is = (installed[section] ?? {}) as Record<string, unknown>;
    for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (own(key)) continue;
      if (JSON.stringify(was[key]) !== JSON.stringify(is[key])) drift.push(`${section}: ${key}`);
    }
  }
  type Importer = Record<string, Record<string, unknown> | undefined>;
  const importerWas = ((committed.importers ?? {}) as Record<string, Importer>)["."] ?? {};
  const importerIs = ((installed.importers ?? {}) as Record<string, Importer>)["."] ?? {};
  for (const group of new Set([...Object.keys(importerWas), ...Object.keys(importerIs)])) {
    const was = importerWas[group] ?? {};
    const is = importerIs[group] ?? {};
    for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (own(name)) continue;
      if (JSON.stringify(was[name]) !== JSON.stringify(is[name])) {
        drift.push(`importers: ${group}.${name}`);
      }
    }
  }
  return drift;
}

function fail(stage: string, result: RunResult): string {
  return `${stage} exited ${result.status}:\n${result.output}`;
}

async function prepare(): Promise<void> {
  // Canonical, so the realpath of an installed package compares with it (macOS: /var -> /private/var).
  state.work = realpathSync(mkdtempSync(join(tmpdir(), "connect-ui-consumer-")));
  state.consumer = join(state.work, "consumer");

  const pack = packInto(state.work);
  state.pack = pack;
  if (pack.error || !pack.manifest) {
    state.error = pack.error ?? "the pin manifest was not read";
    return;
  }
  state.reached.add("pack");

  const verified = runScript("verify-pin.ts", [
    "--manifest",
    pack.manifestPath,
    "--tarball",
    pack.tarball,
  ]);
  if (verified.status !== 0) {
    state.error = fail("verify-pin.ts", verified);
    return;
  }
  state.reached.add("verify");

  const committedLock = join(CONSUMER_FIXTURE, "pnpm-lock.yaml");
  if (!isFile(committedLock)) {
    state.error = "test/consumer has no committed pnpm-lock.yaml";
    return;
  }
  cpSync(CONSUMER_FIXTURE, state.consumer, {
    recursive: true,
    filter: (source) =>
      !relative(CONSUMER_FIXTURE, source)
        .split(sep)
        .some((part) => part === "node_modules" || part === "dist" || part === "vendor"),
  });
  mkdirSync(join(state.consumer, "vendor"), { recursive: true });
  cpSync(pack.tarball, join(state.consumer, VENDORED_TARBALL));

  const lockPath = join(state.consumer, "pnpm-lock.yaml");
  let prepared: string;
  try {
    prepared = prepareConsumerLock(state.consumer, pack.manifest);
  } catch (error) {
    state.error = `the copy's lockfile was not prepared: ${String(error)}`;
    return;
  }
  // Inside the work directory, so it starts empty and `after` removes it.
  const store = join(state.work, "store");

  const installed = frozenInstall(state.consumer, store);
  if (installed.status !== 0) {
    state.error = fail("pnpm install --frozen-lockfile", installed);
    return;
  }
  state.reached.add("install");
  const installedLock = readFileSync(lockPath, "utf8");
  const lockfile = parse(installedLock) as Record<string, unknown>;
  state.lockfile = lockfile;
  state.lockDrift = lockDrift(
    parse(readFileSync(committedLock, "utf8")) as Record<string, unknown>,
    lockfile,
  );
  if (installedLock !== prepared) {
    state.error = "the frozen install changed the prepared lockfile";
    return;
  }

  rmSync(join(state.consumer, "node_modules"), { recursive: true, force: true });
  state.frozen = frozenInstall(state.consumer, store, { offline: true });
  if (state.frozen.status !== 0) {
    state.error = fail("pnpm install --frozen-lockfile --offline", state.frozen);
    return;
  }
  if (readFileSync(lockPath, "utf8") !== prepared) {
    state.error = "the offline reinstall changed the prepared lockfile";
    return;
  }
  state.reached.add("frozen");
  const link = join(state.consumer, "node_modules", PACKAGE_NAME);
  state.installed = existsSync(link) ? realpathSync(link) : undefined;
  if (state.installed) {
    state.graph = runScript("check-dependency-graph.ts", [state.installed]);
  }

  const typecheck = run("pnpm", ["exec", "tsc", "--noEmit", "-p", "tsconfig.json"], state.consumer);
  if (typecheck.status !== 0) {
    state.error = fail("tsc", typecheck);
    return;
  }
  state.reached.add("typecheck");

  const build = run("pnpm", ["exec", "vite", "build"], state.consumer);
  if (build.status !== 0) {
    state.error = fail("vite build", build);
    return;
  }
  state.reached.add("build");
  const modulesFile = join(state.consumer, "dist", "bundle-modules.json");
  state.modules = isFile(modulesFile)
    ? (JSON.parse(readFileSync(modulesFile, "utf8")) as string[])
    : [];

  const server = await serve(join(state.consumer, "dist"));
  state.origin = server.origin;
  state.close = server.close;
  const require = createRequire(join(state.consumer, "package.json"));
  const { chromium } = require("playwright") as {
    chromium: { launch(options: { headless: boolean }): Promise<Browser> };
  };
  state.browser = await chromium.launch({ headless: true });
  const page = await state.browser.newPage();
  page.on("request", (request) => {
    state.requests.push({ url: request.url(), method: request.method() });
  });
  page.on("response", (response) => {
    state.responses.push({
      url: response.url(),
      status: response.status(),
      type: response.headers()["content-type"] ?? "",
    });
  });
  page.on("pageerror", (error) => {
    state.pageErrors.push(String(error));
  });
  state.page = page;
  state.reached.add("browser");
}

before(async () => {
  try {
    await prepare();
  } catch (error) {
    state.error = `the harness threw: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  }
});

after(async () => {
  await state.browser?.close().catch(() => undefined);
  await state.close?.().catch(() => undefined);
  if (state.work) rmSync(state.work, { recursive: true, force: true });
});

/** Asserts the harness reached `stage`, with the failed stage's output otherwise. */
function reached(stage: Stage): void {
  assert.ok(state.reached.has(stage), state.error ?? `the harness stopped before ${stage}`);
}

/** A freshly loaded consumer page, its callback record empty. */
async function fresh(): Promise<Page> {
  reached("browser");
  const page = state.page;
  assert.ok(page);
  await page.goto(`${state.origin}/`);
  try {
    await page.waitForFunction("window.__fluentReady === true", undefined, { timeout: 15_000 });
  } catch {
    assert.fail(`the consumer page did not render; page errors: ${state.pageErrors.join("\n")}`);
  }
  return page;
}

async function log(page: Page): Promise<LogEntry[]> {
  return page.evaluate<LogEntry[]>("window.__fluentProbe.log()");
}

async function entries(page: Page, name: string): Promise<LogEntry[]> {
  return (await log(page)).filter((entry) => entry.name === name);
}

async function layers(page: Page): Promise<Layers> {
  return page.evaluate<Layers>("window.__fluentProbe.layers()");
}

/** Waits until `expression` holds in the page, failing with `message` when it never does. */
async function eventually(page: Page, expression: string, message: string): Promise<void> {
  try {
    await page.waitForFunction(expression, undefined, { timeout: 5_000 });
  } catch {
    assert.fail(message);
  }
}

/** Clicks the centre of `locator` with the mouse, as a person would, even when it is disabled. */
async function mouseClick(page: Page, locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  assert.ok(box, "the element has no box to click");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Presses Tab until the focused element's name is `text`, and returns whether it got there. */
async function tabTo(page: Page, text: string, limit = 20): Promise<boolean> {
  for (let step = 0; step < limit; step += 1) {
    await page.keyboard.press("Tab");
    const active = await page.evaluate<{ text: string }>("window.__fluentProbe.active()");
    if (active.text === text) return true;
  }
  return false;
}

function section(page: Page, label: string): Locator {
  return page.locator(`section[aria-label="${label}"]`);
}

async function openReview(page: Page, opener: string, title: string): Promise<Locator> {
  await page.getByRole("button", { name: opener, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await eventually(
    page,
    `document.querySelectorAll('[role="dialog"]').length === 1`,
    `"${opener}" did not open a Review`,
  );
  assert.equal(await dialog.count(), 1, `no dialog is named "${title}"`);
  return dialog;
}

// package

test("package: the external consumer installs the tarball, typechecks and builds", () => {
  reached("frozen");
  reached("typecheck");
  reached("build");
  assert.ok(isFile(join(state.consumer, "dist", "index.html")));
});

test("package: the installed artifact and its runtime closure hold no workspace: link into the repository", () => {
  reached("frozen");
  const installed = state.installed;
  assert.ok(installed, "node_modules/@fluent.xyz/connect-ui is missing");
  const text = readFileSync(join(installed, "package.json"), "utf8");
  assert.doesNotMatch(text, /workspace:|"(?:link|file):/);
  const closure = dependencyClosure(state.consumer, [PACKAGE_NAME]);
  const linked = [...closure.entries()]
    .filter(([, dir]) => dir !== undefined)
    .map(([name, dir]) => [name, realpathSync(dir ?? "")] as const)
    .filter(([, real]) => isInside(real, REPO_ROOT) || !isInside(real, state.consumer))
    .map(([name, real]) => `${name} -> ${real}`);
  assert.deepEqual(linked, []);
});

// install

test("install: a fresh tarball moves only the connect-ui entries of the committed lockfile", () => {
  reached("install");
  assert.deepEqual(state.lockDrift, []);
});

test("install: the lockfile resolves connect-ui to the vendored tarball with the pinned integrity", () => {
  reached("install");
  const packages = (state.lockfile?.packages ?? {}) as Record<
    string,
    { resolution?: { integrity?: string; tarball?: string } }
  >;
  const keys = Object.keys(packages).filter((key) => key.startsWith(`${PACKAGE_NAME}@`));
  assert.equal(keys.length, 1, `the lockfile resolves connect-ui as ${keys.join(", ")}`);
  const entry = packages[keys[0] ?? ""];
  assert.ok(keys[0]?.includes("file:"), `${keys[0]} is not the vendored tarball`);
  assert.equal(entry?.resolution?.integrity, state.pack?.manifest?.integrity);
  const importers = (state.lockfile?.importers ?? {}) as Record<
    string,
    { dependencies?: Record<string, { specifier?: string }> }
  >;
  const specifier = importers["."]?.dependencies?.[PACKAGE_NAME]?.specifier ?? "";
  assert.ok(specifier.startsWith("file:"), `the specifier ${specifier} is not the vendored file`);
});

test("install: a frozen offline reinstall from the lockfile succeeds", () => {
  reached("install");
  assert.equal(state.frozen?.status, 0, state.frozen?.output);
});

test("install: the installed package is the tarball's bytes, outside the repository", () => {
  reached("frozen");
  const installed = state.installed;
  assert.ok(installed, "node_modules/@fluent.xyz/connect-ui is missing");
  assert.ok(isInside(installed, state.consumer), `${installed} is outside the consumer`);
  assert.ok(!isInside(installed, REPO_ROOT), `${installed} links into the repository`);
  const extracted = state.pack?.extracted ?? "";
  const files = listFiles(extracted);
  assert.deepEqual(listFiles(installed), files);
  for (const file of files) {
    assert.ok(
      readFileSync(join(installed, file)).equals(readFileSync(join(extracted, file))),
      `${file} differs from the tarball's`,
    );
  }
  const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as {
    version?: string;
  };
  assert.equal(manifest.version, PACKAGE_VERSION);
});

// bundle

test("bundle: the dependency checker passes the installed package and its closure", () => {
  reached("frozen");
  assert.ok(state.graph, "the checker did not run on the installed package");
  assert.equal(state.graph.status, 0, state.graph.output);
});

test("bundle: every production module is the consumer's, the tarball's or its declared closure", () => {
  reached("build");
  assert.ok(state.modules.length > 0, "the build wrote no bundle-modules.json");
  const closure = dependencyClosure(state.consumer, [PACKAGE_NAME, "react", "react-dom"]);
  const allowed = new Set([...closure.keys(), "vite"]);
  const strays: string[] = [];
  for (const id of state.modules) {
    const owner = packageOfModule(id);
    if (owner === undefined) {
      if (!isInside(id, join(state.consumer, "src")) && !id.endsWith("index.html")) strays.push(id);
    } else if (!allowed.has(owner)) {
      strays.push(id);
    }
  }
  assert.deepEqual(strays, []);
  const own = state.modules.filter((id) => packageOfModule(id) === PACKAGE_NAME);
  assert.ok(own.length > 0, "no module of the bundle comes from the installed package");
  for (const id of own) assert.ok(isInside(id, state.consumer), `${id} is not the installed copy`);
});

test("bundle: no production module or closure package is forbidden or repository source", () => {
  reached("build");
  const closure = dependencyClosure(state.consumer, [PACKAGE_NAME]);
  assert.deepEqual([...closure.keys()].filter(isForbiddenPackage), []);
  const forbidden = state.modules.filter((id) => {
    const owner = packageOfModule(id);
    return (owner !== undefined && isForbiddenPackage(owner)) || isInside(id, REPO_ROOT);
  });
  assert.deepEqual(forbidden, []);
});

// api

test("api: the installed root entry exports exactly the seven components", async () => {
  const page = await fresh();
  assert.deepEqual(await page.evaluate<string[]>("window.__fluentProbe.exports()"), VALUE_EXPORTS);
  assert.deepEqual(state.pageErrors, []);
});

// field

test("field: the input is named by its label and reports each edit", async () => {
  const page = await fresh();
  const input = page.getByLabel(FIELD.label, { exact: true });
  assert.equal(await input.count(), 1, `no control is labelled "${FIELD.label}"`);
  assert.equal(await input.getAttribute("type"), "email");
  await input.pressSequentially("a@b.co");
  assert.equal(await input.inputValue(), "a@b.co");
  const changes = await entries(page, "field:change");
  assert.equal(changes.at(-1)?.detail, "a@b.co");
  assert.equal(changes.length, "a@b.co".length);
});

test("field: an error marks the input invalid and describes it with an alert", async () => {
  const page = await fresh();
  await page.getByRole("button", { name: "Toggle field error", exact: true }).click();
  const input = page.getByLabel(FIELD.label, { exact: true });
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  const describedBy = (await input.getAttribute("aria-describedby")) ?? "";
  assert.notEqual(describedBy.trim(), "", "the input has no aria-describedby");
  const descriptions = await Promise.all(
    describedBy
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => page.locator(`[id="${id}"]`).first().textContent()),
  );
  assert.ok(descriptions.join(" ").includes(FIELD.error), "the description is not the error");
  const alert = section(page, "Primitives").getByRole("alert");
  assert.ok((await alert.allTextContents()).join(" ").includes(FIELD.error));
});

test("field: a label names its control and the spinner is a Loading status", async () => {
  const page = await fresh();
  assert.equal(
    await page.getByLabel("Plain label", { exact: true }).getAttribute("id"),
    "plain-input",
  );
  const status = section(page, "Primitives").getByRole("status", { name: "Loading", exact: true });
  assert.ok((await status.count()) >= 1, "no Loading status is rendered");
  assert.ok(await status.first().isVisible());
});

// button

test("button: the ref reaches the native button element", async () => {
  const page = await fresh();
  assert.deepEqual(await entries(page, "button:ref"), [{ name: "button:ref", detail: true }]);
});

test("button: Enter and Space on the focused button each deliver one click", async () => {
  const page = await fresh();
  const button = page.getByRole("button", { name: "Continue", exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal((await entries(page, "button:click")).length, 2);
});

test("button: a disabled loading button is busy and ignores a click", async () => {
  const page = await fresh();
  const button = page.getByRole("button", { name: "Sending", exact: true });
  assert.equal(await button.isDisabled(), true);
  assert.equal(await button.getAttribute("aria-busy"), "true");
  await mouseClick(page, button);
  assert.deepEqual(await entries(page, "loading:click"), []);
});

// connect

test("connect: the view renders the methods in the order the controller gives", async () => {
  const page = await fresh();
  const texts = await section(page, "Connect").getByRole("button").allTextContents();
  const methods = texts.map((text) => text.trim()).filter((text) => METHODS.includes(text));
  assert.deepEqual(methods, METHODS);
});

test("connect: selecting a method reports its id once, by mouse and by keyboard", async () => {
  const page = await fresh();
  const view = section(page, "Connect");
  await view.getByRole("button", { name: "Continue with Google", exact: true }).click();
  await view.getByRole("button", { name: "Continue with X", exact: true }).focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await entries(page, "connect:select"), [
    { name: "connect:select", detail: "google" },
    { name: "connect:select", detail: "x" },
  ]);
});

test("connect: a disabled method is disabled and reports nothing", async () => {
  const page = await fresh();
  const passkey = section(page, "Connect").getByRole("button", {
    name: "Continue with passkey",
    exact: true,
  });
  assert.equal(await passkey.isDisabled(), true);
  await mouseClick(page, passkey);
  assert.deepEqual(await entries(page, "connect:select"), []);
});

test("connect: editing the email reports each value and Enter submits it once", async () => {
  const page = await fresh();
  const input = section(page, "Connect").getByLabel(CONNECT.emailLabel, { exact: true });
  assert.equal(await input.count(), 1, `no control is labelled "${CONNECT.emailLabel}"`);
  await input.pressSequentially("me@example.com");
  assert.equal(await input.inputValue(), "me@example.com");
  const edits = await entries(page, "connect:email");
  assert.equal(edits.at(-1)?.detail, "me@example.com");
  await input.press("Enter");
  assert.deepEqual(await entries(page, "connect:submit"), [
    { name: "connect:submit", detail: "me@example.com" },
  ]);
});

test("connect: the controller's status, error and children are rendered", async () => {
  const page = await fresh();
  const view = section(page, "Connect");
  assert.ok(await view.getByText(CONNECT.status, { exact: true }).isVisible());
  assert.equal(await view.getByRole("alert").count(), 0);
  await page.getByRole("button", { name: "Toggle error", exact: true }).click();
  assert.ok((await view.getByRole("alert").allTextContents()).join(" ").includes(CONNECT.error));
  await view.getByRole("button", { name: CONNECT.child, exact: true }).click();
  assert.equal((await entries(page, "connect:child")).length, 1);
});

test("connect: a pending view disables every method and submits nothing again", async () => {
  const page = await fresh();
  const view = section(page, "Connect");
  const input = view.getByLabel(CONNECT.emailLabel, { exact: true });
  await input.pressSequentially("me@example.com");
  await page.getByRole("button", { name: "Toggle pending", exact: true }).click();
  assert.ok(await view.getByText(CONNECT.pendingStatus, { exact: true }).isVisible());
  for (const method of METHODS) {
    const button = view.getByRole("button", { name: method, exact: true });
    assert.equal(await button.isDisabled(), true, `${method} stays enabled while pending`);
    await mouseClick(page, button);
  }
  if (!(await input.isDisabled())) {
    await input.focus();
    await page.keyboard.press("Enter");
  }
  assert.deepEqual(await entries(page, "connect:select"), []);
  assert.deepEqual(await entries(page, "connect:submit"), []);
});

test("connect: the view makes no network, credential or window call of its own", async () => {
  const page = await fresh();
  const start = state.requests.length;
  const view = section(page, "Connect");
  await view.getByRole("button", { name: "Continue with Google", exact: true }).click();
  const input = view.getByLabel(CONNECT.emailLabel, { exact: true });
  await input.pressSequentially("me@example.com");
  await input.press("Enter");
  assert.deepEqual(await page.evaluate<string[]>("window.__fluentProbe.sideEffects()"), []);
  const foreign = state.requests
    .slice(start)
    .filter((request) => request.method !== "GET" || !request.url.startsWith(`${state.origin}/`));
  assert.deepEqual(foreign, []);
});

// review

test("review: the dialog shows its title, eyebrow, account, body and footnote in the top layer", async () => {
  const page = await fresh();
  const dialog = await openReview(page, "Open review", REVIEW.title);
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  for (const text of [REVIEW.eyebrow, REVIEW.account, REVIEW.body, REVIEW.footnote]) {
    assert.ok(await dialog.getByText(text, { exact: true }).isVisible(), `"${text}" is not shown`);
  }
  const current = await layers(page);
  assert.equal(current.dialogInTopLayer, true);
  assert.deepEqual(current.topLayerOpen, [true]);
});

test("review: the default confirm label is Confirm and sign", async () => {
  const page = await fresh();
  const dialog = await openReview(page, "Open default review", REVIEW.defaultTitle);
  const confirm = dialog.getByRole("button", { name: REVIEW.defaultConfirmLabel, exact: true });
  assert.equal(await confirm.count(), 1);
});

test("review: a person's click on confirm delivers a trusted React click event", async () => {
  const page = await fresh();
  const dialog = await openReview(page, "Open review", REVIEW.title);
  await dialog.getByRole("button", { name: REVIEW.confirmLabel, exact: true }).click();
  assert.deepEqual(await entries(page, "review:confirm"), [
    { name: "review:confirm", detail: { trusted: true, type: "click", tag: "BUTTON" } },
  ]);
});

test("review: Enter on the focused confirm button delivers a trusted click event", async () => {
  const page = await fresh();
  const dialog = await openReview(page, "Open review", REVIEW.title);
  await dialog.getByRole("button", { name: REVIEW.confirmLabel, exact: true }).focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await entries(page, "review:confirm"), [
    { name: "review:confirm", detail: { trusted: true, type: "click", tag: "BUTTON" } },
  ]);
});

test("review: a programmatic click reaches the caller marked untrusted, for it to refuse", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  const clicked = await page.evaluate<boolean>(
    `window.__fluentProbe.programmaticReviewClick(${JSON.stringify(REVIEW.confirmLabel)})`,
  );
  assert.equal(clicked, true, "the confirm button was not found");
  assert.deepEqual(await entries(page, "review:confirm"), [
    { name: "review:confirm", detail: { trusted: false, type: "click", tag: "BUTTON" } },
  ]);
});

test("review: a disabled confirm delivers nothing to a click, a programmatic click or a key", async () => {
  const page = await fresh();
  const dialog = await openReview(page, "Open review with confirm disabled", REVIEW.title);
  const confirm = dialog.getByRole("button", { name: REVIEW.confirmLabel, exact: true });
  assert.equal(await confirm.isDisabled(), true);
  await mouseClick(page, confirm);
  await page.evaluate<boolean>(
    `window.__fluentProbe.programmaticReviewClick(${JSON.stringify(REVIEW.confirmLabel)})`,
  );
  assert.equal(await tabTo(page, REVIEW.confirmLabel, 8), false, "a disabled confirm takes focus");
  assert.deepEqual(await entries(page, "review:confirm"), []);
  assert.equal(await tabTo(page, "Cancel"), true, "Cancel is not reachable by Tab");
  await page.keyboard.press("Enter");
  assert.equal((await entries(page, "review:cancel")).length, 1);
});

test("review: Tab stays inside the open Review and reaches Close, Cancel and confirm", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  const reached: string[] = [];
  for (let step = 0; step < 8; step += 1) {
    await page.keyboard.press("Tab");
    const active = await page.evaluate<{ tag: string; text: string; inDialog: boolean }>(
      "window.__fluentProbe.active()",
    );
    if (active.tag === "BODY" || active.tag === "") continue;
    assert.equal(active.inDialog, true, `Tab left the Review for "${active.text}"`);
    reached.push(active.text);
  }
  for (const name of ["Close", "Cancel", REVIEW.confirmLabel]) {
    assert.ok(
      reached.includes(name),
      `Tab never reached "${name}" (reached ${reached.join(", ")})`,
    );
  }
});

test("review: Enter on Cancel closes the Review, releases the top layer and frees the page", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  assert.equal(await tabTo(page, "Cancel"), true, "Cancel is not reachable by Tab");
  await page.keyboard.press("Enter");
  assert.equal((await entries(page, "review:cancel")).length, 1);
  await eventually(
    page,
    `document.querySelectorAll('[role="dialog"]').length === 0`,
    "the Review stayed on screen after Cancel",
  );
  assert.deepEqual((await layers(page)).topLayerOpen, [false]);
  assert.equal(await tabTo(page, "Outside action"), true, "the page stayed inert after Cancel");
  await page.keyboard.press("Enter");
  assert.equal((await entries(page, "outside:click")).length, 1);
});

test("review: a click on the backdrop cancels", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  await page.mouse.click(4, 4);
  assert.equal((await entries(page, "review:cancel")).length, 1);
  assert.deepEqual(await entries(page, "review:confirm"), []);
});

// provider

test("provider: one scoped portal root and one closed top layer exist while it is mounted", async () => {
  const page = await fresh();
  const current = await layers(page);
  assert.equal(current.portalRoots, 1);
  assert.match(current.portalRootClasses[0] ?? "", /\bfluent-root\b/);
  assert.equal(current.topLayers, 1);
  assert.deepEqual(current.topLayerOpen, [false]);
  assert.match(current.topLayerClasses[0] ?? "", /\bfluent-root\b/);
});

test("provider: unmounting removes its layers and remounting restores one of each", async () => {
  const page = await fresh();
  await page.evaluate<void>("window.__fluentProbe.setProvider(false)");
  await eventually(
    page,
    "document.querySelectorAll('[data-fluent-portal-root], dialog[data-fluent-top-layer]').length === 0",
    "the provider's layers outlived it",
  );
  await page.evaluate<void>("window.__fluentProbe.setProvider(true)");
  await eventually(
    page,
    "document.querySelectorAll('[data-fluent-portal-root]').length === 1",
    "remounting did not restore the portal root",
  );
  const current = await layers(page);
  assert.equal(current.portalRoots, 1);
  assert.equal(current.topLayers, 1);
});

test("provider: unmounting with a Review open releases the page", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  await page.evaluate<void>("window.__fluentProbe.setProvider(false)");
  await eventually(
    page,
    "document.querySelectorAll('[role=\"dialog\"], dialog[data-fluent-top-layer]').length === 0",
    "the Review or its top layer outlived the provider",
  );
  await page.getByRole("button", { name: "Outside action", exact: true }).click();
  assert.equal((await entries(page, "outside:click")).length, 1);
});

// styles

test("styles: every request of the page is a GET to the build's own origin", async () => {
  await fresh();
  const foreign = state.requests.filter(
    (request) =>
      request.method !== "GET" ||
      !(request.url.startsWith(`${state.origin}/`) || request.url.startsWith("data:")),
  );
  assert.deepEqual(foreign, []);
});

test("styles: the stylesheet and the Fluent Inter files load from the build's own files", async () => {
  const page = await fresh();
  const fonts = await page.evaluate<{ check: boolean; loaded: string[] }>(
    "window.__fluentProbe.fonts()",
  );
  assert.equal(fonts.check, true, "Fluent Inter is not available to the page");
  assert.ok(fonts.loaded.includes("loaded"), `no Fluent Inter face loaded: ${fonts.loaded}`);
  const local = (pattern: RegExp) =>
    state.responses.filter(
      (response) =>
        response.url.startsWith(`${state.origin}/`) &&
        pattern.test(response.url) &&
        response.status === 200,
    );
  assert.ok(local(/\.css$/).length > 0, "no stylesheet loaded from the build");
  assert.ok(local(/\.woff2$/).length > 0, "no woff2 font loaded from the build");
});

test("styles: components in the provider are styled and set in Fluent Inter, markup outside is not", async () => {
  const page = await fresh();
  const styles = await page.evaluate<{
    continueFontFamily: string;
    continueHeight: number;
    continueRadius: string;
    continueBackground: string;
    unscopedHeight: number;
  }>("window.__fluentProbe.styles()");
  assert.match(styles.continueFontFamily, /^"?Fluent Inter"?/);
  assert.equal(styles.continueHeight, 40);
  assert.notEqual(styles.continueRadius, "0px");
  assert.notEqual(styles.continueBackground, "rgba(0, 0, 0, 0)");
  assert.notEqual(styles.unscopedHeight, 40, "a utility class styled markup outside the scope");
});

test("styles: the Review overlay is fixed and keeps its dark surface", async () => {
  const page = await fresh();
  await openReview(page, "Open review", REVIEW.title);
  const styles = await page.evaluate<{ dialogBackground: string; overlayPosition: string }>(
    "window.__fluentProbe.styles()",
  );
  assert.equal(styles.overlayPosition, "fixed");
  assert.equal(styles.dialogBackground, "rgb(3, 2, 19)");
});

test("styles: the connect view's brand image loads from a shipped asset", async () => {
  const page = await fresh();
  const images = await page.evaluate<
    Array<{ src: string; complete: boolean; naturalWidth: number }>
  >(`window.__fluentProbe.images(${JSON.stringify("Connect")})`);
  assert.ok(images.length > 0, "the connect view shows no brand image");
  for (const image of images) {
    assert.ok(image.complete && image.naturalWidth > 0, `${image.src} did not load`);
    assert.ok(
      image.src.startsWith(`${state.origin}/`) || image.src.startsWith("data:"),
      `${image.src} is not a shipped asset`,
    );
  }
});
