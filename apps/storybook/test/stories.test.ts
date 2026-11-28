/**
 * @vitest-environment jsdom
 *
 * Every story file under `apps/storybook`, found by a glob at run time, renders in jsdom through
 * Storybook's portable stories with the project annotations of `.storybook/preview.tsx`: it
 * mounts, logs no `console.error`, requests only what it stubs, sets the viewport its name
 * promises, and each primitive's `AllStates` story shows one panel per state holding an `iframe` of
 * that state's `· Desktop` story and one of its `· Mobile` story, with the Controls and Actions
 * panels turned off; each primitive's `Playground` story sets props through its `args`. jsdom
 * loads no iframe document, so the frames are read by their `src`, label and width, not their
 * content.
 *
 * Fakes: the network, a `fetch` and an `XMLHttpRequest` that answer only from the story's
 * `parameters.stubs` (`{ url, status?, body? }`, `url` matched as a prefix of the requested URL).
 */
import { existsSync, globSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ComponentType } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREVIEW = path.join(APP_DIR, ".storybook", "preview.tsx");
// Under `tmp/`, which git and Biome ignore, so the probe never reaches a commit.
const PROBE_DIR = path.join(APP_DIR, "tmp", "render-test");
const PROBE_TITLE = "Render test/Probe";
const PROBE_URL = "https://probe.invalid/answer";

/** The components of `packages/connect/src/components/ui/`, by their story titles. */
const PRIMITIVES = [
  "Button",
  "Dialog",
  "Drawer",
  "Field",
  "Label",
  "Select",
  "Separator",
  "Spinner",
  "Switch",
  "Tabs",
  "Toast",
  "Tooltip",
];

// Long enough for the timers and animations a render schedules to fire, so an error they raise
// counts against the story.
const SETTLE_MS = 1000;

const VIEWPORT_WIDTHS = { Desktop: "1280px", Mobile: "390px" } as const;
const FRAME_LABELS = { Desktop: "Desktop 1280", Mobile: "Mobile 390" } as const;

type Stub = { url: string; status?: number; body?: unknown };

type ComposedStory = ComponentType & {
  id: string;
  storyName: string;
  args: Record<string, unknown>;
  parameters: Record<string, unknown>;
};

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
};

const rendered: Rendered[] = [];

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

function stubsOf(parameters: Record<string, unknown>): Stub[] {
  const stubs = parameters.stubs;
  return Array.isArray(stubs) ? (stubs as Stub[]) : [];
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

  const fakeFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const stub = answer(url);
    if (!stub) throw new TypeError(`No stub answers ${url}`);
    return new Response(JSON.stringify(stub.body ?? null), {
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
    send() {
      const stub = answer(this.url);
      queueMicrotask(() => {
        this.readyState = 4;
        const event = new Event(stub ? "load" : "error");
        if (stub) {
          this.status = stub.status ?? 200;
          this.responseText = JSON.stringify(stub.body ?? null);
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

/** A story file the glob must find with no edit to this test: one story whose request is stubbed. */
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

/** Each primitive's AllStates panels, with the ids of the `· Desktop` and `· Mobile` story per state. */
function galleries() {
  return PRIMITIVES.map((component) => {
    const stories = rendered.filter((story) => story.title === `Primitives/${component}`);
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

/** The primitives with fewer rendered stories than an AllStates story and one Desktop and Mobile pair. */
const primitivesNotRendered = () =>
  PRIMITIVES.filter(
    (component) => rendered.filter((story) => story.title === `Primitives/${component}`).length < 3,
  );

describe("the stories under apps/storybook", () => {
  it("include an AllStates story for every primitive", () => {
    const missing = PRIMITIVES.filter(
      (component) =>
        !rendered.some(
          (story) => story.title === `Primitives/${component}` && story.exportName === "AllStates",
        ),
    );

    expect(missing).toEqual([]);
  });

  it("show in each AllStates one panel headed by each state of its Desktop stories, and no other", () => {
    const mismatches = PRIMITIVES.flatMap((component) => {
      const stories = rendered.filter((story) => story.title === `Primitives/${component}`);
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
    const failed = PRIMITIVES.flatMap((component) => {
      const title = `Primitives/${component}`;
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
    expect(primitivesNotRendered()).toEqual([]);
    const noisy = rendered.filter((story) => story.errors.length > 0);

    expect(noisy.map((story) => `${label(story)}: ${String(story.errors[0]?.[0])}`)).toEqual([]);
  });

  it("request only URLs their own stubs answer", () => {
    expect(primitivesNotRendered()).toEqual([]);
    const leaking = rendered.filter((story) => story.unanswered.length > 0);

    expect(leaking.map((story) => `${label(story)}: ${story.unanswered.join(", ")}`)).toEqual([]);
  });

  it("set a 1280 px viewport on every Desktop story and a 390 px one on every Mobile story", () => {
    const sized = rendered.filter((story) => / · (Desktop|Mobile)$/.test(story.name));
    for (const component of PRIMITIVES) {
      expect(
        sized.some((story) => story.title === `Primitives/${component}`),
        component,
      ).toBe(true);
    }
    const wrong = sized.filter((story) => {
      const variant = story.name.endsWith(" · Desktop") ? "Desktop" : "Mobile";
      return story.viewportWidth !== VIEWPORT_WIDTHS[variant];
    });

    expect(wrong.map((story) => `${label(story)}: ${story.viewportWidth}`)).toEqual([]);
  });

  it("give every primitive a Playground story whose args set at least one prop", () => {
    const missing = PRIMITIVES.flatMap((component) => {
      const playground = rendered.find(
        (story) => story.title === `Primitives/${component}` && story.name === "Playground",
      );
      if (!playground) return [`${component}: no Playground story`];
      return Object.keys(playground.args).length > 0
        ? []
        : [`${component}: Playground has no args`];
    });

    expect(missing).toEqual([]);
  });

  it("turn off the Controls and Actions panels on every AllStates gallery", () => {
    const wrong = PRIMITIVES.flatMap((component) => {
      const gallery = rendered.find(
        (story) => story.title === `Primitives/${component}` && story.exportName === "AllStates",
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

  it("render a story file written under the app after the test, with its stubbed request answered", () => {
    const probe = rendered.find((story) => story.title === PROBE_TITLE);

    expect(probe?.file).toBe(path.join("tmp", "render-test", "Probe.stories.tsx"));
    expect(probe?.text).toBe("probe answered 203");
  });
});
