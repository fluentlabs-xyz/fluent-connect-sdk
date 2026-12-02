/**
 * @vitest-environment jsdom
 *
 * Every story file under `apps/storybook`, found by a glob at run time, renders in jsdom through
 * Storybook's portable stories with the project annotations of `.storybook/preview.tsx`: it
 * mounts, logs no `console.error`, requests only what it stubs, sets the viewport its name
 * promises, and each component's `AllStates` story shows one panel per state, a story named
 * `Walk: …` being a walk and not a state, with the Controls panel on and args to edit; each
 * component's `Playground` story sets props through its `args`; and axe-core finds no WCAG 2.1 A or
 * AA violation in what it drew, but for the rules its `parameters.a11y.config.rules` disables, each
 * beside a comment giving the reason. jsdom loads no iframe document, so the frames are read by
 * their attributes and inline styles, not their content.
 *
 * Each `AllStates` story is rendered again at each value of the preview's `presentation` global,
 * the switch, set through the story's `globals`: at `desktop`, with none set and at a value the
 * switch does not know, each panel holds one `iframe` of that state's `· Desktop` story; at
 * `mobile`, one of its `· Mobile` story; at `both`, the Desktop then the Mobile one, held by one
 * `flex-wrap` element. Each frame loads lazily, is drawn at its layout size with no `scale(` on it
 * or between it and its panel, and sits in a cropping box of the frame's full size until it loads.
 * The element that holds a panel's frames carries the classes that let it scroll sideways.
 *
 * Each component's `--all-states` story, its one sidebar entry, shows the gallery and then, in the
 * element marked `data-live-instance`, a live instance of the component that its `Playground`
 * story renders, driven by the story's `args`: it declares the `Playground`'s args and argTypes,
 * keeps the Controls panel on, and the live instance changes when an arg that changes the
 * `Playground` does. The `--all-states` story of each modal Review leaves no dialog open in its
 * own document as it loads, so a person can click the gallery's frames.
 *
 * The `Catalog/Clickable UI` entry, the clickable account, shows instead of a live instance, in the
 * element marked `data-clickable-account` and above its gallery, its `Playground` story in an
 * `iframe` per width the switch chooses, carrying the entry's args in its `src`. The
 * `Catalog/Component map` story lists every other component in a row naming its group, its name
 * and its states and linking to its `--all-states` entry.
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
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * The clickable account: the widget's components assembled as the widget assembles them, shown in
 * frames of its `Playground` story.
 */
const CLICKABLE_UI = "Catalog/Clickable UI";

/** The page that lists every component outside `Catalog/` in one list. */
const COMPONENT_MAP = "Catalog/Component map";

/**
 * The story titles the convention checks hold to: the primitives of
 * `packages/connect/src/components/ui/`, the widget product components that render from props,
 * then those that load their own data, then the clickable account.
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
  CLICKABLE_UI,
];

/** The components the Component map lists: every one but those under `Catalog/`. */
const MAPPED_COMPONENTS = COMPONENTS.filter((title) => !title.startsWith("Catalog/"));

/** The components whose `--all-states` entry draws its live instance inline, below the gallery. */
const INLINE_LIVE_COMPONENTS = COMPONENTS.filter((title) => title !== CLICKABLE_UI);

/** The values of the preview's `presentation` global each `AllStates` story is rendered at. */
const PRESENTATIONS = {
  unset: undefined,
  desktop: "desktop",
  mobile: "mobile",
  both: "both",
  // A value a hand-edited URL can set, `globals=presentation:tablet`.
  tablet: "tablet",
} as const;

type Presentation = keyof typeof PRESENTATIONS;

/** The RPC URLs of the Fluent chains and of each bridge route's source chain, on both Networks. */
const RPC_URLS = (["testnet", "mainnet"] as const).flatMap((network) => [
  ...getFluentChainForNetwork(network).rpcUrls.default.http,
  ...(getFluentBridgeRoute(network)?.source.rpcUrls.default.http ?? []),
]);

/** The components whose modal would cover their `--all-states` gallery if it opened as it loads. */
const MODAL_REVIEWS = ["Review/ReviewDialog", "Review/SignatureReviewModal"];

/**
 * The dialogs open in `root`: every element with role `dialog` or `alertdialog`, a native
 * `<dialog>` only while it is open, since the preview's top layer is a native `<dialog>` that
 * stays in the document closed while nothing is shown in it.
 */
function openDialogsIn(root: Element): string[] {
  return Array.from(
    root.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog:not([role])'),
  )
    .filter((element) => !(element instanceof HTMLDialogElement) || element.open)
    .map((element) =>
      `${element.getAttribute("role") ?? "dialog"} ${element.getAttribute("aria-label") ?? ""}`.trim(),
    );
}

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

/** The element of an `--all-states` story that holds the live instance of its component. */
const LIVE_INSTANCE = "[data-live-instance]";
/** The widget's portal layers, where a live instance's overlays render, outside the story. */
const PORTAL_LAYERS =
  "[data-fluent-portal-root], [data-fluent-toast-layer], [data-fluent-top-layer]";

/** The element of the `Catalog/Clickable UI` entry that holds the clickable account's frames. */
const CLICKABLE_ACCOUNT = "[data-clickable-account]";

/**
 * Whether `element` belongs to the gallery's page rather than to a live instance's markup or to
 * the clickable account.
 */
const outsideLiveInstance = (element: Element) =>
  !element.closest(`${LIVE_INSTANCE}, ${CLICKABLE_ACCOUNT}, ${PORTAL_LAYERS}`);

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

type Panel = {
  state: string | null;
  heading: string | null;
  frames: Frame[];
  /** Whether the panel's frames are held by one element whose class list contains `flex-wrap`. */
  framesWrap: boolean;
  /** Whether that element's class list limits it to the panel's width and lets it scroll sideways. */
  framesScroll: boolean;
};

/** What an `AllStates` story shows at one value of the switch. */
type Shown = {
  panels: Panel[];
  /** The frames of the clickable account, in document order. */
  account: Array<{ src: string | null; styleWidth: string }>;
  /** Whether the clickable account's frames are held by one element whose class list contains `flex-wrap`. */
  accountWrap: boolean;
  /** Whether the clickable account's first frame comes before the first state panel. */
  accountFirst: boolean;
  thrown: unknown;
};

/** A link a story drew, with the text of its row: its largest ancestor holding no other link. */
type Link = { href: string | null; target: string | null; row: string };

/** An `iframe` of an `AllStates` panel, as jsdom holds it. */
type Frame = {
  src: string | null;
  /** Its accessible name: `aria-label`, else `title`. */
  label: string | null;
  /** Its inline width, from its style or its `width` attribute. */
  width: string | null;
  /** Its width in its inline style alone. */
  styleWidth: string;
  /** Its `loading` attribute. */
  loading: string | null;
  /** Whether it or an element between it and its state panel has `scale(` in its inline `transform`. */
  scaled: boolean;
  /** The inline width and height of its cropping box, the element that holds it. */
  box: { width: string; height: string } | null;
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
  /** The state panels it drew at the switch's initial value. */
  panels: Panel[];
  links: Link[];
  /**
   * The text of every heading the story drew, inside a state panel or not, but for those of its
   * live instance and the portal layers.
   */
  headings: string[];
  /** The `iframe`s the story drew outside any state panel, its live instance and the portal layers. */
  strayFrames: number;
  /** How many live instances the story drew. */
  liveInstances: number;
  /** Whether the story drew a state panel and every one of them comes before its live instance. */
  liveAfterGallery: boolean;
  /**
   * The dialogs open in the story's own document once it loaded, outside the gallery's frames,
   * whose documents jsdom does not load: `<role> <accessible name>` of each.
   */
  openDialogs: string[];
  /** Whether axe-core ran over what the story drew. */
  audited: boolean;
  /** axe-core's violations, `<rule> (<targets>)`, or the error its run threw. */
  violations: string[];
  /** The rules the story disables with no comment beside the rule's id in its file. */
  unexplained: string[];
};

const rendered: Rendered[] = [];

/** What each `AllStates` story shows at each value of the switch, by its meta title. */
const shown = new Map<Presentation, Map<string, Shown>>();

/** Whether `axe-core` resolved from this app when the suite ran. */
let axeLoaded = false;

/** Each story file's named exports, by its meta title: every one of them is a story in CSF. */
const exported = new Map<string, string[]>();

/** Each story file's module, by its meta title: its stories' annotations as the file writes them. */
const modules = new Map<string, Record<string, unknown>>();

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
    modules.set(title, module);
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
      let panels: Panel[] = [];
      let links: Link[] = [];
      let headings: string[] = [];
      let strayFrames = 0;
      let liveInstances = 0;
      let liveAfterGallery = false;
      let openDialogs: string[] = [];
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
        panels = readPanels();
        links = Array.from(document.body.querySelectorAll("a[href]")).map((link) => ({
          href: link.getAttribute("href"),
          target: link.getAttribute("target"),
          row: rowOf(link).textContent ?? "",
        }));
        headings = Array.from(document.body.querySelectorAll("h1, h2, h3, h4, h5, h6"))
          .filter(outsideLiveInstance)
          .map((heading) => heading.textContent ?? "");
        strayFrames = Array.from(document.body.querySelectorAll("iframe")).filter(
          (frame) => !frame.closest("[data-state-panel]") && outsideLiveInstance(frame),
        ).length;
        const live = Array.from(document.body.querySelectorAll(LIVE_INSTANCE));
        const statePanels = Array.from(document.body.querySelectorAll("[data-state-panel]"));
        liveInstances = live.length;
        openDialogs = openDialogsIn(document.body);
        liveAfterGallery =
          live.length === 1 &&
          statePanels.length > 0 &&
          statePanels.every(
            (panel) =>
              (panel.compareDocumentPosition(live[0]) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          );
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
        links,
        headings,
        strayFrames,
        liveInstances,
        liveAfterGallery,
        openDialogs,
        audited,
        violations,
        unexplained: rulesWithoutReason(source, disabled),
      });
    }
  }

  // Each AllStates story again at each value of the switch, set as the story's own global.
  for (const [title, module] of modules) {
    if (title.startsWith("Render test/") || module.AllStates === undefined) continue;
    const raw = record(module.AllStates);
    for (const [key, presentation] of Object.entries(PRESENTATIONS) as Array<
      [Presentation, string | undefined]
    >) {
      const Story = portable.composeStory(
        { ...raw, globals: { ...record(raw.globals), presentation } },
        module.default,
      );
      fakeNetwork(stubsOf(Story.parameters));
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      let result: Shown = {
        panels: [],
        account: [],
        accountWrap: false,
        accountFirst: false,
        thrown: undefined,
      };
      try {
        rtl.render(react.createElement(Story));
        await rtl.act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        result = readShown();
      } catch (error) {
        result.thrown = error;
      }
      rtl.cleanup();
      document.body.innerHTML = "";
      consoleError.mockRestore();
      vi.unstubAllGlobals();
      const byTitle = shown.get(key) ?? new Map<string, Shown>();
      byTitle.set(title, result);
      shown.set(key, byTitle);
    }
  }
}, 240_000);

afterAll(() => {
  vi.useRealTimers();
  rmSync(PROBE_DIR, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const label = (story: Rendered) => `${story.title} / ${story.name}`;

/** `element` and its ancestors below `stop`, nearest first. */
function elementsUpTo(element: Element, stop: Element): Element[] {
  const chain: Element[] = [];
  for (
    let current: Element | null = element;
    current && current !== stop;
    current = current.parentElement
  ) {
    chain.push(current);
  }
  return chain;
}

/** The nearest element that contains every one of `elements`, `null` when there are none. */
function commonAncestor(elements: Element[]): Element | null {
  let ancestor = elements[0]?.parentElement ?? null;
  while (ancestor && !elements.every((element) => ancestor?.contains(element))) {
    ancestor = ancestor.parentElement;
  }
  return ancestor;
}

/** `link` and its ancestors while they hold no other link: the row it belongs to. */
function rowOf(link: Element): Element {
  let row = link;
  while (row.parentElement && row.parentElement.querySelectorAll("a[href]").length === 1) {
    row = row.parentElement;
  }
  return row;
}

/** The state panels drawn in the document, each with its frames as jsdom holds them. */
function readPanels(): Panel[] {
  return Array.from(document.body.querySelectorAll("[data-state-panel]")).map((panel) => {
    const iframes = Array.from(panel.querySelectorAll("iframe"));
    return {
      state: panel.getAttribute("data-state-panel"),
      heading: panel.querySelector("h1, h2, h3, h4, h5, h6")?.textContent ?? null,
      frames: iframes.map((frame) => {
        const width = frame.getAttribute("width");
        const box = frame.parentElement;
        return {
          src: frame.getAttribute("src"),
          label: frame.getAttribute("aria-label") ?? frame.getAttribute("title"),
          width: frame.style.width || (width ? `${width}px` : null),
          styleWidth: frame.style.width,
          loading: frame.getAttribute("loading"),
          scaled: elementsUpTo(frame, panel).some((element) =>
            (element as HTMLElement).style.transform.includes("scale("),
          ),
          box: box ? { width: box.style.width, height: box.style.height } : null,
        };
      }),
      framesWrap: commonAncestor(iframes)?.classList.contains("flex-wrap") ?? false,
      framesScroll: ["max-w-full", "overflow-x-auto"].every((name) =>
        commonAncestor(iframes)?.classList.contains(name),
      ),
    };
  });
}

/** The state panels and the clickable account's frames drawn in the document. */
function readShown(): Shown {
  const account = Array.from(document.body.querySelectorAll(`${CLICKABLE_ACCOUNT} iframe`));
  const firstPanel = document.body.querySelector("[data-state-panel]");
  return {
    panels: readPanels(),
    account: account.map((frame) => ({
      src: frame.getAttribute("src"),
      styleWidth: (frame as HTMLElement).style.width,
    })),
    accountWrap:
      account.length > 1 && (commonAncestor(account)?.classList.contains("flex-wrap") ?? false),
    accountFirst:
      account[0] !== undefined &&
      firstPanel !== null &&
      (account[0].compareDocumentPosition(firstPanel) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    thrown: undefined,
  };
}

/** The args a frame's `src` carries in its `args` parameter, `key:value` pairs joined by `;`. */
function frameArgs(src: string | null): Record<string, string> {
  if (src === null) return {};
  const args = new URL(src, "https://storybook.invalid/").searchParams.get("args") ?? "";
  return Object.fromEntries(
    args
      .split(";")
      .filter((pair) => pair.includes(":"))
      .map((pair) => [pair.slice(0, pair.indexOf(":")), pair.slice(pair.indexOf(":") + 1)]),
  );
}

/** The titles whose story file has an `AllStates` story: every gallery, listed or not. */
function galleryTitles(): string[] {
  return [
    ...new Set(
      rendered
        .filter(
          (story) => story.exportName === "AllStates" && !story.title.startsWith("Render test/"),
        )
        .map((story) => story.title),
    ),
  ];
}

/**
 * What `check` finds wrong with each frame of every gallery at `both`, `<component> / <state> ·
 * <label>: <problem>`, and each gallery that holds no frame, so a check never passes on nothing.
 */
function frameProblems(check: (frame: Frame) => string | null): string[] {
  return galleries("both").flatMap(({ component, panels }) => {
    const frames = panels.flatMap((panel) =>
      panel.frames.map((frame) => ({
        where: `${component} / ${panel.state} · ${frame.label}`,
        frame,
      })),
    );
    if (frames.length === 0) return [`${component}: no gallery frame`];
    return frames.flatMap(({ where, frame }) => {
      const problem = check(frame);
      return problem === null ? [] : [`${where}: ${problem}`];
    });
  });
}

/** The story id a frame's `src` opens, when it is `iframe.html?id=<id>&viewMode=story`. */
function frameStoryId(src: string | null): string | null {
  if (src === null) return null;
  const url = new URL(src, "https://storybook.invalid/");
  const opensStory =
    url.pathname.endsWith("/iframe.html") && url.searchParams.get("viewMode") === "story";
  return opensStory ? url.searchParams.get("id") : null;
}

/**
 * The AllStates panels of each of `titles` at a value of the switch, with the ids of the
 * `· Desktop` and `· Mobile` story per state.
 */
function galleries(presentation: Presentation, titles: string[] = galleryTitles()) {
  return titles.map((component) => {
    const stories = rendered.filter((story) => story.title === component);
    const idOf = (name: string) => stories.find((story) => story.name === name)?.id;
    const panels = shown.get(presentation)?.get(component)?.panels ?? [];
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
            // A walk's story plays over a state; it is not a state of the gallery.
            const match = /^(?!Walk: )(.+) · Desktop$/.exec(story.name);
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

  it("lay out each Desktop iframe 1280 px wide and each Mobile iframe 390 px wide", () => {
    const wrong = galleries("both").flatMap(({ component, panels }) => {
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

  it("keep each gallery iframe's inline style width at 1280px for Desktop and 390px for Mobile", () => {
    const widths: Record<string, string> = {
      [FRAME_LABELS.Desktop]: VIEWPORT_WIDTHS.Desktop,
      [FRAME_LABELS.Mobile]: VIEWPORT_WIDTHS.Mobile,
    };
    const wrong = frameProblems((frame) =>
      frame.label !== null && frame.styleWidth === widths[frame.label]
        ? null
        : `style width ${frame.styleWidth || "unset"}`,
    );

    expect(wrong).toEqual([]);
  });

  it("load every gallery iframe lazily, as it scrolls near the window", () => {
    const wrong = frameProblems((frame) =>
      frame.loading === "lazy" ? null : `loading=${frame.loading}`,
    );

    expect(wrong).toEqual([]);
  });

  it("draw every gallery iframe at its layout size, with no scale( on it or up to its panel", () => {
    const wrong = frameProblems((frame) => (frame.scaled ? "scaled" : null));

    expect(wrong).toEqual([]);
  });

  it("size each frame's cropping box to the frame's full size until the frame loads", () => {
    const fullSize: Record<string, { width: string; height: string }> = {
      [FRAME_LABELS.Desktop]: { width: "1280px", height: "800px" },
      [FRAME_LABELS.Mobile]: { width: "390px", height: "844px" },
    };
    const wrong = frameProblems((frame) => {
      const expected = frame.label === null ? undefined : fullSize[frame.label];
      return expected !== undefined && JSON.stringify(frame.box) === JSON.stringify(expected)
        ? null
        : `cropping box ${JSON.stringify(frame.box)}`;
    });

    expect(wrong).toEqual([]);
  });

  it("cover every story file under src in the component list and the Component map", () => {
    const titles = [...modules.entries()]
      .filter(([, module]) => module !== undefined)
      .map(([title]) => title)
      .filter((title) => !title.startsWith("Render test/"));

    expect([...titles].sort()).toEqual([...COMPONENTS, COMPONENT_MAP].sort());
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
    for (const component of galleryTitles()) {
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

  it("leave the Controls panel on for every --all-states story, with args to edit", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const story = rendered.find(
        (candidate) => candidate.title === component && candidate.exportName === "AllStates",
      );
      if (!story) return [`${component}: no AllStates story`];
      return [
        ...(record(story.parameters.controls).disable === true
          ? [`${component}: controls off`]
          : []),
        ...(Object.keys(story.args).length > 0 ? [] : [`${component}: no args`]),
      ];
    });

    expect(wrong).toEqual([]);
  });

  it("keep the preview's a11y.test of error on every story", () => {
    expect(componentsNotRendered()).toEqual([]);
    const weakened = rendered.filter(
      (story) =>
        !story.title.startsWith("Render test/") && record(story.parameters.a11y).test !== "error",
    );

    expect(
      weakened.map((story) => `${label(story)}: ${String(record(story.parameters.a11y).test)}`),
    ).toEqual([]);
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

/**
 * What is wrong with the panels of every component's gallery at `presentation`, against panels
 * holding exactly the frames of `variants`, in order, each opening its state's story of that width.
 */
function switchProblems(
  presentation: Presentation,
  variants: ReadonlyArray<"Desktop" | "Mobile">,
): string[] {
  return galleries(presentation, COMPONENTS).flatMap(({ component, panels }) => {
    const thrown = shown.get(presentation)?.get(component)?.thrown;
    if (thrown !== undefined) return [`${component}: threw ${String(thrown)}`];
    if (panels.length === 0) return [`${component}: no AllStates panel`];
    return panels.flatMap((panel) => {
      const where = `${component} / ${panel.state}`;
      const labels = panel.frames.map((frame) => frame.label);
      const expected = variants.map((variant) => FRAME_LABELS[variant]);
      if (JSON.stringify(labels) !== JSON.stringify(expected))
        return [`${where}: frames ${JSON.stringify(labels)}`];
      return variants.flatMap((variant, index) => {
        const frame = panel.frames[index];
        const id = frameStoryId(frame?.src ?? null);
        return id !== null && id === panel.ids[variant]
          ? []
          : [`${where}: ${FRAME_LABELS[variant]} opens ${frame?.src}, not ${panel.ids[variant]}`];
      });
    });
  });
}

describe("each AllStates gallery under the presentation switch", () => {
  it("shows only each state's Desktop 1280 frame at desktop and with no presentation set", () => {
    expect({
      desktop: switchProblems("desktop", ["Desktop"]),
      unset: switchProblems("unset", ["Desktop"]),
    }).toEqual({ desktop: [], unset: [] });
  });

  it("shows only each state's Mobile 390 frame at mobile", () => {
    expect(switchProblems("mobile", ["Mobile"])).toEqual([]);
  });

  it("shows only each state's Desktop 1280 frame at a presentation the switch does not offer", () => {
    expect(switchProblems("tablet", ["Desktop"])).toEqual([]);
  });

  it("shows each state's Desktop 1280 then Mobile 390 frame in one flex-wrap element at both", () => {
    const unwrapped = galleries("both", COMPONENTS).flatMap(({ component, panels }) =>
      panels.filter((panel) => !panel.framesWrap).map((panel) => `${component} / ${panel.state}`),
    );

    expect({
      frames: switchProblems("both", ["Desktop", "Mobile"]),
      unwrapped,
    }).toEqual({ frames: [], unwrapped: [] });
  });

  it("lets each panel's row of frames scroll sideways within the panel", () => {
    const rows = galleries("both", COMPONENTS).flatMap(({ component, panels }) =>
      panels.map((panel) => ({
        where: `${component} / ${panel.state}`,
        scrolls: panel.framesScroll,
      })),
    );

    expect(rows).not.toEqual([]);
    expect(rows.filter((row) => !row.scrolls)).toEqual([]);
  });
});

/** The seven states of the clickable account's gallery, in its order. */
const ACCOUNT_GALLERY = ["Tokens", "Send", "Review", "Transfer", "Activity", "Bridge", "Settings"];

describe("the Catalog/Clickable UI entry", () => {
  const entry = () =>
    rendered.find((story) => story.title === CLICKABLE_UI && story.exportName === "AllStates");
  const playgroundId = () =>
    rendered.find((story) => story.title === CLICKABLE_UI && story.name === "Playground")?.id;
  const at = (presentation: Presentation) => shown.get(presentation)?.get(CLICKABLE_UI);

  /** What is wrong with the clickable account's frames at `presentation`, against `widths`. */
  function accountProblems(presentation: Presentation, widths: string[]): string[] {
    const story = entry();
    const account = at(presentation);
    if (!story || !account) return [`${CLICKABLE_UI}: no AllStates story`];
    if (account.thrown !== undefined) return [`threw ${String(account.thrown)}`];
    const expectedArgs = { account: story.args.account, screen: story.args.screen };
    return [
      ...(JSON.stringify(account.account.map((frame) => frame.styleWidth)) ===
      JSON.stringify(widths)
        ? []
        : [`frame widths ${JSON.stringify(account.account.map((frame) => frame.styleWidth))}`]),
      ...account.account.flatMap((frame) => [
        ...(frameStoryId(frame.src) === playgroundId() && playgroundId() !== undefined
          ? []
          : [`${frame.src} does not open ${playgroundId()}`]),
        ...(JSON.stringify(frameArgs(frame.src)) === JSON.stringify(expectedArgs)
          ? []
          : [`${frame.src} carries args ${JSON.stringify(frameArgs(frame.src))}`]),
      ]),
    ];
  }

  it("shows the clickable account as one 1280px frame of its Playground with the entry's args at desktop", () => {
    expect(accountProblems("desktop", ["1280px"])).toEqual([]);
  });

  it("shows the clickable account as one 390px frame of its Playground with the entry's args at mobile", () => {
    expect(accountProblems("mobile", ["390px"])).toEqual([]);
  });

  it("shows the clickable account as a 1280px then a 390px frame in one flex-wrap element at both", () => {
    expect(accountProblems("both", ["1280px", "390px"])).toEqual([]);
    expect(at("both")?.accountWrap).toBe(true);
  });

  it("puts the clickable account before the first state panel", () => {
    expect(
      (["desktop", "mobile", "both"] as const).map((presentation) => [
        presentation,
        at(presentation)?.accountFirst ?? false,
      ]),
    ).toEqual([
      ["desktop", true],
      ["mobile", true],
      ["both", true],
    ]);
  });

  it("keeps the gallery of the account's seven states below the clickable account, following the switch", () => {
    const labels = {
      desktop: [FRAME_LABELS.Desktop],
      mobile: [FRAME_LABELS.Mobile],
      both: [FRAME_LABELS.Desktop, FRAME_LABELS.Mobile],
    };
    const seen = (["desktop", "mobile", "both"] as const).map((presentation) => {
      const account = at(presentation);
      return {
        presentation,
        states: account?.panels.map((panel) => panel.state) ?? [],
        frames: (account?.panels ?? []).every(
          (panel) =>
            JSON.stringify(panel.frames.map((frame) => frame.label)) ===
            JSON.stringify(labels[presentation]),
        ),
        below: account?.accountFirst ?? false,
      };
    });

    expect(seen).toEqual(
      (["desktop", "mobile", "both"] as const).map((presentation) => ({
        presentation,
        states: ACCOUNT_GALLERY,
        frames: true,
        below: true,
      })),
    );
  });

  it("carries a changed screen arg into the clickable account frame's src", async () => {
    const module = modules.get(CLICKABLE_UI);
    expect(module, `${CLICKABLE_UI} story file`).toBeDefined();
    if (!module) return;
    const portable = (await load("@storybook/react-vite")) as PortableStories;
    const react = (await load("react")) as typeof import("react");
    const rtl = (await load("@testing-library/react")) as typeof import("@testing-library/react");
    const Story = portable.composeStories(module).AllStates as unknown as ComponentType<
      Record<string, unknown>
    > & { args: Record<string, unknown>; parameters: Record<string, unknown> };
    const options = record(record(record(module.Playground).argTypes).screen).options;
    const initial = Story.args.screen;
    const next = Array.isArray(options) ? options.find((option) => option !== initial) : undefined;
    expect(next, "another screen option").toBeDefined();
    const screens = () =>
      Array.from(document.body.querySelectorAll(`${CLICKABLE_ACCOUNT} iframe`)).map(
        (frame) => frameArgs(frame.getAttribute("src")).screen,
      );
    fakeNetwork(stubsOf(Story.parameters));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const view = rtl.render(react.createElement(Story, {}));
      await rtl.act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const before = screens();
      view.rerender(react.createElement(Story, { screen: next }));
      await rtl.act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect({ before, after: screens() }).toEqual({ before: [initial], after: [next] });
    } finally {
      rtl.cleanup();
      document.body.innerHTML = "";
      consoleError.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe("the Catalog/Component map story", () => {
  const map = () => rendered.filter((story) => story.title === COMPONENT_MAP);
  const allStatesId = (title: string) =>
    rendered.find((story) => story.title === title && story.exportName === "AllStates")?.id;
  /** The map's links to a story entry, by the href each component's `--all-states` entry takes. */
  const rows = () =>
    new Map(
      (map()[0]?.links ?? [])
        .filter((link) => link.href?.startsWith("./?path=/story/"))
        .map((link) => [link.href, link]),
    );

  it("lists one row per component outside Catalog/, naming its group and component and linking to its --all-states entry", () => {
    expect(map().length, `${COMPONENT_MAP} stories rendered`).toBe(1);
    const links = (map()[0]?.links ?? []).filter((link) =>
      link.href?.startsWith("./?path=/story/"),
    );
    const expected = MAPPED_COMPONENTS.map((title) => `./?path=/story/${allStatesId(title)}`);

    expect(links.map((link) => link.href).sort()).toEqual([...expected].sort());
    const wrong = MAPPED_COMPONENTS.flatMap((title) => {
      const link = rows().get(`./?path=/story/${allStatesId(title)}`);
      if (!link) return [`${title}: no row`];
      const [group, name] = title.split("/");
      return [
        ...(link.target === "_top" ? [] : [`${title}: target ${link.target}`]),
        ...[group, name].flatMap((part) =>
          link.row.includes(String(part)) ? [] : [`${title}: its row does not name ${part}`],
        ),
      ];
    });

    expect(wrong).toEqual([]);
  });

  it("names in each row the states of the component's Desktop stories", () => {
    expect(map().length, `${COMPONENT_MAP} stories rendered`).toBe(1);
    const wrong = MAPPED_COMPONENTS.flatMap((title) => {
      const states = [
        ...new Set(
          rendered
            .filter((story) => story.title === title)
            .flatMap((story) => {
              const match = /^(?!Walk: )(.+) · Desktop$/.exec(story.name);
              return match ? [match[1]] : [];
            }),
        ),
      ];
      const row = rows().get(`./?path=/story/${allStatesId(title)}`)?.row;
      if (row === undefined) return [`${title}: no row`];
      if (states.length === 0) return [`${title}: no Desktop story`];
      return states.flatMap((state) =>
        row.includes(String(state)) ? [] : [`${title}: its row does not name ${state}`],
      );
    });

    expect(wrong).toEqual([]);
  });

  it("mounts and logs no console.error", () => {
    expect(
      map().map((story) => ({
        completed: story.completed,
        thrown: story.thrown,
        uncaught: story.uncaught,
        drew: story.drawn > 0,
        errors: story.errors.map((call) => String(call[0])),
      })),
    ).toEqual([{ completed: true, thrown: undefined, uncaught: [], drew: true, errors: [] }]);
  });

  it("shows axe-core no WCAG 2.1 A or AA violation", () => {
    expect(axeLoaded, "axe-core resolves from apps/storybook").toBe(true);

    expect(
      map().map((story) => ({
        audited: story.audited,
        violations: story.violations,
        unexplained: story.unexplained,
      })),
    ).toEqual([{ audited: true, violations: [], unexplained: [] }]);
  });
});

/** React's `useId` values, which differ from one mount of a tree to the next. */
const REACT_ID = /[:«]r[0-9a-z]*[:»]/g;

/**
 * What a render shows: the live instance of an `--all-states` story, or the whole page of any
 * other story, with the portal layers the component's overlays render into and React ids blanked.
 */
function snapshot(scope: "live" | "page"): string {
  const layers = Array.from(document.body.querySelectorAll(PORTAL_LAYERS))
    .map((layer) => layer.outerHTML)
    .join("");
  const own =
    scope === "live"
      ? (document.body.querySelector(LIVE_INSTANCE)?.outerHTML ?? "")
      : document.body.innerHTML;
  return `${own}${scope === "live" ? layers : ""}`.replace(REACT_ID, ":id:");
}

/** Whether the live instance holds something of the component, in place or in a portal layer. */
function liveInstanceShown(): boolean {
  const live = document.body.querySelector(LIVE_INSTANCE);
  if (!live) return false;
  const portaled = Array.from(document.body.querySelectorAll(PORTAL_LAYERS)).some(
    (layer) => layer.children.length > 0,
  );
  return live.children.length > 0 || (live.textContent ?? "").trim() !== "" || portaled;
}

/**
 * The changes a user can make to `args` in the Controls panel, one arg at a time: another option
 * of an arg its argTypes list options for, the other boolean, a longer string, a larger number and
 * a shorter list. Functions, objects, addresses and URLs are left as they are.
 */
function argChanges(
  args: Record<string, unknown>,
  argTypes: Record<string, unknown>,
): Array<[string, unknown]> {
  const byOptions: Array<[string, unknown]> = [];
  const others: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(args)) {
    const options = record(argTypes[key]).options;
    if (Array.isArray(options) && options.some((option) => option !== value)) {
      byOptions.push([key, options.find((option) => option !== value)]);
    } else if (typeof value === "boolean") {
      others.push([key, !value]);
    } else if (typeof value === "string" && value !== "" && !/^(0x|https?:|data:)/.test(value)) {
      others.push([key, `${value} changed`]);
    } else if (typeof value === "number") {
      others.push([key, value + 1]);
    } else if (Array.isArray(value) && value.length > 1) {
      others.push([key, value.slice(0, -1)]);
    }
  }
  return [...byOptions, ...others];
}

type Change = {
  /** The page or the live instance before the change, after a render with the same args. */
  before: string;
  after: string;
  /** Whether the live instance still showed the component after the change. */
  shown: boolean;
  errors: number;
  thrown: unknown;
};

/**
 * Renders `Story` with its own args, renders it again with them, then once more with `arg` set to
 * `value`, in one root as the Controls panel does, and reads what changed.
 */
async function changeArg(
  Story: ComposedStory,
  scope: "live" | "page",
  arg: string,
  value: unknown,
): Promise<Change> {
  const react = (await load("react")) as typeof import("react");
  const rtl = (await load("@testing-library/react")) as typeof import("@testing-library/react");
  const Component = Story as unknown as ComponentType<Record<string, unknown>>;
  fakeNetwork(stubsOf(Story.parameters));
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const settle = () =>
    rtl.act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
    });
  const change: Change = { before: "", after: "", shown: false, errors: 0, thrown: undefined };
  try {
    const view = rtl.render(react.createElement(Component, {}));
    await settle();
    view.rerender(react.createElement(Component, {}));
    await settle();
    change.before = snapshot(scope);
    view.rerender(react.createElement(Component, { [arg]: value }));
    await settle();
    change.after = snapshot(scope);
    change.shown = scope === "live" ? liveInstanceShown() : true;
  } catch (error) {
    change.thrown = error;
  }
  change.errors = consoleError.mock.calls.length;
  rtl.cleanup();
  document.body.innerHTML = "";
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  return change;
}

describe("the --all-states story of each component", () => {
  /** Per component, the arg whose change the Playground shows, and whether the live instance follows it. */
  const follows: Array<{ component: string; arg?: string; problem?: string }> = [];

  beforeAll(async () => {
    const portable = (await load("@storybook/react-vite")) as PortableStories;
    for (const component of INLINE_LIVE_COMPONENTS) {
      const module = modules.get(component);
      if (!module) {
        follows.push({ component, problem: "no story file" });
        continue;
      }
      const stories = portable.composeStories(module);
      const { AllStates, Playground } = stories;
      if (!AllStates || !Playground) {
        follows.push({ component, problem: "no AllStates or no Playground story" });
        continue;
      }
      const argTypes = record(record(module.Playground).argTypes);
      let found: string | undefined;
      let problem: string | undefined;
      for (const [arg, value] of argChanges(record(Playground.args), argTypes)) {
        const shown = await changeArg(Playground, "page", arg, value);
        // A change the component rejects or that alters nothing on its first render proves nothing.
        if (shown.thrown !== undefined || shown.errors > 0 || shown.before === shown.after)
          continue;
        found = arg;
        const live = await changeArg(AllStates, "live", arg, value);
        if (live.thrown !== undefined) problem = `threw ${String(live.thrown)}`;
        else if (!live.shown) problem = `no live instance once ${arg} changed`;
        else if (live.before === live.after) problem = `the live instance ignores ${arg}`;
        break;
      }
      follows.push({ component, arg: found, problem });
    }
  }, 300_000);

  it("shows the gallery, then one live instance of the component, from top to bottom", () => {
    const wrong = INLINE_LIVE_COMPONENTS.flatMap((component) => {
      const story = rendered.find(
        (candidate) => candidate.title === component && candidate.exportName === "AllStates",
      );
      if (!story) return [`${component}: no AllStates story`];
      if (story.liveInstances !== 1) return [`${component}: ${story.liveInstances} live instances`];
      return story.liveAfterGallery
        ? []
        : [`${component}: the live instance is not below the gallery`];
    });

    expect(wrong).toEqual([]);
  });

  it("leaves no dialog open in its own document as it loads, for each modal Review", () => {
    const covering = MODAL_REVIEWS.flatMap((component) => {
      const story = rendered.find(
        (candidate) => candidate.title === component && candidate.exportName === "AllStates",
      );
      if (!story) return [`${component}: no AllStates story`];
      return story.openDialogs.map((dialog) => `${component}: ${dialog} is open`);
    });

    expect(covering).toEqual([]);
  });

  it("declares the args and argTypes of its Playground story", () => {
    const wrong = COMPONENTS.flatMap((component) => {
      const module = modules.get(component);
      const allStates = record(module?.AllStates);
      const playground = record(module?.Playground);
      if (!module?.AllStates || !module.Playground)
        return [`${component}: no AllStates or Playground`];
      return (["args", "argTypes"] as const).flatMap((field) =>
        JSON.stringify(allStates[field] ?? null) === JSON.stringify(playground[field] ?? null) &&
        (field === "argTypes" || allStates[field] !== undefined)
          ? []
          : [`${component}: ${field} differ from the Playground's`],
      );
    });

    expect(wrong).toEqual([]);
  });

  it("changes its live instance when an arg that changes the Playground changes", () => {
    expect(follows.map(({ component }) => component)).toEqual(INLINE_LIVE_COMPONENTS);
    // Components whose args show only once an overlay opens have no arg to compare on first render.
    expect(follows.filter(({ arg }) => arg !== undefined).length).toBeGreaterThan(0);

    expect(
      follows.flatMap(({ component, problem }) => (problem ? [`${component}: ${problem}`] : [])),
    ).toEqual([]);
  });
});
