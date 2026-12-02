/**
 * @vitest-environment jsdom
 *
 * The Storybook preview fails a story's browser test on any axe-core violation, and its decorators
 * give a story the full viewport's height only in the story view mode: a story rendered inline in
 * the docs view mode is only as tall as its content. It declares the `presentation` global, the
 * switch the galleries and the clickable account follow, with a Desktop, Mobile and Both toolbar
 * starting at Desktop, and sorts the sidebar with `Catalog/` first, `Clickable UI` then
 * `Component map` at its top.
 */
import { render } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

type StoryFn = () => ReactElement;
type Decorator = (story: StoryFn, context: Record<string, unknown>) => ReactElement;

/** Tailwind utilities and inline styles that set a minimum height from the viewport's height. */
const VIEWPORT_MIN_HEIGHT_CLASS = /^min-h-(screen|dvh|svh|lvh|\[\d+(\.\d+)?[dsl]?vh\])$/;

/** The elements of `container` that hold a minimum height taken from the viewport. */
function viewportMinHeights(container: Element): Element[] {
  return Array.from(container.querySelectorAll("*")).filter(
    (element) =>
      Array.from(element.classList).some((name) => VIEWPORT_MIN_HEIGHT_CLASS.test(name)) ||
      /vh\b/.test((element as HTMLElement).style?.minHeight ?? ""),
  );
}

/** Renders a story through the preview's decorators, as Storybook does, in `viewMode`. */
async function renderInViewMode(viewMode: "story" | "docs") {
  const preview = record((await import("../.storybook/preview")).default);
  const raw = preview.decorators;
  const decorators = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Decorator[];
  const context = { viewMode, args: {}, argTypes: {}, globals: {}, parameters: {} };
  // The first decorator is the innermost, as Storybook applies them.
  const decorated = decorators.reduce<StoryFn>(
    (story, decorator) => () => decorator(story, context),
    () => createElement("p", null, "story"),
  );
  return render(createElement(() => decorated()));
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the preview", () => {
  it("fails a story on any axe-core violation", async () => {
    const preview = record((await import("../.storybook/preview")).default);
    expect(record(record(preview.parameters).a11y).test).toBe("error");
  });

  it("turns off no axe-core rule and no audit for every story", async () => {
    const preview = record((await import("../.storybook/preview")).default);
    const a11y = record(record(preview.parameters).a11y);
    const rules = record(a11y.config).rules;
    const disabled = (Array.isArray(rules) ? rules : [])
      .filter((rule) => record(rule).enabled === false)
      .map((rule) => record(rule).id);

    expect({ disable: a11y.disable ?? false, disabled }).toEqual({ disable: false, disabled: [] });
  });

  it("gives a story the viewport's height in the story view mode only", async () => {
    const story = await renderInViewMode("story");
    expect(story.getByText("story")).toBeTruthy();
    const inStory = viewportMinHeights(story.container).length;
    story.unmount();
    const docs = await renderInViewMode("docs");
    expect(docs.getByText("story")).toBeTruthy();
    const inDocs = viewportMinHeights(docs.container).length;

    expect({ inStory: inStory > 0, inDocs }).toEqual({ inStory: true, inDocs: 0 });
  });

  it("declares the presentation global with a Desktop, Mobile and Both toolbar, starting at Desktop", async () => {
    const preview = record((await import("../.storybook/preview")).default);
    const presentation = record(record(preview.globalTypes).presentation);
    const items = record(presentation.toolbar).items;

    expect({
      items: (Array.isArray(items) ? items : []).map((item) => ({
        value: record(item).value,
        title: record(item).title,
      })),
      initial: record(preview.initialGlobals).presentation,
    }).toEqual({
      items: [
        { value: "desktop", title: "Desktop" },
        { value: "mobile", title: "Mobile" },
        { value: "both", title: "Both" },
      ],
      initial: "desktop",
    });
  });

  it("sorts the sidebar with Catalog first, Clickable UI then Component map at its top", async () => {
    const preview = record((await import("../.storybook/preview")).default);
    const order = record(record(record(preview.parameters).options).storySort).order;

    expect((Array.isArray(order) ? order : []).slice(0, 2)).toEqual([
      "Catalog",
      ["Clickable UI", "Component map", "*"],
    ]);
  });
});
