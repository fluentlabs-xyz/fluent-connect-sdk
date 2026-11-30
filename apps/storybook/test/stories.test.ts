/**
 * @vitest-environment jsdom
 *
 * Every story file under `apps/storybook`, found by a glob at run time, renders in jsdom through
 * Storybook's portable stories with the project annotations of `.storybook/preview.tsx`: it
 * mounts, logs no `console.error`, requests only what it stubs, sets the viewport its name
 * promises, and each component's `AllStates` story shows one panel per state holding an `iframe` of
 * that state's `· Desktop` story and one of its `· Mobile` story, with the Controls and Actions
 * panels turned off; each component's `Playground` story sets props through its `args`; and axe-core
 * finds no WCAG 2.1 A or AA violation in what it drew, but for the rules its
 * `parameters.a11y.config.rules` disables, each beside a comment giving the reason. jsdom loads no
 * iframe document, so the frames are read by their `src`, label and width, not their content.
 *
 * Each component's page, the Docs page its sidebar entry opens, renders as Storybook's
 * preview renders a CSF docs entry: a `Preview` and a `DocsContext` of `storybook/preview-api`
 * over the story file, and the `parameters.docs` renderer of `@storybook/addon-docs`, with the
 * project annotations Storybook composes for this app. The page shows, from top to bottom, the
 * regions `Gallery` (the gallery's live frames of the state stories), `Playground` (the story and
 * its Controls) and `Props` (the props table).
 *
 * Every story of the components that load their own data mounts and completes its render, keeps
 * the preview's `a11y.test` of `"error"`, and reaches no Privy host; no story leaves a request to
 * an RPC URL of a Fluent chain or of a bridge route's source chain unanswered, and a probe that
 * sends one with no stub is reported.
 *
 * Fakes: the network, a `fetch` and an `XMLHttpRequest` that answer only from the story's
 * `parameters.stubs` (`{ url, status?, body? }`, `url` matched as a prefix of the requested URL,
 * and `body` sent as JSON or, when it is a function, called with the request, `{ url, body }`
 * with the request's body parsed as JSON, and its return value sent as JSON).
 */
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getFluentBridgeRoute } from "@fluent.xyz/connect/internal/bridge/route";
import { getFluentChainForNetwork } from "@fluent.xyz/connect/internal/core/network";
import type { ComponentType } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREVIEW = path.join(APP_DIR, ".storybook", "preview.tsx");
// Under `tmp/`, which git and Biome ignore, so the probe never reaches a commit.
const PROBE_DIR = path.join(APP_DIR, "tmp", "render-test");
const PROBE_TITLE = "Render test/Probe";
const PROBE_URL = "https://probe.invalid/answer";
// The probe whose stub computes its answer from the request, once through `withNetworkStubs` and
// once through the fake network alone.
const COMPUTED_PROBE_TITLE = "Render test/Computed stub probe";
const COMPUTED_PROBE_URL = "https://probe.invalid/rpc";
// The probe that sends a JSON-RPC request to the testnet RPC URL and declares no stub for it.
const UNSTUBBED_RPC_PROBE_TITLE = "Render test/Unstubbed RPC probe";
// The probe stories that show the axe-core audit is live: each draws an image with no alt text.
const AXE_PROBE_TITLE = "Render test/Axe probe";
const UNEXPLAINED_PROBE_TITLE = "Render test/Unexplained axe probe";

/**
 * The widget product components that load their own data, over RPC, from services or through
 * Privy, which their stories serve from stubs.
 */
const DATA_LOADING_COMPONENTS = [
  "Wallet menu/WalletMenuActionCard",
  "Wallet menu/WalletMenuActivity",
  "Wallet menu/WalletMenuTokenList",
  "Tokens/AddTokenForm",
  "Bridging/BridgeForm",
  "Bridging/BridgeScreen",
  "Connect/InlineConnectModal",
];

/**
 * The story titles the convention checks hold to: the primitives of
 * `packages/connect/src/components/ui/`, the widget product components that render from props,
 * then those that load their own data.
 */
const COMPONENTS = [
  "Primitives/Button",
  "Primitives/Dialog",
  "Primitives/Drawer",
  "Primitives/Field",
  "Primitives/Label",
  "Primitives/Select",
  "Primitives/Separator",
  "Primitives/Spinner",
  "Primitives/Switch",
  "Primitives/Tabs",
  "Primitives/Toast",
  "Primitives/Tooltip",
  "Connect/AccountAvatar",
  "Connect/FluentWidgetConnectButton",
  "Connect/FluentBranch",
  "Wallet menu/FluentAccountDrawer",
  "Tokens/AmountCard",
  "Tokens/SendTokenForm",
  "Review/ReviewDialog",
  "Review/TransactionReviewScreen",
  "Review/SignatureReviewModal",
  "Activity/FluentActivityDetail",
  "Activity/SentTransferDetail",
  "Activity/DepositSwapActivityDetail",
  "Activity/ActivityTokenTile",
  "Bridging/HistoryRow",
  "Bridging/BridgeTokenPicker",
  "Bridging/BridgeWalletPicker",
  "Bridging/BridgeActivityDetail",
  "Bridging/DepositSteps",
  "Bridging/SwapperOnRampDialog",
  ...DATA_LOADING_COMPONENTS,
];

/** The RPC URLs of the Fluent chains and of each bridge route's source chain, on both Networks. */
const RPC_URLS = (["testnet", "mainnet"] as const).flatMap((network) => [
  ...getFluentChainForNetwork(network).rpcUrls.default.http,
  ...(getFluentBridgeRoute(network)?.source.rpcUrls.default.http ?? []),
]);

/** Whether `url` is one of `RPC_URLS` or a URL under one of them. */
const onRpcUrl = (url: string) =>
  RPC_URLS.some((rpc) => url.startsWith(rpc) || rpc.startsWith(url));

/** Whether `url`'s host ends in `privy.io`. */
function onPrivyHost(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith("privy.io");
  } catch {
    return false;
  }
}

// Long enough for the timers and animations a render schedules to fire, so an error they raise
// counts against the story.
const SETTLE_MS = 1000;

// The axe-core tags of the WCAG 2.0 and 2.1 success criteria at levels A and AA.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
// jsdom computes no layout and no painted colour, so axe-core cannot judge contrast here.
const JSDOM_BLIND_RULES = ["color-contrast"];

const VIEWPORT_WIDTHS = { Desktop: "1280px", Mobile: "390px" } as const;
const FRAME_LABELS = { Desktop: "Desktop 1280", Mobile: "Mobile 390" } as const;

/** A request as a stub's `body` function reads it: its URL and its body, parsed as JSON. */
type StubRequest = { url: string; body: unknown };

type Stub = { url: string; status?: number; body?: unknown };

type ComposedStory = ComponentType & {
  id: string;
  storyName: string;
  args: Record<string, unknown>;
  parameters: Record<string, unknown>;
};

type AxeResults = { violations: Array<{ id: string; nodes: Array<{ target: unknown[] }> }> };

/** The part of axe-core's API the test calls. */
type Axe = { run: (context: Element, options: Record<string, unknown>) => Promise<AxeResults> };

type PortableStories = {
  setProjectAnnotations: (annotations: unknown) => unknown;
  composeStories: (module: unknown) => Record<string, ComposedStory>;
  composeStory: (story: unknown, meta: unknown) => ComposedStory;
};

/** An `iframe` of an `AllStates` panel, as jsdom holds it. */
type Frame = {
  src: string | null;
  /** Its accessible name: `aria-label`, else `title`. */
  label: string | null;
  /** Its inline width, from its style or its `width` attribute. */
  width: string | null;
};

type Rendered = {
  title: string;
  /** The story id Storybook gives the story, as `iframe.html?id=` takes it. */
  id: string;
  /** The story's export name: `AllStates` marks the story that shows every state. */
  exportName: string;
  name: string;
  file: string;
  /** The story's composed args: the props its Controls panel edits. */
  args: Record<string, unknown>;
  /** The story's composed parameters: preview, meta and story merged. */
  parameters: Record<string, unknown>;
  thrown: unknown;
  /** Whether the render and the macrotask after it finished without throwing. */
  completed: boolean;
  /** Errors thrown outside React's render, reported as `error` or `unhandledrejection` events. */
  uncaught: unknown[];
  /**
   * Elements the story drew beyond those the project's decorators draw around an empty story, in
   * its own container and in the widget's portal layers.
   */
  drawn: number;
  errors: unknown[][];
  unanswered: string[];
  viewportWidth: string | undefined;
  text: string;
  panels: Array<{ state: string | null; heading: string | null; frames: Frame[] }>;
  /** The text of every heading the story drew, inside a state panel or not. */
  headings: string[];
  /** The `iframe`s the story drew outside any state panel. */
  strayFrames: number;
  /** Whether axe-core ran over what the story drew. */
  audited: boolean;
  /** axe-core's violations, `<rule> (<targets>)`, or the error its run threw. */
  violations: string[];
  /** The rules the story disables with no comment beside the rule's id in its file. */
  unexplained: string[];
};

const rendered: Rendered[] = [];

/** Whether `axe-core` resolved from this app when the suite ran. */
let axeLoaded = false;

/** Each story file's named exports, by its meta title: every one of them is a story in CSF. */
const exported = new Map<string, string[]>();

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function viewportValue(annotations: unknown): unknown {
  return record(record(record(annotations).globals).viewport).value;
}

function isRotated(annotations: unknown): boolean {
  return record(record(record(annotations).globals).viewport).isRotated === true;
}

/** Resolves a story's viewport as Storybook does: story globals, then meta, then preview. */
function viewportWidth(
  story: unknown,
  meta: unknown,
  preview: unknown,
  parameters: Record<string, unknown>,
): string | undefined {
  const key =
    viewportValue(story) ??
    viewportValue(meta) ??
    record(record(record(preview).initialGlobals).viewport).value;
  if (typeof key !== "string" || isRotated(story) || isRotated(meta)) return undefined;
  const option = record(record(record(parameters.viewport).options)[key]);
  const width = record(option.styles).width;
  return typeof width === "string" ? width : undefined;
}

/** The axe-core rules a story disables in `parameters.a11y.config.rules`, by id. */
function disabledRules(parameters: Record<string, unknown>): string[] {
  const rules = record(record(parameters.a11y).config).rules;
  return Array.isArray(rules)
    ? rules.flatMap((rule) => {
        const { id, enabled } = record(rule);
        return typeof id === "string" && enabled === false ? [id] : [];
      })
    : [];
}

/** The rules whose quoted id has no `//` comment on its line or the line above it in `source`. */
function rulesWithoutReason(source: string, rules: string[]): string[] {
  const lines = source.split("\n");
  return rules.filter(
    (rule) =>
      !lines.some(
        (line, index) =>
          (line.includes(`"${rule}"`) || line.includes(`'${rule}'`)) &&
          (line.includes("//") || (lines[index - 1] ?? "").trim().startsWith("//")),
      ),
  );
}

function stubsOf(parameters: Record<string, unknown>): Stub[] {
  const stubs = parameters.stubs;
  return Array.isArray(stubs) ? (stubs as Stub[]) : [];
}

/** A request body as a stub reads it: parsed as JSON, else the text itself; none when empty. */
function parsedBody(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The JSON text a stub answers `request` with: its `body`, or what its `body` function returns. */
function answerText(stub: Stub, request: StubRequest): string {
  const body =
    typeof stub.body === "function"
      ? (stub.body as (request: StubRequest) => unknown)(request)
      : stub.body;
  return JSON.stringify(body ?? null);
}

/** Installs the network fake for one story; returns the URLs no stub answered. */
function fakeNetwork(stubs: Stub[]): string[] {
  const unanswered: string[] = [];
  const answer = (requested: string): Stub | undefined => {
    const url = new URL(requested, window.location.href).href;
    const stub = stubs.find((candidate) => url.startsWith(candidate.url));
    if (!stub) unanswered.push(url);
    return stub;
  };

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const stub = answer(url);
    if (!stub) throw new TypeError(`No stub answers ${url}`);
    const text =
      typeof init?.body === "string"
        ? init.body
        : typeof input === "object" && "clone" in input
          ? await input.clone().text()
          : undefined;
    return new Response(answerText(stub, { url, body: parsedBody(text) }), {
      status: stub.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };

  class FakeXMLHttpRequest extends EventTarget {
    readyState = 0;
    status = 0;
    responseText = "";
    onload: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onreadystatechange: ((event: Event) => void) | null = null;
    private url = "";
    open(_method: string, url: string | URL) {
      this.url = String(url);
      this.readyState = 1;
    }
    setRequestHeader() {}
    getAllResponseHeaders() {
      return "content-type: application/json";
    }
    abort() {}
    send(body?: unknown) {
      const stub = answer(this.url);
      const request = {
        url: this.url,
        body: parsedBody(typeof body === "string" ? body : undefined),
      };
      queueMicrotask(() => {
        this.readyState = 4;
        const event = new Event(stub ? "load" : "error");
        if (stub) {
          this.status = stub.status ?? 200;
          this.responseText = answerText(stub, request);
          this.onload?.(event);
        } else {
          this.onerror?.(event);
        }
        this.onreadystatechange?.(new Event("readystatechange"));
        this.dispatchEvent(event);
      });
    }
  }

  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
  window.fetch = fakeFetch;
  window.XMLHttpRequest = FakeXMLHttpRequest as unknown as typeof XMLHttpRequest;
  return unanswered;
}

/**
 * The story files the glob must find with no edit to this test: one story whose request is
 * stubbed, and the axe-core probes, which draw an image with no alt text (axe-core's `image-alt`,
 * WCAG 1.1.1, level A) once with the rule on, once disabled beside a reason and once disabled with
 * none, each disabling probe in its own file because the reason is looked up per file.
 */
function writeProbe() {
  mkdirSync(PROBE_DIR, { recursive: true });
  writeFileSync(
    path.join(PROBE_DIR, "Probe.stories.tsx"),
    `import { createElement, useEffect, useState } from "react";

function ProbeView() {
  const [text, setText] = useState("probe waiting");
  useEffect(() => {
    fetch(${JSON.stringify(PROBE_URL)}).then((response) => setText(\`probe answered \${response.status}\`));
  }, []);
  return createElement("p", null, text);
}

export default { title: ${JSON.stringify(PROBE_TITLE)} };

export const Probe = {
  name: "Probe",
  parameters: { stubs: [{ url: ${JSON.stringify(PROBE_URL)}, status: 203, body: {} }] },
  render: () => createElement(ProbeView),
};
`,
  );
  writeFileSync(
    path.join(PROBE_DIR, "ComputedProbe.stories.tsx"),
    `import { createElement, useEffect, useState } from "react";

import { withNetworkStubs } from "../../src/networkStubs";

function ProbeView() {
  const [text, setText] = useState("probe waiting");
  useEffect(() => {
    fetch(${JSON.stringify(COMPUTED_PROBE_URL)}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "eth_chainId", params: [] }),
    })
      .then((response) => response.json())
      .then(
        (answer) => setText(\`probe computed \${answer.id} \${answer.result}\`),
        () => setText("probe failed"),
      );
  }, []);
  return createElement("p", null, text);
}

const stubs = [
  {
    url: ${JSON.stringify(COMPUTED_PROBE_URL)},
    body: (request) => ({
      jsonrpc: "2.0",
      id: request.body.id,
      result: \`answer to \${request.body.method} at \${request.url}\`,
    }),
  },
];

export default { title: ${JSON.stringify(COMPUTED_PROBE_TITLE)}, parameters: { stubs } };

export const ThroughDecorator = {
  name: "Through withNetworkStubs",
  decorators: [withNetworkStubs],
  render: () => createElement(ProbeView),
};

export const ThroughFake = {
  name: "Through the fake network",
  render: () => createElement(ProbeView),
};
`,
  );
  writeFileSync(
    path.join(PROBE_DIR, "UnstubbedRpcProbe.stories.tsx"),
    `import { createElement, useEffect, useState } from "react";

function ProbeView() {
  const [text, setText] = useState("probe waiting");
  useEffect(() => {
    fetch(${JSON.stringify(RPC_URLS[0])}, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    }).then(
      () => setText("probe answered"),
      () => setText("probe refused"),
    );
  }, []);
  return createElement("p", null, text);
}

export default { title: ${JSON.stringify(UNSTUBBED_RPC_PROBE_TITLE)} };

export const UnstubbedRpc = { name: "Unstubbed RPC", render: () => createElement(ProbeView) };
`,
  );
  writeFileSync(
    path.join(PROBE_DIR, "AxeProbe.stories.tsx"),
    `import { createElement } from "react";

export default { title: ${JSON.stringify(AXE_PROBE_TITLE)} };

export const Violation = { name: "Violation", render: () => createElement("img") };

export const DisabledWithReason = {
  name: "Disabled with reason",
  parameters: {
    a11y: {
      config: {
        // The probe draws an image with no alt text on purpose.
        rules: [{ id: "image-alt", enabled: false }],
      },
    },
  },
  render: () => createElement("img"),
};
`,
  );
  writeFileSync(
    path.join(PROBE_DIR, "UnexplainedAxeProbe.stories.tsx"),
    `import { createElement } from "react";

export default { title: ${JSON.stringify(UNEXPLAINED_PROBE_TITLE)} };

export const DisabledWithoutReason = {
  name: "Disabled without reason",
  parameters: { a11y: { config: { rules: [{ id: "image-alt", enabled: false }] } } },
  render: () => createElement("img"),
};
`,
  );
}

function findStoryFiles(): string[] {
  return globSync("**/*.stories.tsx", {
    cwd: APP_DIR,
    exclude: (entry) => /(^|[\\/])(node_modules|storybook-static)([\\/]|$)/.test(String(entry)),
  })
    .map((file) => path.join(APP_DIR, file))
    .sort();
}

/**
 * Imports a package when the suite runs, not when Vite transforms this file, so an app without
 * its Storybook setup fails on the preview assertion instead of on an unresolved import.
 */
function load(specifier: string): Promise<unknown> {
  return import(/* @vite-ignore */ specifier);
}

beforeAll(async () => {
  expect(existsSync(PREVIEW), `${PREVIEW} holds the project annotations`).toBe(true);
  writeProbe();

  const portable = (await load("@storybook/react-vite")) as PortableStories;
  const react = (await load("react")) as typeof import("react");
  const rtl = (await load("@testing-library/react")) as typeof import("@testing-library/react");
  const preview = record(await import(/* @vite-ignore */ PREVIEW)).default;
  // Loaded like the packages above, so a missing axe-core fails its assertion, not every test.
  const axeModule = record(await load("axe-core").catch(() => undefined));
  const axeCandidate = record(axeModule.default ?? axeModule);
  const axe = typeof axeCandidate.run === "function" ? (axeCandidate as unknown as Axe) : undefined;
  axeLoaded = axe !== undefined;
  portable.setProjectAnnotations(preview);
  vi.useFakeTimers();

  const countDrawn = (container: Element) =>
    container.querySelectorAll("*").length +
    document.body.querySelectorAll(
      "[data-fluent-portal-root] *, [data-fluent-toast-layer] *, [data-fluent-top-layer] *",
    ).length;
  // The elements the decorators alone draw, so a story that renders nothing counts zero.
  const Empty = portable.composeStory({ render: () => null }, { title: "Render test/Empty" });
  const empty = rtl.render(react.createElement(Empty));
  await rtl.act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const decoratorsDrawn = countDrawn(empty.container);
  rtl.cleanup();
  document.body.innerHTML = "";

  for (const file of findStoryFiles()) {
    const source = readFileSync(file, "utf8");
    const module = record(await import(/* @vite-ignore */ file));
    const meta = module.default;
    const title = String(record(meta).title);
    exported.set(
      title,
      Object.keys(module).filter((key) => key !== "default" && key !== "__namedExportsOrder"),
    );
    const stories = portable.composeStories(module);
    for (const [exportName, Story] of Object.entries(stories)) {
      const unanswered = fakeNetwork(stubsOf(Story.parameters));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const uncaught: unknown[] = [];
      const onError = (event: ErrorEvent) => uncaught.push(event.error ?? event.message);
      const onRejection = (event: PromiseRejectionEvent) => uncaught.push(event.reason);
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onRejection);
      let thrown: unknown;
      let completed = false;
      let drawn = 0;
      let text = "";
      let panels: Rendered["panels"] = [];
      let headings: string[] = [];
      let strayFrames = 0;
      let audited = false;
      let violations: string[] = [];
      const disabled = disabledRules(Story.parameters);
      try {
        const { container } = rtl.render(react.createElement(Story));
        // One macrotask lets effects, stubbed responses and portals settle.
        await rtl.act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        drawn = countDrawn(container) - decoratorsDrawn;
        text = document.body.textContent ?? "";
        panels = Array.from(document.body.querySelectorAll("[data-state-panel]")).map((panel) => ({
          state: panel.getAttribute("data-state-panel"),
          heading: panel.querySelector("h1, h2, h3, h4, h5, h6")?.textContent ?? null,
          frames: Array.from(panel.querySelectorAll("iframe")).map((frame) => {
            const width = frame.getAttribute("width");
            return {
              src: frame.getAttribute("src"),
              label: frame.getAttribute("aria-label") ?? frame.getAttribute("title"),
              width: frame.style.width || (width ? `${width}px` : null),
            };
          }),
        }));
        headings = Array.from(document.body.querySelectorAll("h1, h2, h3, h4, h5, h6")).map(
          (heading) => heading.textContent ?? "",
        );
        strayFrames = Array.from(document.body.querySelectorAll("iframe")).filter(
          (frame) => !frame.closest("[data-state-panel]"),
        ).length;
        await rtl.act(async () => {
          await vi.advanceTimersByTimeAsync(SETTLE_MS);
        });
        completed = true;
        if (axe) {
          // axe-core schedules its checks on timers the fake clock would hold back.
          vi.useRealTimers();
          try {
            const results = await axe.run(document.body, {
              runOnly: { type: "tag", values: WCAG_TAGS },
              // jsdom loads no frame document, and axe-core would wait for each frame to answer.
              iframes: false,
              resultTypes: ["violations"],
              rules: Object.fromEntries(
                [...JSDOM_BLIND_RULES, ...disabled].map((rule) => [rule, { enabled: false }]),
              ),
            });
            violations = results.violations.map(
              (violation) =>
                `${violation.id} (${violation.nodes.map((node) => node.target.join(" ")).join(", ")})`,
            );
            audited = true;
          } catch (error) {
            violations = [`axe-core threw ${String(error)}`];
          } finally {
            vi.useFakeTimers();
          }
        }
      } catch (error) {
        thrown = error;
      }
      const errors = consoleError.mock.calls.map((call) => [...call]);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      rtl.cleanup();
      document.body.innerHTML = "";
      consoleError.mockRestore();
      vi.unstubAllGlobals();
      rendered.push({
        title,
        id: Story.id,
        exportName,
        name: String(record(module[exportName]).name ?? Story.storyName),
        file: path.relative(APP_DIR, file),
        args: record(Story.args),
        parameters: Story.parameters,
        thrown,
        completed,
        uncaught,
        drawn,
        errors,
        unanswered,
        viewportWidth: viewportWidth(module[exportName], meta, preview, Story.parameters),
        text,
        panels,
        headings,
        strayFrames,
        audited,
        violations,
        unexplained: rulesWithoutReason(source, disabled),
      });
    }
  }
}, 120_000);

afterAll(() => {
  vi.useRealTimers();
  rmSync(PROBE_DIR, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const label = (story: Rendered) => `${story.title} / ${story.name}`;

/** The story id a frame's `src` opens, when it is `iframe.html?id=<id>&viewMode=story`. */
function frameStoryId(src: string | null): string | null {
  if (src === null) return null;
  const url = new URL(src, "https://storybook.invalid/");
  const opensStory =
    url.pathname.endsWith("/iframe.html") && url.searchParams.get("viewMode") === "story";
  return opensStory ? url.searchParams.get("id") : null;
}

/** Each component's AllStates panels, with the ids of the `· Desktop` and `· Mobile` story per state. */
function galleries() {
  return COMPONENTS.map((component) => {
    const stories = rendered.filter((story) => story.title === component);
    const idOf = (name: string) => stories.find((story) => story.name === name)?.id;
    const panels = stories.find((story) => story.exportName === "AllStates")?.panels ?? [];
    return {
      component,
      panels: panels.map((panel) => ({
        ...panel,
        ids: {
          Desktop: idOf(`${panel.state} · Desktop`),
          Mobile: idOf(`${panel.state} · Mobile`),
        },
      })),
    };
  });
}

/** The components with fewer rendered stories than an AllStates story and one Desktop and Mobile pair. */
const componentsNotRendered = () =>
  COMPONENTS.filter(
    (component) => rendered.filter((story) => story.title === component).length < 3,
  );

/** The regions of a component page, by accessible name, in the order they come from the top. */
const PAGE_REGIONS = ["Gallery", "Playground", "Props"];

/** The form controls of a Controls table; the props table has none. */
const CONTROL = "input, select, textarea";

/** A component's page as the page render found it. */
type ComponentPage = {
  component: string;
  /** What rendering the page threw, or the story renders it never saw finish. */
  thrown: unknown;
  errors: unknown[][];
  /** The names of the regions of `PAGE_REGIONS` the page shows, in document order. */
  regions: string[];
  /** The gallery region's state panels, read as the AllStates story's panels are. */
  galleryPanels: Array<{ state: string | null; frames: Frame[] }>;
  /** The `src` of every `iframe` in the gallery region, inside a state panel or not. */
  galleryFrames: Array<string | null>;
  /** Whether the Playground region holds the block of the `Playground` story. */
  playgroundStory: boolean;
  /** The first cell of each row of the Playground region's tables: the arg each row edits. */
  controlRows: string[];
  controlInputs: number;
  /** The first cell of each row of the Props region's tables: the prop each row describes. */
  propRows: string[];
  propInputs: number;
};

const pages: ComponentPage[] = [];

/** The part of a `Preview` of `storybook/preview-api` the page render calls. */
type StoryStore = {
  processCSFFileWithCache: (module: unknown, importPath: string, title: string) => CsfFile;
  storyFromCSFFile: (input: { storyId: string; csfFile: CsfFile }) => {
    parameters: Record<string, unknown>;
  };
};
type CsfFile = { stories: Record<string, { id: string; name: string; tags?: string[] }> };
type PreviewInstance = {
  ready: () => Promise<void>;
  storyStoreValue: StoryStore;
  renderStoryToElement: (...args: unknown[]) => unknown;
  onStoriesChanged: (input: { storyIndex: unknown }) => Promise<void>;
};
type PreviewClass = new (
  importFn: (importPath: string) => Promise<unknown>,
  getProjectAnnotations: () => unknown,
  channel: unknown,
) => PreviewInstance;
type DocsContextClass = new (
  channel: unknown,
  store: StoryStore,
  renderStoryToElement: (...args: unknown[]) => unknown,
  csfFiles: CsfFile[],
) => { attachCSFFile: (csfFile: CsfFile) => void; filterByAutodocs: boolean };
type Channel = { on: (event: string, listener: (id: string) => void) => void };
type DocsRenderer = {
  render: (context: unknown, docsParameter: unknown, element: HTMLElement) => Promise<void>;
};

/** The modules the page render builds its preview from, loaded as the render test loads its own. */
type PageHarness = {
  Preview: PreviewClass;
  DocsContext: DocsContextClass;
  newChannel: () => Channel;
  project: unknown;
};

async function loadPageHarness(): Promise<PageHarness> {
  const previewApi = record(await load("storybook/preview-api"));
  const channels = record(await load("storybook/internal/channels"));
  const reactVite = record(await load("@storybook/react-vite"));
  const docsPreview = await load("@storybook/addon-docs/preview");
  // The React renderer's docs annotations, which the framework adds when the docs addon is on: they
  // render a page's stories inline. `@storybook/react` is a dependency of the framework, not of
  // this app, so it resolves from the framework's own directory.
  const framework = realpathSync(
    createRequire(import.meta.url).resolve("@storybook/react-vite/package.json"),
  );
  const reactDocs = await load(
    createRequire(framework).resolve("@storybook/react/entry-preview-docs"),
  );
  const preview = record(await import(/* @vite-ignore */ PREVIEW)).default;
  const composeConfigs = previewApi.composeConfigs as (annotations: unknown[]) => unknown;
  const ChannelClass = channels.Channel as new (options: object) => Channel;
  return {
    Preview: previewApi.Preview as PreviewClass,
    DocsContext: previewApi.DocsContext as DocsContextClass,
    newChannel: () => new ChannelClass({}),
    // As Storybook composes them for this app: the renderer's, its docs annotations, the docs
    // addon's and `.storybook/preview.tsx`.
    project: composeConfigs([
      reactVite.INTERNAL_DEFAULT_PROJECT_ANNOTATIONS,
      reactDocs,
      docsPreview,
      preview,
    ]),
  };
}

/**
 * Renders the Docs page of one story file into `element` as Storybook's `CsfDocsRender` does: the
 * file's first story is the primary one, the file is attached to the docs context, and the
 * `parameters.docs` of the primary story pick the page. Resolves once every story the page
 * renders inline has emitted `storyRendered`.
 */
async function renderDocsPage(
  harness: PageHarness,
  module: unknown,
  importPath: string,
  title: string,
  element: HTMLElement,
): Promise<void> {
  const index = { v: 5, entries: {} as Record<string, unknown> };
  const channel = harness.newChannel();
  class PagePreview extends harness.Preview {
    // The story index Storybook's server would serve, built from the one file below.
    async getStoryIndexFromServer() {
      return index;
    }
  }
  const preview = new PagePreview(
    async (requested) => (requested === importPath ? module : undefined),
    () => harness.project,
    channel,
  );
  await preview.ready();
  const store = preview.storyStoreValue;
  const csfFile = store.processCSFFileWithCache(module, importPath, title);
  for (const story of Object.values(csfFile.stories)) {
    index.entries[story.id] = {
      id: story.id,
      importPath,
      title,
      name: story.name,
      type: "story",
      subtype: "story",
      tags: story.tags ?? [],
    };
  }
  await preview.onStoriesChanged({ storyIndex: index });

  const started = new Set<string>();
  const finished = new Set<string>();
  const allFinished = new Promise<void>((resolve) => {
    channel.on("storyRendered", (id) => {
      finished.add(id);
      if ([...started].every((startedId) => finished.has(startedId))) resolve();
    });
  });
  // Records each story the page asks to render inline, so the wait below knows what to expect.
  const renderStoryToElement = (...args: unknown[]) => {
    started.add(String(record(args[0]).id));
    return preview.renderStoryToElement(...args);
  };
  const context = new harness.DocsContext(channel, store, renderStoryToElement, [csfFile]);
  context.attachCSFFile(csfFile);
  context.filterByAutodocs = true;
  const primary = store.storyFromCSFFile({ storyId: Object.keys(csfFile.stories)[0], csfFile });
  const docs = record(primary.parameters.docs);
  const renderer = (await (docs.renderer as () => Promise<DocsRenderer>)()) as DocsRenderer;
  await renderer.render(context, docs, element);
  if (started.size === 0) return;
  // A guard, not a wait: the page normally finishes long before it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `stories never rendered: ${[...started].filter((id) => !finished.has(id)).join(", ")}`,
          ),
        ),
      10_000,
    );
  });
  try {
    await Promise.race([allFinished, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The text of the first cell of each body row of the tables inside `region`. */
function rowNames(region: Element | null): string[] {
  return Array.from(region?.querySelectorAll("table tbody tr") ?? []).map((row) =>
    (row.querySelector("td")?.textContent ?? "").trim(),
  );
}

function readFrames(scope: Element): Frame[] {
  return Array.from(scope.querySelectorAll("iframe")).map((frame) => {
    const width = frame.getAttribute("width");
    return {
      src: frame.getAttribute("src"),
      label: frame.getAttribute("aria-label") ?? frame.getAttribute("title"),
      width: frame.style.width || (width ? `${width}px` : null),
    };
  });
}

describe("the stories under apps/storybook", () => {
  it("include an AllStates story for every component", () => {
    const missing = COMPONENTS.filter(
      (component) =>
        !rendered.some((story) => story.title === component && story.exportName === "AllStates"),
    );

    expect(missing).toEqual([]);
  });

  it("show in each AllStates one panel headed by each state of its Desktop stories, and no other", () => {
    const mismatches = COMPONENTS.flatMap((component) => {
      const stories = rendered.filter((story) => story.title === component);
      const states = [
        ...new Set(
          stories.flatMap((story) => {
            const match = /^(.+) · Desktop$/.exec(story.name);
            return match ? [match[1]] : [];
          }),
        ),
      ].sort();
      const allStates = stories.find((story) => story.exportName === "AllStates");
      const panels = (allStates?.panels ?? [])
        .map((panel) =>
          panel.state === panel.heading ? panel.state : `${panel.state} ≠ ${panel.heading}`,
        )
        .sort();
      // A heading or a frame outside the state panels would be a panel the test does not count.
      const headings = [...(allStates?.headings ?? [])].sort();
      const strayFrames = allStates?.strayFrames ?? 0;
      return states.length > 0 &&
        JSON.stringify(panels) === JSON.stringify(states) &&
        JSON.stringify(headings) === JSON.stringify(states) &&
        strayFrames === 0
        ? []
        : [{ component, states, panels, headings, strayFrames }];
    });

    expect(mismatches).toEqual([]);
  });

  it("hold in each AllStates panel a Desktop 1280 and a Mobile 390 iframe opening that state's stories", () => {
    const wrong = galleries().flatMap(({ component, panels }) => {
      if (panels.length === 0) return [`${component}: no AllStates panel`];
      return panels.flatMap((panel) => {
        const where = `${component} / ${panel.state}`;
        if (panel.frames.length !== 2) return [`${where}: ${panel.frames.length} iframes`];
        return (["Desktop", "Mobile"] as const).flatMap((variant) => {
          const frame = panel.frames.find((candidate) => candidate.label === FRAME_LABELS[variant]);
          if (!frame) return [`${where}: no iframe labelled ${FRAME_LABELS[variant]}`];
          const id = frameStoryId(frame.src);
          return id !== null && id === panel.ids[variant]
            ? []
            : [`${where}: ${FRAME_LABELS[variant]} opens ${frame.src}, not ${panel.ids[variant]}`];
        });
      });
    });

    expect(wrong).toEqual([]);
  });

  it("lay out each Desktop iframe 1280 px wide and each Mobile iframe 390 px wide", () => {
    const wrong = galleries().flatMap(({ component, panels }) => {
      const frames = panels.flatMap((panel) =>
        (["Desktop", "Mobile"] as const).map((variant) => ({
          where: `${component} / ${panel.state} · ${variant}`,
          variant,
          frame: panel.frames.find(
            (candidate) => frameStoryId(candidate.src) === panel.ids[variant],
          ),
        })),
      );
      if (!frames.some(({ frame }) => frame)) return [`${component}: no iframe of a state story`];
      return frames.flatMap(({ where, variant, frame }) =>
        frame?.width === VIEWPORT_WIDTHS[variant]
          ? []
          : [`${where}: ${frame?.width ?? "no iframe"}`],
      );
    });

    expect(wrong).toEqual([]);
  });

  it("mount and complete their render", () => {
    const failed = COMPONENTS.flatMap((component) => {
      const title = component;
      const exports = exported.get(title) ?? [];
      if (exports.length < 3) return [`${title}: ${exports.length} stories exported`];
      return exports.flatMap((exportName) => {
        const story = rendered.find(
          (candidate) => candidate.title === title && candidate.exportName === exportName,
        );
        if (!story) return [`${title} / ${exportName}: not rendered`];
        if (story.completed && story.uncaught.length === 0 && story.drawn > 0) return [];
        return [
          `${label(story)}: ${String(story.thrown ?? story.uncaught[0] ?? "drew no element of its own")}`,
        ];
      });
    });

    expect(failed).toEqual([]);
  });

  it("log no console.error while they render", () => {
    expect(componentsNotRendered()).toEqual([]);
    const noisy = rendered.filter((story) => story.errors.length > 0);

    expect(noisy.map((story) => `${label(story)}: ${String(story.errors[0]?.[0])}`)).toEqual([]);
  });

  it("request only URLs their own stubs answer", () => {
    expect(componentsNotRendered()).toEqual([]);
    // The unstubbed RPC probe leaves its request unanswered on purpose; the RPC test reads it.
    const leaking = rendered.filter(
      (story) => story.unanswered.length > 0 && story.title !== UNSTUBBED_RPC_PROBE_TITLE,
    );

    expect(leaking.map((story) => `${label(story)}: ${story.unanswered.join(", ")}`)).toEqual([]);
  });

  it("set a 1280 px viewport on every Desktop story and a 390 px one on every Mobile story", () => {
    const sized = rendered.filter((story) => / · (Desktop|Mobile)$/.test(story.name));
    for (const component of COMPONENTS) {
      expect(
        sized.some((story) => story.title === component),
        component,
      ).toBe(true);
    }
    const wrong = sized.filter((story) => {
      const variant = story.name.endsWith(" · Desktop") ? "Desktop" : "Mobile";
      return story.viewportWidth !== VIEWPORT_WIDTHS[variant];
    });

    expect(wrong.map((story) => `${label(story)}: ${story.viewportWidth}`)).toEqual([]);
  });

  it("give every component a Playground story whose args set at least one prop", () => {
    const missing = COMPONENTS.flatMap((component) => {
      const playground = rendered.find(
        (story) => story.title === component && story.name === "Playground",
      );
      if (!playground) return [`${component}: no Playground story`];
      return Object.keys(playground.args).length > 0
        ? []
        : [`${component}: Playground has no args`];
    });

    expect(missing).toEqual([]);
  });

  it("turn off the Controls and Actions panels on every AllStates gallery", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const gallery = rendered.find(
        (story) => story.title === component && story.exportName === "AllStates",
      );
      if (!gallery) return [`${component}: no AllStates story`];
      return (["controls", "actions"] as const).flatMap((panel) =>
        record(gallery.parameters[panel]).disable === true
          ? []
          : [`${component}: ${panel} not disabled`],
      );
    });

    expect(wrong).toEqual([]);
  });

  it("show axe-core no WCAG 2.1 A or AA violation outside the rules they disable with a reason", () => {
    expect(axeLoaded, "axe-core resolves from apps/storybook").toBe(true);
    expect(componentsNotRendered()).toEqual([]);
    // The probes draw their violations on purpose; the test below reads them.
    const stories = rendered.filter((story) => !story.title.startsWith("Render test/"));
    const failing = stories.flatMap((story) => {
      const problems = [
        ...(story.audited || story.violations.length > 0 ? [] : ["axe-core did not run"]),
        ...story.violations,
        ...story.unexplained.map((rule) => `${rule} disabled with no reason beside it`),
      ];
      return problems.length > 0 ? [`${label(story)}: ${problems.join("; ")}`] : [];
    });

    expect(failing).toEqual([]);
  });

  it("let axe-core report a violation a probe draws, and pass a disabled rule only beside its reason", () => {
    const probe = (title: string, name: string) =>
      rendered.find((story) => story.title === title && story.name === name);
    const violation = probe(AXE_PROBE_TITLE, "Violation");
    const withReason = probe(AXE_PROBE_TITLE, "Disabled with reason");
    const withoutReason = probe(UNEXPLAINED_PROBE_TITLE, "Disabled without reason");

    expect(violation?.audited, "axe-core ran over the Violation probe").toBe(true);
    expect(violation?.violations.map((found) => found.split(" ")[0])).toEqual(["image-alt"]);
    expect(
      withReason && [withReason.audited, withReason.violations, withReason.unexplained],
    ).toEqual([true, [], []]);
    expect(withoutReason?.unexplained).toEqual(["image-alt"]);
  });

  it("render a story file written under the app after the test, with its stubbed request answered", () => {
    const probe = rendered.find((story) => story.title === PROBE_TITLE);

    expect(probe?.file).toBe(path.join("tmp", "render-test", "Probe.stories.tsx"));
    expect(probe?.text).toBe("probe answered 203");
  });

  it("answer a request from a stub that computes its body from the request, through withNetworkStubs and the fake network", () => {
    const expected = `probe computed 7 answer to eth_chainId at ${COMPUTED_PROBE_URL}`;
    const texts = ["Through withNetworkStubs", "Through the fake network"].map((name) => [
      name,
      rendered.find((story) => story.title === COMPUTED_PROBE_TITLE && story.name === name)?.text,
    ]);

    expect(texts).toEqual([
      ["Through withNetworkStubs", expected],
      ["Through the fake network", expected],
    ]);
  });

  it("request nothing from a host ending in privy.io, and render InlineConnectModal on a stubbed Privy", () => {
    const modal = rendered.filter((story) => story.title === "Connect/InlineConnectModal");
    expect(modal.length, "Connect/InlineConnectModal stories rendered").toBeGreaterThanOrEqual(3);
    const failed = modal.filter(
      (story) => !(story.completed && story.uncaught.length === 0 && story.drawn > 0),
    );
    expect(
      failed.map((story) => `${label(story)}: ${String(story.thrown ?? story.uncaught[0])}`),
    ).toEqual([]);
    // `withNetworkStubs` answers a matched request before the fake sees it, so a stub on a Privy
    // host counts as a request to it.
    const reaching = rendered.flatMap((story) =>
      [...story.unanswered, ...stubsOf(story.parameters).map((stub) => stub.url)]
        .filter(onPrivyHost)
        .map((url) => `${label(story)}: ${url}`),
    );

    expect(reaching).toEqual([]);
  });

  it("leave no request to an RPC URL unanswered, and report the one a probe sends with no stub", () => {
    expect(componentsNotRendered()).toEqual([]);
    const rpcLeaks = (story: Rendered) =>
      story.unanswered.filter(onRpcUrl).map((url) => `${label(story)}: ${url}`);
    const probe = rendered.find((story) => story.title === UNSTUBBED_RPC_PROBE_TITLE);
    expect(probe && rpcLeaks(probe).length, "the probe's RPC request is reported").toBe(1);
    const leaking = rendered
      .filter((story) => story.title !== UNSTUBBED_RPC_PROBE_TITLE)
      .flatMap(rpcLeaks);

    expect(leaking).toEqual([]);
  });

  it("mount every story of the data-loading components in jsdom and complete its render", () => {
    const failed = DATA_LOADING_COMPONENTS.flatMap((title) => {
      const exports = exported.get(title) ?? [];
      if (exports.length === 0) return [`${title}: no story`];
      return exports.flatMap((exportName) => {
        const story = rendered.find(
          (candidate) => candidate.title === title && candidate.exportName === exportName,
        );
        if (!story) return [`${title} / ${exportName}: not rendered`];
        // A tree that throws while rendering unmounts and leaves nothing drawn.
        if (story.completed && story.uncaught.length === 0 && story.drawn > 0) return [];
        return [
          `${label(story)}: ${String(story.thrown ?? story.uncaught[0] ?? "drew no element of its own")}`,
        ];
      });
    });

    expect(failed).toEqual([]);
  });

  it("keep the preview's a11y.test of error on every story of the data-loading components", () => {
    const missing = DATA_LOADING_COMPONENTS.filter(
      (title) => !rendered.some((story) => story.title === title),
    );
    expect(missing.map((title) => `${title}: no story`)).toEqual([]);
    const weakened = rendered.filter(
      (story) =>
        DATA_LOADING_COMPONENTS.includes(story.title) &&
        record(story.parameters.a11y).test !== "error",
    );

    expect(
      weakened.map((story) => `${label(story)}: ${String(record(story.parameters.a11y).test)}`),
    ).toEqual([]);
  });
});

describe("the component page of each component", () => {
  beforeAll(async () => {
    // Storybook renders a page's stories on real timers and reports each with an event.
    vi.useRealTimers();
    const harness = await loadPageHarness();
    const rtl = (await load("@testing-library/react")) as typeof import("@testing-library/react");
    for (const file of findStoryFiles()) {
      const module = record(await import(/* @vite-ignore */ file));
      const title = String(record(module.default).title);
      const component = title;
      if (!COMPONENTS.includes(component)) continue;
      const playgroundId = rendered.find(
        (story) => story.title === title && story.name === "Playground",
      )?.id;
      const unanswered = fakeNetwork([]);
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const element = document.createElement("div");
      document.body.append(element);
      let thrown: unknown;
      try {
        await renderDocsPage(harness, module, `./${path.relative(APP_DIR, file)}`, title, element);
      } catch (error) {
        thrown = error;
      }
      const regions = PAGE_REGIONS.map((name) => ({
        name,
        region: rtl.screen.queryByRole("region", { name }),
      }));
      const shown = regions
        .filter((found): found is { name: string; region: HTMLElement } => found.region !== null)
        .sort((a, b) =>
          a.region.compareDocumentPosition(b.region) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
        );
      const [gallery, playground, props] = regions.map((found) => found.region);
      pages.push({
        component,
        thrown:
          thrown ?? (unanswered.length > 0 ? `requested ${unanswered.join(", ")}` : undefined),
        errors: consoleError.mock.calls.map((call) => [...call]),
        regions: shown.map((found) => found.name),
        galleryPanels: Array.from(gallery?.querySelectorAll("[data-state-panel]") ?? []).map(
          (panel) => ({ state: panel.getAttribute("data-state-panel"), frames: readFrames(panel) }),
        ),
        galleryFrames: gallery ? readFrames(gallery).map((frame) => frame.src) : [],
        playgroundStory:
          playgroundId !== undefined &&
          playground?.querySelector(`[id="story--${playgroundId}"]`) != null,
        controlRows: rowNames(playground),
        controlInputs: playground?.querySelectorAll(`table ${CONTROL}`).length ?? 0,
        propRows: rowNames(props),
        propInputs: props?.querySelectorAll(`table ${CONTROL}`).length ?? 0,
      });
      rtl.cleanup();
      document.body.innerHTML = "";
      consoleError.mockRestore();
      vi.unstubAllGlobals();
    }
  }, 120_000);

  const pageOf = (component: string) => pages.find((page) => page.component === component);

  it("renders for every component with no console.error", () => {
    const failed = COMPONENTS.flatMap((component) => {
      const page = pageOf(component);
      if (!page) return [`${component}: no page rendered`];
      if (page.thrown !== undefined) return [`${component}: ${String(page.thrown)}`];
      return page.errors.length > 0 ? [`${component}: ${String(page.errors[0]?.[0])}`] : [];
    });

    expect(failed).toEqual([]);
  });

  it("shows the gallery, then the Playground, then the props table, from top to bottom", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const regions = pageOf(component)?.regions ?? [];
      return JSON.stringify(regions) === JSON.stringify(PAGE_REGIONS)
        ? []
        : [`${component}: ${regions.join(", ") || "no region"}`];
    });

    expect(wrong).toEqual([]);
  });

  it("holds in the gallery a live Desktop 1280 and Mobile 390 frame of every state story, and no other frame", () => {
    const expected = new Map(
      galleries().map(({ component, panels }) => [component, panels] as const),
    );
    const wrong = COMPONENTS.flatMap((component) => {
      const page = pageOf(component);
      const panels = expected.get(component) ?? [];
      if (!page || page.galleryPanels.length === 0) return [`${component}: no gallery panel`];
      const states = (list: Array<{ state: string | null }>) =>
        JSON.stringify(list.map((panel) => panel.state).sort());
      if (panels.length === 0 || states(page.galleryPanels) !== states(panels)) {
        return [`${component}: panels ${states(page.galleryPanels)}, not ${states(panels)}`];
      }
      const ids = new Set(panels.flatMap((panel) => [panel.ids.Desktop, panel.ids.Mobile]));
      const stray = page.galleryFrames.filter((src) => {
        const id = frameStoryId(src);
        return id === null || !ids.has(id);
      });
      const missing = panels.flatMap((panel) =>
        (["Desktop", "Mobile"] as const).flatMap((variant) => {
          const shown = page.galleryPanels.find((candidate) => candidate.state === panel.state);
          const frame = shown?.frames.find(
            (candidate) => frameStoryId(candidate.src) === panel.ids[variant],
          );
          return frame?.label === FRAME_LABELS[variant] && frame.width === VIEWPORT_WIDTHS[variant]
            ? []
            : [`${panel.state} · ${variant}`];
        }),
      );
      return [
        ...stray.map((src) => `${component}: frame ${src} opens no state story`),
        ...missing.map((where) => `${component}: no live ${where} frame`),
      ];
    });

    expect(wrong).toEqual([]);
  });

  it("holds in the Playground region the Playground story and a Controls row with a control for each arg", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const page = pageOf(component);
      const args = Object.keys(
        rendered.find((story) => story.title === component && story.name === "Playground")?.args ??
          {},
      );
      if (!page) return [`${component}: no page rendered`];
      const absent = args.filter((arg) => !page.controlRows.includes(arg));
      return [
        ...(page.playgroundStory ? [] : [`${component}: no Playground story`]),
        ...(args.length > 0 && absent.length === 0
          ? []
          : [`${component}: no Controls row for ${absent.join(", ") || "any arg"}`]),
        ...(page.controlInputs > 0 ? [] : [`${component}: no control`]),
      ];
    });

    expect(wrong).toEqual([]);
  });

  it("lists in the props table every prop the Playground sets, with no control", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const page = pageOf(component);
      const args = Object.keys(
        rendered.find((story) => story.title === component && story.name === "Playground")?.args ??
          {},
      );
      if (!page) return [`${component}: no page rendered`];
      const absent = args.filter((arg) => !page.propRows.includes(arg));
      return [
        ...(args.length > 0 && absent.length === 0
          ? []
          : [`${component}: no props row for ${absent.join(", ") || "any prop"}`]),
        ...(page.propInputs === 0
          ? []
          : [`${component}: ${page.propInputs} controls in the props table`]),
      ];
    });

    expect(wrong).toEqual([]);
  });
});
