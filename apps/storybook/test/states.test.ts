/**
 * @vitest-environment jsdom
 *
 * The crop of a gallery frame: `frameCrop` crops a frame's document to the elements its story
 * drew, or to its open dialogs while one is open, plus the preview decorator's 24 px margin, on
 * the left, the right and the bottom and never past the frame's edges; and `StateFrame`, rendered
 * through `StatePanels`, sizes its cropping box to that crop when its frame loads, shifts the
 * frame left by the crop's left edge, and measures again when the frame's document changes. The
 * clickable account's frames, drawn by the `Catalog/Clickable UI` entry through Storybook's portable
 * stories with the project annotations of `.storybook/preview.tsx`, keep their full size and their
 * place when they load, and carry the class that limits them to their panel's width.
 *
 * Fakes: the layout, each fixture element's `getBoundingClientRect` returning a fixed box, since
 * jsdom computes no layout; the frame's document, which jsdom does not load, given an `html` and a
 * `body` by the test before it dispatches `load` on the `iframe`.
 */
import { composeStory, setProjectAnnotations } from "@storybook/react-vite";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { type ComponentType, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import preview from "../.storybook/preview";
import * as AccountStories from "../src/catalog/Account.stories";
import { frameCrop, StatePanels } from "../src/states";

const DESKTOP_FRAME = { width: 1280, height: 800 };

type Box = [left: number, top: number, right: number, bottom: number];

/** Gives `element` the box from (`left`, `top`) to (`right`, `bottom`) in the frame's viewport. */
function place<T extends Element>(element: T, [left, top, right, bottom]: Box): T {
  const rect = {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
  element.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
  return element;
}

/** Crops `doc` as a `Desktop 1280` frame, once `states.tsx` is known to export `frameCrop`. */
function crop(doc: Document) {
  expect(frameCrop, "frameCrop exported by src/states.tsx").toBeTypeOf("function");
  return frameCrop(doc, DESKTOP_FRAME);
}

/** A document whose body holds a new element at each box, `role="dialog"` where marked. */
function fixture(...elements: Array<Box | { dialog: Box }>): Document {
  const doc = document.implementation.createHTMLDocument("frame");
  for (const element of elements) add(doc.body, element);
  return doc;
}

/** Appends to `parent` a new element at the box, with `role="dialog"` when marked a dialog. */
function add(parent: Element, element: Box | { dialog: Box }): Element {
  const child = parent.ownerDocument.createElement("div");
  if ("dialog" in element) child.setAttribute("role", "dialog");
  parent.appendChild(place(child, "dialog" in element ? element.dialog : element));
  return child;
}

const CARD: Box = [400, 24, 800, 300];

describe("frameCrop", () => {
  it("takes a frame's document and size and returns the crop's left edge, width and height", () => {
    expect(frameCrop, "frameCrop exported by src/states.tsx").toBeTypeOf("function");
    expect(frameCrop).toHaveLength(2);
    const result = frameCrop(fixture(CARD), DESKTOP_FRAME);

    expect(Object.keys(result).sort()).toEqual(["height", "left", "width"]);
    expect(Object.values(result).every((value) => typeof value === "number")).toBe(true);
  });

  it("crops to the story's elements plus the decorator's 24 px margin on the left, right and bottom", () => {
    expect(crop(fixture(CARD))).toEqual({ left: 376, width: 448, height: 324 });
    // The smallest left, the largest right and the largest bottom come from three elements.
    const doc = fixture(CARD, [100, 200, 300, 500]);
    add(doc.body.firstElementChild as Element, [500, 40, 900, 120]);

    expect(crop(doc)).toEqual({ left: 76, width: 848, height: 524 });
  });

  it("leaves out elements as wide or as tall as the frame and elements 1 px or less", () => {
    const doc = fixture(
      [0, 0, 1280, 800],
      [0, 0, 1280, 50],
      [-10, 600, 1290, 650],
      [0, 0, 30, 800],
      [-1, -1, 0, 0],
      [1100, 100, 1101, 200],
      [100, 700, 200, 701],
    );
    add(doc.body.firstElementChild as Element, CARD);

    expect(crop(doc)).toEqual({ left: 376, width: 448, height: 324 });
  });

  it("keeps an element as wide as the content area, which is narrower than the frame", () => {
    expect(crop(fixture([24, 24, 1256, 100]))).toEqual({ left: 0, width: 1280, height: 124 });
  });

  it("measures only the open dialog while one is open, leaving out the elements behind it", () => {
    const doc = fixture([24, 24, 180, 68], [0, 0, 1280, 800], { dialog: [860, 8, 1272, 792] });

    expect(crop(doc)).toEqual({ left: 836, width: 444, height: 800 });
  });

  it("counts no dialog 1 px wide or high or less as open", () => {
    const doc = fixture(
      CARD,
      { dialog: [0, 0, 0, 0] },
      { dialog: [0, 0, 1, 400] },
      { dialog: [0, 0, 400, 1] },
    );

    expect(crop(doc)).toEqual({ left: 376, width: 448, height: 324 });
  });

  it("measures the union of two open dialogs", () => {
    const doc = fixture(
      [24, 24, 180, 68],
      { dialog: [400, 100, 700, 400] },
      { dialog: [860, 8, 1272, 792] },
    );

    expect(crop(doc)).toEqual({ left: 376, width: 904, height: 800 });
  });

  it("stops the crop at the frame's left, right and bottom edges", () => {
    expect(crop(fixture([900, 8, 1272, 792]))).toEqual({ left: 876, width: 404, height: 800 });
    expect(crop(fixture([8, 8, 300, 200]))).toEqual({ left: 0, width: 324, height: 224 });
  });

  it("returns the full frame when nothing is left to measure", () => {
    expect(crop(fixture([0, 0, 1280, 800]))).toEqual({ left: 0, width: 1280, height: 800 });
    expect(crop(fixture())).toEqual({ left: 0, width: 1280, height: 800 });
  });
});

describe("a gallery frame", () => {
  afterEach(cleanup);

  /** Renders a one-state gallery and returns its `Desktop 1280` frame and that frame's cropping box. */
  function desktopFrame() {
    render(createElement(StatePanels, { title: "Test/Gallery", states: { Card: {} } }));
    const frame = screen.getByTitle("Desktop 1280") as HTMLIFrameElement;
    const box = frame.parentElement as HTMLElement;
    return { frame, box };
  }

  /** Gives the frame's document, which jsdom leaves empty, an `html` and a `body`. */
  function giveBody(frame: HTMLIFrameElement): HTMLElement {
    const doc = frame.contentDocument as Document;
    const html = doc.documentElement ?? doc.appendChild(doc.createElement("html"));
    return html.appendChild(doc.createElement("body"));
  }

  /** How far the frame's inline style moves it horizontally: a `margin-left` or a `translateX`. */
  function shift(frame: HTMLIFrameElement): number {
    if (frame.style.marginLeft) return Number.parseFloat(frame.style.marginLeft);
    const translate = /translateX\((-?[\d.]+)px\)/.exec(frame.style.transform);
    return translate ? Number(translate[1]) : 0;
  }

  const load = (frame: HTMLIFrameElement) =>
    act(() => {
      frame.dispatchEvent(new Event("load"));
    });

  it("sizes its cropping box to the crop when the frame loads", () => {
    const { frame, box } = desktopFrame();
    add(giveBody(frame), CARD);
    load(frame);

    expect([box.style.width, box.style.height]).toEqual(["448px", "324px"]);

    // Cropped within the Desktop frame's 1280 x 800: a panel at its right edge stops there.
    cleanup();
    const panel = desktopFrame();
    add(giveBody(panel.frame), [900, 8, 1272, 792]);
    load(panel.frame);

    expect([panel.box.style.width, panel.box.style.height]).toEqual(["404px", "800px"]);
  });

  it("keeps its cropping box at the frame's full size when the loaded document has no body", () => {
    const { frame, box } = desktopFrame();
    load(frame);

    expect([box.style.width, box.style.height]).toEqual(["1280px", "800px"]);
  });

  it("shifts the frame left by the crop's left edge when it loads", () => {
    const { frame } = desktopFrame();
    add(giveBody(frame), CARD);
    load(frame);

    expect(shift(frame)).toBe(-376);
  });

  it("measures again when the frame's document changes", async () => {
    const { frame, box } = desktopFrame();
    const body = giveBody(frame);
    const card = add(body, CARD);
    load(frame);
    await act(async () => {
      add(body, [400, 24, 1000, 300]);
    });

    await waitFor(() => expect(box.style.width).toBe("648px"));
    expect([box.style.height, shift(frame)]).toEqual(["324px", -376]);

    // An attribute change counts too: the card opening as a dialog leaves the other element out.
    await act(async () => {
      card.setAttribute("role", "dialog");
    });

    await waitFor(() => expect(box.style.width).toBe("448px"));
  });
});

describe("the clickable account's frames", () => {
  const TITLE = "Catalog/Clickable UI";
  const CLICKABLE_ACCOUNT = "[data-clickable-account]";
  /** The full size of each width's frame, by its inline width. */
  const FULL_SIZE: Record<string, [string, string]> = {
    "1280px": ["1280px", "800px"],
    "390px": ["390px", "844px"],
  };

  const { AllStates, default: meta } = AccountStories;
  let entry: ComponentType | undefined;

  beforeAll(() => {
    setProjectAnnotations(preview);
    if (meta.title !== TITLE) return;
    entry = composeStory(
      { ...AllStates, globals: { ...AllStates.globals, presentation: "both" } },
      meta,
    ) as unknown as ComponentType;
  });

  afterEach(cleanup);

  /**
   * Renders the entry at `both`, gives each clickable account frame a document holding one card,
   * which a gallery frame would crop to, and loads it.
   */
  function loadedFrames(): HTMLIFrameElement[] {
    expect(entry, `${TITLE} AllStates story`).toBeDefined();
    if (!entry) return [];
    render(createElement(entry));
    const frames = Array.from(
      document.body.querySelectorAll<HTMLIFrameElement>(`${CLICKABLE_ACCOUNT} iframe`),
    );
    for (const frame of frames) {
      const doc = frame.contentDocument as Document;
      const html = doc.documentElement ?? doc.appendChild(doc.createElement("html"));
      add(html.appendChild(doc.createElement("body")), CARD);
      act(() => {
        frame.dispatchEvent(new Event("load"));
      });
    }
    return frames;
  }

  /** The size a frame shows: its cropping box's inline size, else its own. */
  const shownSize = (frame: HTMLIFrameElement) => {
    const box = frame.parentElement as HTMLElement;
    return [box.style.width || frame.style.width, box.style.height || frame.style.height];
  };

  it("keeps each frame's full size after it loads, at Desktop and at Mobile", () => {
    const frames = loadedFrames();

    expect(frames.map((frame) => frame.style.width)).toEqual(["1280px", "390px"]);
    expect(frames.map(shownSize)).toEqual(frames.map((frame) => FULL_SIZE[frame.style.width]));
  });

  it("limits each frame to its panel's width, less the 2 px of its border", () => {
    const frames = loadedFrames();

    expect(frames.map((frame) => frame.classList.contains("max-w-[calc(100%-2px)]"))).toEqual([
      true,
      true,
    ]);
  });

  it("leaves each frame unshifted after it loads, with a margin-left of 0 and no translateX", () => {
    const frames = loadedFrames();

    expect(frames).toHaveLength(2);
    expect(
      frames.map((frame) => [
        Number.parseFloat(frame.style.marginLeft || "0"),
        frame.style.transform.includes("translateX"),
      ]),
    ).toEqual([
      [0, false],
      [0, false],
    ]);
  });
});
