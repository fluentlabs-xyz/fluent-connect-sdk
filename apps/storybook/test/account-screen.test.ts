/**
 * @vitest-environment jsdom
 *
 * The `Screens/Account` story file, read through Storybook's portable stories with the project
 * annotations of `.storybook/preview.tsx`: its seven state stories keep `play` undefined, its
 * `Playground` takes an `account` and a `screen` arg with their options, each walk of
 * `test/account-walks.ts` is the `play` of a `Walk: <walk> · Desktop` and `· Mobile` pair that
 * starts where the walk says, its `--all-states` story is `componentEntry(states, Playground)` and
 * shows the seven state panels above a live instance that follows the `screen` and `account` args,
 * and every story mounts and completes its render with the account drawer open, keeps the
 * preview's `a11y.test` of `"error"`, requests nothing from a Privy host and reaches Privy's hooks
 * only under the Privy stub.
 *
 * Fakes: the network, a `fetch` that answers only from the story's `parameters.stubs`
 * (`{ url, status?, body? }`, `url` matched as a prefix, `body` sent as JSON or, when it is a
 * function, called with `{ url, body }` and its return value sent) and an `XMLHttpRequest` that
 * answers nothing; both record every URL requested. A spy on the widget's Privy seam,
 * `widget/privyAdapter`, records each call of its hooks and passes it on unchanged.
 */
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { composeStories, type composeStory, setProjectAnnotations } from "@storybook/react-vite";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { formatAddress } from "@fluent.xyz/connect/internal/utils/formatAddress";

import preview from "../.storybook/preview";
import { FLUENT_ID } from "../src/fixtures";
import { withPrivyStub } from "../src/privyStub";
import { ACCOUNT_KINDS, ACCOUNT_STATES, ACCOUNT_WALKS } from "./account-walks";

/** The hooks of the widget's Privy seam called since the list was last emptied. */
const privyCalls = vi.hoisted(() => [] as string[]);

vi.mock("@fluent.xyz/connect/internal/widget/privyAdapter", async (importOriginal) => {
  const seam = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(seam).map(([key, value]) => [
      key,
      typeof value === "function" && key.startsWith("use")
        ? (...args: unknown[]) => {
            privyCalls.push(key);
            return (value as (...params: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  );
});

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TITLE = "Screens/Account";
const DRAWER = '[role="dialog"][aria-label="Connected account"]';
const PAGE_TITLE = '[data-slot="drawer-title"]';
const ACCOUNT_ACTIONS = '[aria-label="Account actions"]';
const VARIANTS = ["Desktop", "Mobile"] as const;

/** The header title each state's page shows; `null` for the wallet menu's two panels. */
const PAGE_TITLES: Record<(typeof ACCOUNT_STATES)[number], string | null> = {
  Tokens: null,
  Send: "Send",
  Review: "Confirm transaction",
  Transfer: "Transfer",
  Activity: null,
  Bridge: "Bridge",
  Settings: "Settings",
};

type StoryModule = Parameters<typeof composeStories>[0];
type Composed = ReturnType<typeof composeStory> & {
  id: string;
  play?: unknown;
};
type Raw = {
  name?: string;
  play?: unknown;
  render?: unknown;
  args?: Record<string, unknown>;
  argTypes?: Record<string, { options?: unknown }>;
  tags?: string[];
  decorators?: unknown[];
  parameters?: Record<string, unknown>;
};
type Stub = { url: string; status?: number; body?: unknown };
type Story = { exportName: string; raw: Raw; composed: Composed };

let meta: Raw | undefined;
let source = "";
let stories: Story[] = [];

/** What each story did as it rendered, by story name. */
type Rendered = {
  /** The render returned and its effects settled. */
  completed: boolean;
  thrown?: unknown;
  /** Errors and rejections no code caught while it rendered. */
  uncaught: unknown[];
  drawerOpen: boolean;
  requested: string[];
  /** The hooks of the Privy seam it called. */
  privy: string[];
};
const rendered = new Map<string, Rendered>();

/** The story named `name`, or `undefined`. */
const named = (name: string) => stories.find((story) => story.raw.name === name);

/** The `Screens/Account` story module, found by its meta's title, as the render test finds files. */
async function accountModule(): Promise<{ file: string; module: StoryModule } | undefined> {
  const files = globSync("src/**/*.stories.tsx", { cwd: APP_DIR }).map((file) =>
    path.join(APP_DIR, file),
  );
  for (const file of files) {
    const module = (await import(/* @vite-ignore */ file)) as StoryModule;
    if ((module.default as { title?: string }).title === TITLE) return { file, module };
  }
  return undefined;
}

/** Answers `fetch` from `stubs` and refuses an `XMLHttpRequest`, recording every URL requested. */
function fakeNetwork(stubs: Stub[], requested: string[]) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requested.push(url);
    const stub = stubs.find((candidate) => url.startsWith(candidate.url));
    if (!stub) throw new TypeError(`unstubbed request: ${url}`);
    const text = typeof init?.body === "string" ? init.body : undefined;
    const body =
      typeof stub.body === "function"
        ? await stub.body({ url, body: text ? JSON.parse(text) : undefined })
        : stub.body;
    return new Response(JSON.stringify(body ?? {}), {
      status: stub.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal(
    "XMLHttpRequest",
    class extends EventTarget {
      open(_method: string, url: string | URL) {
        requested.push(String(url));
      }
      setRequestHeader() {}
      abort() {}
      send() {
        this.dispatchEvent(new Event("error"));
      }
    },
  );
}

/** Renders `story`, with `args` over its own, and lets its effects and stubbed reads settle. */
async function show(story: Composed, args: Record<string, unknown> = {}): Promise<string[]> {
  const requested: string[] = [];
  fakeNetwork(((story.parameters as { stubs?: Stub[] }).stubs ?? []) as Stub[], requested);
  render(createElement(story, args));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return requested;
}

function reset() {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
}

beforeAll(async () => {
  setProjectAnnotations(preview);
  const found = await accountModule();
  if (!found) return;
  const { file, module } = found;
  source = readFileSync(file, "utf8");
  meta = module.default as Raw;
  const composed = composeStories(module) as Record<string, Composed>;
  stories = Object.entries(module)
    .filter(([key]) => key !== "default" && key !== "__namedExportsOrder")
    .map(([exportName, raw]) => ({
      exportName,
      raw: raw as Raw,
      composed: composed[exportName] as Composed,
    }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const story of stories) {
    const uncaught: unknown[] = [];
    const onError = (event: ErrorEvent) => uncaught.push(event.error ?? event.message);
    const onRejection = (event: PromiseRejectionEvent) => uncaught.push(event.reason);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    privyCalls.length = 0;
    let requested: string[] = [];
    let thrown: unknown;
    let completed = false;
    try {
      requested = await show(story.composed);
      completed = true;
    } catch (error) {
      thrown = error;
    }
    rendered.set(String(story.raw.name), {
      completed,
      thrown,
      uncaught,
      drawerOpen: document.body.querySelector(DRAWER) !== null,
      requested,
      privy: [...privyCalls],
    });
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    reset();
  }
  vi.restoreAllMocks();
}, 180_000);

afterEach(reset);

describe("Screens/Account", () => {
  it("has the seven state stories at Desktop and Mobile, each leaving play undefined", () => {
    const states = stories.filter(
      ({ raw }) =>
        !String(raw.name).startsWith("Walk: ") && / · (Desktop|Mobile)$/.test(String(raw.name)),
    );

    expect(states.map(({ raw }) => raw.name).sort()).toEqual(
      ACCOUNT_STATES.flatMap((state) => VARIANTS.map((variant) => `${state} · ${variant}`)).sort(),
    );
    expect(meta?.play).toBeUndefined();
    expect(
      states
        .filter(({ raw, composed }) => raw.play !== undefined || composed.play !== undefined)
        .map(({ raw }) => raw.name),
    ).toEqual([]);
  });

  it("gives its Playground the args account and screen", () => {
    const args = named("Playground")?.raw.args;

    expect(Object.keys(args ?? {})).toEqual(expect.arrayContaining(["account", "screen"]));
  });

  it("offers the two accounts and the seven screens as the Playground's options", () => {
    const argTypes = named("Playground")?.raw.argTypes;

    expect(argTypes?.account?.options).toEqual([...ACCOUNT_KINDS]);
    expect(argTypes?.screen?.options).toEqual([...ACCOUNT_STATES]);
  });

  it("plays each walk in a Desktop and Mobile pair that starts where the walk starts", () => {
    const playground = named("Playground")?.raw;
    const wrong = Object.entries(ACCOUNT_WALKS).flatMap(([walk, { from, args, play }]) =>
      VARIANTS.flatMap((variant) => {
        const name = `Walk: ${walk} · ${variant}`;
        const story = named(name)?.raw;
        if (!story) return [`${name}: no story`];
        const start = from === "Playground" ? playground : named(`${from} · ${variant}`)?.raw;
        return [
          ...(story.play === play ? [] : [`${name}: plays another function`]),
          ...(story.tags?.includes("dev") ? [`${name}: tagged dev`] : []),
          ...(start && story.render === start.render ? [] : [`${name}: does not render ${from}`]),
          ...Object.entries(args ?? {}).flatMap(([key, value]) =>
            story.args?.[key] === value ? [] : [`${name}: ${key} is not ${String(value)}`],
          ),
        ];
      }),
    );
    const unbound = stories
      .map(({ raw }) => String(raw.name))
      .filter((name) => name.startsWith("Walk: "))
      .filter((name) => !(name.replace(/^Walk: (.+) · (Desktop|Mobile)$/, "$1") in ACCOUNT_WALKS));

    expect(stories.length).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
    expect(unbound).toEqual([]);
  });

  it("shows the seven state panels in order, each framing its two stories, above the live instance", async () => {
    const allStates = stories.find(({ composed }) => composed.id.endsWith("--all-states"));
    expect(allStates?.raw.name).toBe("Account");
    if (!allStates) return;
    await show(allStates.composed);

    const panels = Array.from(document.body.querySelectorAll("[data-state-panel]"));
    const live = document.body.querySelector("[data-live-instance]");
    expect(panels.map((panel) => panel.getAttribute("data-state-panel"))).toEqual([
      ...ACCOUNT_STATES,
    ]);
    expect(live).not.toBeNull();
    for (const panel of panels) {
      const state = panel.getAttribute("data-state-panel");
      expect(named(`${state} · Desktop`), `${state} · Desktop`).toBeDefined();
      expect(named(`${state} · Mobile`), `${state} · Mobile`).toBeDefined();
      expect(panel.querySelector("h2")?.textContent, String(state)).toBe(state);
      expect(
        Array.from(panel.querySelectorAll("figcaption")).map(
          (caption) => caption.querySelector("span")?.textContent,
        ),
        String(state),
      ).toEqual(["Desktop 1280", "Mobile 390"]);
      const frames = Array.from(panel.querySelectorAll("iframe")).map((frame) => [
        frame.title,
        frame.getAttribute("src"),
      ]);
      expect(frames, String(state)).toEqual([
        [
          "Desktop 1280",
          `iframe.html?id=${named(`${state} · Desktop`)?.composed.id}&viewMode=story`,
        ],
        ["Mobile 390", `iframe.html?id=${named(`${state} · Mobile`)?.composed.id}&viewMode=story`],
      ]);
      expect(
        live && panel.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING,
        String(state),
      ).toBeTruthy();
    }
  });

  it.each([...ACCOUNT_STATES])(
    "shows the %s screen in the live instance when the screen arg names it",
    async (state) => {
      const allStates = stories.find(({ composed }) => composed.id.endsWith("--all-states"));
      expect(allStates).toBeDefined();
      if (!allStates) return;
      await show(allStates.composed, { screen: state });

      const drawer = document.body.querySelector(DRAWER);
      expect(drawer).not.toBeNull();
      expect(drawer?.querySelector(PAGE_TITLE)?.textContent ?? null).toBe(PAGE_TITLES[state]);
      if (state === "Tokens" || state === "Activity") {
        const tab = Array.from(drawer?.querySelectorAll('[role="tab"]') ?? []).find(
          (candidate) => candidate.textContent === state,
        );
        expect(tab?.getAttribute("aria-selected")).toBe("true");
      }
    },
  );

  it("builds its --all-states story with componentEntry from its states and its Playground", () => {
    const allStates = stories.find(({ composed }) => composed.id.endsWith("--all-states"))?.raw;
    const playground = named("Playground")?.raw;

    expect(source).toMatch(/import \{[^}]*\bcomponentEntry\b[^}]*\} from "\.\.\/states";/);
    expect(source).toMatch(
      /export const AllStates\b[^=]*=\s*\{[^}]*\.\.\.componentEntry\(states, Playground\),?\s*\};/,
    );
    expect(allStates?.args).toEqual(playground?.args);
    expect(allStates?.argTypes).toEqual(playground?.argTypes);
    expect(
      (allStates?.parameters?.controls as { disable?: boolean } | undefined)?.disable,
    ).not.toBe(true);
  });

  it.each([
    ["Fluent ID", FLUENT_ID],
    ["Fluent ID with External wallet", FLUENT_ID],
  ] as const)(
    "shows the address of %s in the live instance's account header when the account arg names it",
    async (account, address) => {
      const allStates = stories.find(({ composed }) => composed.id.endsWith("--all-states"));
      expect(allStates).toBeDefined();
      if (!allStates) return;
      await show(allStates.composed, { account, screen: "Tokens" });

      expect(document.body.querySelector(`${DRAWER} ${ACCOUNT_ACTIONS}`)?.textContent).toContain(
        formatAddress(address),
      );
    },
  );

  it("mounts every story and completes its render with no uncaught error", () => {
    const failed = stories.flatMap(({ raw }) => {
      const name = String(raw.name);
      const story = rendered.get(name);
      if (!story) return [`${name}: not rendered`];
      return story.completed && story.thrown === undefined && story.uncaught.length === 0
        ? []
        : [`${name}: ${String(story.thrown ?? story.uncaught[0] ?? "did not complete")}`];
    });

    expect(stories.length).toBeGreaterThan(0);
    expect(failed).toEqual([]);
  });

  it("keeps the preview's a11y.test of error on every story", () => {
    const weakened = stories
      .filter(
        ({ composed }) =>
          (composed.parameters as { a11y?: { test?: unknown } }).a11y?.test !== "error",
      )
      .map(({ raw }) => raw.name);

    expect(stories.length).toBeGreaterThan(0);
    expect(weakened).toEqual([]);
  });

  it("calls the hooks of the Privy seam only in stories under the Privy stub", () => {
    const stubbed = (raw: Raw) =>
      [...(meta?.decorators ?? []), ...(raw.decorators ?? [])].includes(withPrivyStub);
    const bypassing = stories.flatMap(({ raw }) => {
      const calls = rendered.get(String(raw.name))?.privy ?? [];
      return calls.length > 0 && !stubbed(raw) ? [`${raw.name}: ${calls.join(", ")}`] : [];
    });

    expect(rendered.size).toBeGreaterThan(0);
    expect(bypassing).toEqual([]);
  });

  it("draws the account drawer open in every story", () => {
    const closed = stories
      .map(({ raw }) => String(raw.name))
      .filter((name) => !rendered.get(name)?.drawerOpen);

    expect(stories.length).toBeGreaterThan(0);
    expect(closed).toEqual([]);
  });

  it("requests nothing from a host ending in privy.io in any story", () => {
    const onPrivy = (url: string) => {
      try {
        return new URL(url).hostname.endsWith("privy.io");
      } catch {
        return false;
      }
    };
    const reaching = [...rendered].flatMap(([name, { requested }]) =>
      requested.filter(onPrivy).map((url) => `${name}: ${url}`),
    );

    expect(rendered.size).toBeGreaterThan(0);
    expect(reaching).toEqual([]);
  });
});
