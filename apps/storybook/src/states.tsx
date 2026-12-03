import type { StoryObj } from "@storybook/react-vite";
import { type SyntheticEvent, useState } from "react";
import { toId } from "storybook/internal/csf";

/** The story fields that show a state at the Desktop width, 1280 px. */
export const DESKTOP = { globals: { viewport: { value: "desktop", isRotated: false } } };

/** The story fields that show a state at the Mobile width, 390 px. */
export const MOBILE = { globals: { viewport: { value: "mobile", isRotated: false } } };

/** The size each frame lays its story out at, the viewports of `.storybook/preview.tsx`. */
const FRAMES = {
  Desktop: { width: 1280, height: 800 },
  Mobile: { width: 390, height: 844 },
} as const;

type Variant = keyof typeof FRAMES;

/**
 * Returns the widths the preview's `presentation` global shows, in order: Desktop and Mobile at
 * `both`, Mobile at `mobile`, and Desktop at `desktop`, unset or any value a hand-edited URL sets.
 */
function variantsOf(presentation: unknown): Variant[] {
  if (presentation === "both") return ["Desktop", "Mobile"];
  return presentation === "mobile" ? ["Mobile"] : ["Desktop"];
}

// The preview decorator's `p-6`: the crop keeps that margin beside and below the story too.
const MARGIN = 24;

/** The part of a frame's layout a gallery shows, in px: from `left`, `width` wide and `height` tall. */
type Crop = { left: number; width: number; height: number };

/**
 * Returns the part of a frame's document its story drew, plus the preview decorator's 24 px margin
 * on the left, the right and the bottom, within the frame's edges. The top is kept from 0, so the
 * decorator's margin stays above the story.
 *
 * While the document holds an open dialog, an element with `role="dialog"` wider and taller than
 * 1 px, only the open dialogs are measured, so the page behind an open drawer is not shown.
 * Otherwise every element of the body is, but for those as wide or as tall as the frame (the
 * decorators' full-size wrappers, an overlay's backdrop) and those 1 px wide or high or less (a
 * visually hidden label). With nothing left to measure, it returns the full frame.
 *
 * @param doc - The frame's document, same-origin and loaded, with a body.
 * @param frame - The size the frame lays its story out at.
 */
export function frameCrop(doc: Document, frame: { width: number; height: number }): Crop {
  const boxes = Array.from(doc.body.querySelectorAll("*"), (element) => ({
    dialog: element.getAttribute("role") === "dialog",
    rect: element.getBoundingClientRect(),
  })).filter(({ rect }) => rect.width > 1 && rect.height > 1);
  const dialogs = boxes.filter(({ dialog }) => dialog);
  const measured =
    dialogs.length > 0
      ? dialogs
      : boxes.filter(({ rect }) => rect.width < frame.width && rect.height < frame.height);
  if (measured.length === 0) return { left: 0, width: frame.width, height: frame.height };
  const left = Math.max(0, Math.min(...measured.map(({ rect }) => rect.left)) - MARGIN);
  const right = Math.min(frame.width, Math.max(...measured.map(({ rect }) => rect.right)) + MARGIN);
  const bottom = Math.min(
    frame.height,
    Math.max(...measured.map(({ rect }) => rect.bottom)) + MARGIN,
  );
  return { left, width: right - left, height: bottom };
}

/**
 * One state's story at one width: an `iframe` laid out at the full width, so the component's
 * media queries follow the frame, drawn at 1:1 and cropped to what the story drew. The browser
 * loads it only as it scrolls near the window.
 */
function StateFrame({ id, variant }: { id: string; variant: Variant }) {
  const frame = FRAMES[variant];
  const label = `${variant} ${frame.width}`;
  const [crop, setCrop] = useState<Crop>({ left: 0, width: frame.width, height: frame.height });

  // The frame's document is same-origin; Storybook renders the story into it after `load`, and
  // overlays open and animate later still, so the crop follows its changes.
  const onLoad = (event: SyntheticEvent<HTMLIFrameElement>) => {
    const doc = event.currentTarget.contentDocument;
    if (!doc?.body) return;
    const measure = () => setCrop(frameCrop(doc, frame));
    new MutationObserver(measure).observe(doc.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    doc.addEventListener("animationend", measure);
    doc.addEventListener("transitionend", measure);
    measure();
  };

  return (
    <figure className="m-0 flex flex-col gap-2">
      {/* `box-content`: the border sits outside the crop, so the crop shows every pixel it keeps. */}
      <div
        className="box-content overflow-hidden rounded-lg border border-border"
        style={{ width: crop.width, height: crop.height }}
      >
        <iframe
          src={`iframe.html?id=${id}&viewMode=story`}
          title={label}
          loading="lazy"
          onLoad={onLoad}
          style={{
            width: `${frame.width}px`,
            height: `${frame.height}px`,
            border: 0,
            marginLeft: -crop.left,
          }}
        />
      </div>
      <figcaption className="flex gap-3 text-xs text-muted-foreground">
        <span>{label}</span>
        <a href={`./?path=/story/${id}`} target="_top" className="underline">
          Open
        </a>
      </figcaption>
    </figure>
  );
}

/**
 * The body of an `AllStates` story: one panel per state, headed by the state name its `· Desktop`
 * and `· Mobile` stories carry, holding the frame of each width `presentation` shows, side by side.
 * Where a frame is wider than its panel, as each Desktop one can be until it loads, the panel's row
 * of frames scrolls sideways and the page does not.
 *
 * @param title - What the state stories' ids start with: the story file's component id, from the
 * story context, which is its meta's `id` when it sets one and its title otherwise.
 * @param states - The story file's states by name, the same record its state stories render.
 * @param presentation - The preview's `presentation` global; Desktop alone when unset.
 */
export function StatePanels({
  title,
  states,
  presentation,
}: {
  title: string;
  states: Record<string, unknown>;
  presentation?: unknown;
}) {
  return (
    <div className="flex flex-col gap-6">
      {Object.keys(states).map((state) => (
        <section
          key={state}
          data-state-panel={state}
          className="flex flex-col items-start gap-3 rounded-xl border border-border p-4"
        >
          <h2 className="text-xs font-medium text-muted-foreground">{state}</h2>
          <div className="flex max-w-full flex-wrap items-start gap-4 overflow-x-auto">
            {variantsOf(presentation).map((variant) => (
              <StateFrame key={variant} id={toId(title, `${state} ${variant}`)} variant={variant} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** The fields of a file's `Playground` story that its component entry takes over. */
type Playground = {
  args?: unknown;
  argTypes?: unknown;
  parameters?: StoryObj["parameters"];
  render?: unknown;
};

/**
 * The body of a component's `AllStates` story, its one sidebar entry: the gallery of `states`,
 * then a live instance of the component drawn by the file's `Playground` story. The entry takes
 * the `Playground`'s args, argTypes and parameters, so the Controls panel lists its props and
 * edits the live instance.
 *
 * The story file spreads it after its literal `name` and `tags: ["dev"]`, which Storybook reads
 * from the source, and below its `Playground`, which must exist when this runs.
 *
 * @param states - The story file's states by name, the same record its state stories render.
 * @param playground - The story file's `Playground` story.
 */
export function componentEntry(states: Record<string, unknown>, playground: Playground): StoryObj {
  const render = playground.render as StoryObj["render"];
  return {
    args: playground.args as StoryObj["args"],
    argTypes: playground.argTypes as StoryObj["argTypes"],
    parameters: playground.parameters,
    render: (args, context) => (
      <div className="flex flex-col gap-6">
        <StatePanels
          title={context.componentId}
          states={states}
          presentation={context.globals.presentation}
        />
        <section
          data-live-instance=""
          className="flex flex-col items-start gap-3 rounded-xl border border-border p-4"
        >
          <h2 className="text-xs font-medium text-muted-foreground">Playground</h2>
          {render?.(args, context)}
        </section>
      </div>
    ),
  };
}

/**
 * The clickable account: the file's `Playground` story in an `iframe` per width `presentation`
 * shows, opened with `args` in its `src`, so a person clicks through the whole account at that
 * width. Unlike a gallery frame it is not cropped, since the drawer it holds opens and closes. In a
 * panel narrower than the frame, the frame takes the panel's width and the account is laid out to
 * it, so the drawer at its right edge stays in view; below 768 px that is the mobile layout.
 */
function ClickableAccount({
  id,
  args,
  presentation,
}: {
  id: string;
  args: Record<string, unknown>;
  presentation: unknown;
}) {
  // Storybook reads `key:value` pairs joined by `;` from a story URL's `args` parameter.
  const argsParam = Object.entries(args)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([key, value]) => `${key}:${encodeURIComponent(value)}`)
    .join(";");
  return (
    <section
      data-clickable-account=""
      className="flex flex-col items-start gap-3 rounded-xl border border-border p-4"
    >
      <h2 className="text-xs font-medium text-muted-foreground">Clickable account</h2>
      <div className="flex flex-wrap items-start gap-4">
        {variantsOf(presentation).map((variant) => {
          const frame = FRAMES[variant];
          return (
            <iframe
              key={variant}
              src={`iframe.html?id=${id}&viewMode=story&args=${argsParam}`}
              title={`Clickable account, ${variant} ${frame.width}`}
              // `box-content`: the border sits outside the frame, so the story gets its full size;
              // the limit leaves room for the border's 2 px.
              className="box-content max-w-[calc(100%-2px)] rounded-lg border border-border"
              style={{ width: `${frame.width}px`, height: `${frame.height}px` }}
            />
          );
        })}
      </div>
    </section>
  );
}

/**
 * Returns the body of the clickable account's `AllStates` story, its one sidebar entry: the account
 * in frames of the file's `Playground` story at the widths the preview's `presentation` global
 * shows, opened with the entry's args, then the gallery of `states`. The entry takes the
 * `Playground`'s args, argTypes and parameters, so the Controls panel changes the frames' args.
 *
 * The story file spreads it after its literal `name` and `tags: ["dev"]`, which Storybook reads
 * from the source, and below its `Playground`, which must exist when this runs.
 *
 * @param states - The story file's states by name, the same record its state stories render.
 * @param playground - The story file's `Playground` story.
 */
export function clickableEntry(states: Record<string, unknown>, playground: Playground): StoryObj {
  return {
    args: playground.args as StoryObj["args"],
    argTypes: playground.argTypes as StoryObj["argTypes"],
    parameters: playground.parameters,
    render: (args, context) => (
      <div className="flex flex-col gap-6">
        <ClickableAccount
          id={toId(context.componentId, "Playground")}
          args={args}
          presentation={context.globals.presentation}
        />
        <StatePanels
          title={context.componentId}
          states={states}
          presentation={context.globals.presentation}
        />
      </div>
    ),
  };
}
