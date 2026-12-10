/**
 * The package stylesheet's dark tokens in a host App that has its own `.dark` theme, measured in
 * real Chromium on the production build of an external App.
 *
 * Before the cases run, the harness packs the package with `scripts/pack.ts`, copies the consumer
 * fixture (`test/consumer`) into the OS temp directory, outside any workspace, and vendors the
 * tarball. `test/consumerLock.ts` verifies the tarball against its pin and sets its integrity in
 * the copy's lockfile; the harness installs frozen from an empty pnpm store of its own, removes
 * `node_modules`, reinstalls frozen and offline from that store, and requires both installs to
 * leave the lockfile as prepared. It then replaces the copy's page with a host page: `html`, `body` and a sibling
 * element carry the class `dark`, and the host's own `<style>` declares the shadcn token names on
 * `.dark`, the same specificity as a bare `.dark` rule. The package stylesheet is loaded only when
 * a case asks for it, through a dynamic import, so the host's tokens can be read before and after
 * it, and the package's `FluentUiProvider` with an open Review is mounted and unmounted on demand.
 * The copy is typechecked with `tsc`, built with Vite and served from a local static server.
 * Colours are compared after a canvas has resolved them to RGBA, so the minifier's colour syntax
 * does not matter. Fakes: none.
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
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize, relative, sep } from "node:path";
import { after, before, test } from "node:test";

import { isFile, isInside, PACKAGE_NAME, packInto, type RunResult, run } from "../harness.ts";
import { frozenInstall, prepareConsumerLock } from "../consumerLock.ts";
import { CONSUMER_FIXTURE, VENDORED_TARBALL } from "./manifest.ts";

/** The part of Playwright's `Page` the cases use. */
interface Page {
  goto(url: string): Promise<unknown>;
  waitForFunction(
    expression: string,
    arg?: unknown,
    options?: { timeout?: number },
  ): Promise<unknown>;
  evaluate<R>(expression: string): Promise<R>;
  on(event: "pageerror", handler: (error: Error) => void): void;
}

interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

type Stage = "pack" | "install" | "frozen" | "typecheck" | "build" | "browser";

/** What a case reads from one element: four tokens and three colours, each resolved to RGBA. */
type Paint = {
  background: string;
  foreground: string;
  primary: string;
  border: string;
  backgroundColor: string;
  color: string;
  borderTopColor: string;
};

type HostPaint = { html: Paint; body: Paint; sibling: Paint };

/** The host theme: shadcn token names on `.dark`, with values the package never uses. */
const HOST_TOKENS = {
  background: "rgb(10, 20, 30)",
  foreground: "rgb(200, 210, 220)",
  primary: "rgb(40, 50, 60)",
  border: "rgb(70, 80, 90)",
};

const HOST_PAGE = `<!doctype html>
<html lang="en" class="dark">
  <head>
    <meta charset="UTF-8" />
    <title>connect-ui dark host</title>
    <style>
      .dark {
        --background: ${HOST_TOKENS.background};
        --foreground: ${HOST_TOKENS.foreground};
        --primary: ${HOST_TOKENS.primary};
        --border: ${HOST_TOKENS.border};
      }
      html, body, #host-sibling {
        background-color: var(--background);
        color: var(--foreground);
        border-top: 1px solid var(--border);
      }
    </style>
  </head>
  <body class="dark">
    <div id="host-sibling" class="dark">Host panel</div>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

/** Loads the package stylesheet; imported dynamically, so it lands after the host's styles. */
const STYLES_MODULE = `import "${PACKAGE_NAME}/styles.css";
`;

const HOST_MAIN = `import { FluentButton, FluentReviewDialog, FluentUiProvider } from "${PACKAGE_NAME}";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

declare global {
  interface Window {
    __darkHost: {
      loadStyles(): Promise<void>;
      mount(): void;
      unmount(): void;
    };
    __darkHostReady: boolean;
  }
}

function Scene() {
  return (
    <FluentUiProvider>
      <div
        data-testid="inside-probe"
        style={{
          backgroundColor: "var(--background)",
          color: "var(--foreground)",
          borderTop: "1px solid var(--border)",
        }}
      >
        Inside the provider
      </div>
      <FluentButton type="button" data-testid="inside-button">
        Inside action
      </FluentButton>
      <FluentReviewDialog
        eyebrow="Session key"
        title="Allow this app"
        footnote="You can revoke it in settings."
        confirmLabel="Allow"
        onCancel={() => undefined}
        onConfirm={() => undefined}
      >
        <p>Review body</p>
      </FluentReviewDialog>
    </FluentUiProvider>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("the host page has no #root");
const root = createRoot(container);

window.__darkHost = {
  async loadStyles() {
    await import("./styles");
  },
  mount() {
    flushSync(() => root.render(<Scene />));
  },
  unmount() {
    flushSync(() => root.render(null));
  },
};
window.__darkHostReady = true;
`;

/** Runs in the page: reads tokens and colours of elements, resolving each to RGBA on a canvas. */
const PAINT = `(() => {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (value) => {
    const text = String(value).trim();
    if (!text) return "";
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "rgba(1, 2, 3, 0.5)";
    context.fillStyle = text;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data).join(",");
  };
  const paint = (element) => {
    if (!element) return null;
    const style = getComputedStyle(element);
    return {
      background: rgba(style.getPropertyValue("--background")),
      foreground: rgba(style.getPropertyValue("--foreground")),
      primary: rgba(style.getPropertyValue("--primary")),
      border: rgba(style.getPropertyValue("--border")),
      backgroundColor: rgba(style.backgroundColor),
      color: rgba(style.color),
      borderTopColor: rgba(style.borderTopColor),
    };
  };
  const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(
    (button) => button.textContent.trim() === "Allow",
  );
  const dialog = document.querySelector('[role="dialog"]');
  return {
    host: {
      html: paint(document.documentElement),
      body: paint(document.body),
      sibling: paint(document.getElementById("host-sibling")),
    },
    probe: paint(document.querySelector('[data-testid="inside-probe"]')),
    insideButton: paint(document.querySelector('[data-testid="inside-button"]')),
    portalRoots: [...document.querySelectorAll("[data-fluent-portal-root]")].map(paint),
    topLayers: [...document.querySelectorAll("dialog[data-fluent-top-layer]")].map(paint),
    topLayerOpen: [...document.querySelectorAll("dialog[data-fluent-top-layer]")].map((d) => d.open),
    dialog: paint(dialog),
    dialogInTopLayer: Boolean(dialog && dialog.closest("dialog[data-fluent-top-layer]")),
    confirm: paint(confirm),
    stylesheets: [...document.styleSheets].length,
    rgba: {
      black: rgba("rgb(0, 0, 0)"),
      white: rgba("rgb(255, 255, 255)"),
      reviewSurface: rgba("rgb(3, 2, 19)"),
      host: {
        background: rgba(${JSON.stringify(HOST_TOKENS.background)}),
        foreground: rgba(${JSON.stringify(HOST_TOKENS.foreground)}),
        primary: rgba(${JSON.stringify(HOST_TOKENS.primary)}),
        border: rgba(${JSON.stringify(HOST_TOKENS.border)}),
      },
    },
  };
})()`;

type Measure = {
  host: HostPaint;
  probe: Paint | null;
  insideButton: Paint | null;
  portalRoots: Paint[];
  topLayers: Paint[];
  topLayerOpen: boolean[];
  dialog: Paint | null;
  dialogInTopLayer: boolean;
  confirm: Paint | null;
  stylesheets: number;
  rgba: {
    black: string;
    white: string;
    reviewSurface: string;
    host: { background: string; foreground: string; primary: string; border: string };
  };
};

const state: {
  error?: string;
  reached: Set<Stage>;
  work: string;
  consumer: string;
  origin: string;
  close?: () => Promise<void>;
  browser?: Browser;
  page?: Page;
  pageErrors: string[];
} = { reached: new Set(), work: "", consumer: "", origin: "", pageErrors: [] };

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

function fail(stage: string, result: RunResult): string {
  return `${stage} exited ${result.status}:\n${result.output}`;
}

async function prepare(): Promise<void> {
  // Canonical, so paths compare with realpaths (macOS: /var -> /private/var).
  state.work = realpathSync(mkdtempSync(join(tmpdir(), "connect-ui-dark-host-")));
  state.consumer = join(state.work, "consumer");

  const pack = packInto(state.work);
  if (pack.error || !pack.manifest) {
    state.error = pack.error ?? "the pin manifest was not read";
    return;
  }
  state.reached.add("pack");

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
  if (readFileSync(lockPath, "utf8") !== prepared) {
    state.error = "the frozen install changed the prepared lockfile";
    return;
  }
  state.reached.add("install");

  rmSync(join(state.consumer, "node_modules"), { recursive: true, force: true });
  const frozen = frozenInstall(state.consumer, store, { offline: true });
  if (frozen.status !== 0) {
    state.error = fail("pnpm install --frozen-lockfile --offline", frozen);
    return;
  }
  if (readFileSync(lockPath, "utf8") !== prepared) {
    state.error = "the offline reinstall changed the prepared lockfile";
    return;
  }
  if (!existsSync(join(state.consumer, "node_modules", PACKAGE_NAME))) {
    state.error = `the frozen reinstall did not install ${PACKAGE_NAME}`;
    return;
  }
  state.reached.add("frozen");

  writeFileSync(join(state.consumer, "index.html"), HOST_PAGE);
  writeFileSync(join(state.consumer, "src", "main.tsx"), HOST_MAIN);
  writeFileSync(join(state.consumer, "src", "styles.ts"), STYLES_MODULE);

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

  const server = await serve(join(state.consumer, "dist"));
  state.origin = server.origin;
  state.close = server.close;
  const require = createRequire(join(state.consumer, "package.json"));
  const { chromium } = require("playwright") as {
    chromium: { launch(options: { headless: boolean }): Promise<Browser> };
  };
  state.browser = await chromium.launch({ headless: true });
  const page = await state.browser.newPage();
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

function reached(stage: Stage): void {
  assert.ok(state.reached.has(stage), state.error ?? `the harness stopped before ${stage}`);
}

/** A freshly loaded host page, without the package stylesheet and with nothing mounted. */
async function fresh(): Promise<Page> {
  reached("browser");
  const page = state.page;
  assert.ok(page);
  state.pageErrors = [];
  await page.goto(`${state.origin}/`);
  try {
    await page.waitForFunction("window.__darkHostReady === true", undefined, { timeout: 15_000 });
  } catch {
    assert.fail(`the host page did not load; page errors: ${state.pageErrors.join("\n")}`);
  }
  return page;
}

async function measure(page: Page): Promise<Measure> {
  return page.evaluate<Measure>(PAINT);
}

async function loadStyles(page: Page): Promise<void> {
  const sheets = (await measure(page)).stylesheets;
  await page.evaluate("window.__darkHost.loadStyles()");
  assert.ok(
    (await measure(page)).stylesheets > sheets,
    "loading the package stylesheet added no stylesheet to the page",
  );
}

async function mount(page: Page): Promise<void> {
  await page.evaluate("window.__darkHost.mount()");
  try {
    await page.waitForFunction(
      `document.querySelector('dialog[data-fluent-top-layer] [role="dialog"]') !== null`,
      undefined,
      { timeout: 5_000 },
    );
  } catch {
    assert.fail(
      `the Review did not open in the top layer; page errors: ${state.pageErrors.join("\n")}`,
    );
  }
}

/** Asserts every element of the host still shows the host theme's tokens and colours. */
function assertHostTheme(measured: Measure, when: string): void {
  const host = measured.rgba.host;
  const expected: Paint = {
    background: host.background,
    foreground: host.foreground,
    primary: host.primary,
    border: host.border,
    backgroundColor: host.background,
    color: host.foreground,
    borderTopColor: host.border,
  };
  for (const name of ["html", "body", "sibling"] as const) {
    assert.deepEqual(measured.host[name], expected, `the host's ${name} changed ${when}`);
  }
}

/** Asserts `paint` carries the package's dark tokens: black background, white primary. */
function assertPackageDark(paint: Paint | null, measured: Measure, what: string): void {
  assert.ok(paint, `${what} is not in the page`);
  assert.equal(
    paint.background,
    measured.rgba.black,
    `${what} does not have the dark --background`,
  );
  assert.equal(paint.primary, measured.rgba.white, `${what} does not have the dark --primary`);
  assert.notEqual(
    paint.foreground,
    measured.rgba.host.foreground,
    `${what} has the host's --foreground`,
  );
  assert.notEqual(paint.border, measured.rgba.host.border, `${what} has the host's --border`);
}

// consumer

test("consumer: the packed tarball installs outside the workspace, reinstalls frozen and builds", () => {
  reached("frozen");
  reached("typecheck");
  reached("build");
  assert.ok(isFile(join(state.consumer, "dist", "index.html")));
  assert.ok(!isInside(state.consumer, CONSUMER_FIXTURE), "the consumer was not copied out");
});

// host

test("host: the page shows the host's dark theme before the package stylesheet loads", async () => {
  const page = await fresh();
  assertHostTheme(await measure(page), "before the package stylesheet loaded");
});

test("host: loading the package stylesheet leaves html, body and a sibling .dark element unchanged", async () => {
  const page = await fresh();
  const before = await measure(page);
  assertHostTheme(before, "before the package stylesheet loaded");
  await loadStyles(page);
  const after = await measure(page);
  assert.deepEqual(after.host, before.host, "the package stylesheet repainted the host");
  assertHostTheme(after, "after the package stylesheet loaded");
});

// provider

test("provider: its children, portal root and top layer carry the package's dark tokens", async () => {
  const page = await fresh();
  await loadStyles(page);
  await mount(page);
  const measured = await measure(page);
  assertHostTheme(measured, "while the provider is mounted");
  assertPackageDark(measured.probe, measured, "an element inside the provider");
  assert.equal(measured.probe?.backgroundColor, measured.rgba.black);
  assert.equal(measured.insideButton?.backgroundColor, measured.rgba.white);
  assert.equal(measured.portalRoots.length, 1, "the provider has no single portal root");
  assertPackageDark(measured.portalRoots[0] ?? null, measured, "the portal root");
  assert.equal(measured.topLayers.length, 1, "the provider has no single top layer");
  assertPackageDark(measured.topLayers[0] ?? null, measured, "the top layer");
});

// Review

test("Review: an open Review keeps its dark surface and dark confirm button in the top layer", async () => {
  const page = await fresh();
  await loadStyles(page);
  await mount(page);
  const measured = await measure(page);
  assert.ok(measured.dialogInTopLayer, "the Review is not inside the top layer");
  assert.deepEqual(measured.topLayerOpen, [true]);
  assert.equal(measured.dialog?.backgroundColor, measured.rgba.reviewSurface);
  assertPackageDark(measured.dialog, measured, "the Review");
  assert.equal(
    measured.confirm?.backgroundColor,
    measured.rgba.white,
    "the confirm button is not dark-theme primary",
  );
  assertHostTheme(measured, "while the Review is open");
});

// lifecycle

test("lifecycle: unmounting the provider removes its layers and leaves the host theme as it was", async () => {
  const page = await fresh();
  const before = await measure(page);
  await loadStyles(page);
  await mount(page);
  await page.evaluate("window.__darkHost.unmount()");
  const measured = await measure(page);
  assert.equal(measured.portalRoots.length, 0, "the portal root outlived the provider");
  assert.equal(measured.topLayers.length, 0, "the top layer outlived the provider");
  assert.equal(measured.dialog, null, "the Review outlived the provider");
  assert.deepEqual(measured.host, before.host, "the host's theme differs after the provider left");
  await mount(page);
  const remounted = await measure(page);
  assertPackageDark(remounted.topLayers[0] ?? null, remounted, "the top layer after a remount");
  assertHostTheme(remounted, "after a remount");
});
