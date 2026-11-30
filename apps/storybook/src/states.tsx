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

/** How much smaller than its layout width a frame is drawn, the same for both so sizes compare. */
const SCALE = 0.5;

// The preview decorator's `p-6`: the crop keeps the same margin below the story as above it.
const MARGIN = 24;

/**
 * The bottom edge of what the story drew in a frame's document. Elements as tall as the frame are
 * left out: they are the decorators' full-height wrappers and an overlay's backdrop, not the story.
 */
function contentBottom(doc: Document): number {
  const frameHeight = doc.documentElement.clientHeight;
  let bottom = 0;
  for (const element of doc.body.querySelectorAll("*")) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0 && rect.height < frameHeight) bottom = Math.max(bottom, rect.bottom);
  }
  return bottom;
}

/**
 * One state's story at one width: an `iframe` laid out at the full width, so the component's
 * media queries follow the frame, drawn at `SCALE` and cropped to what the story drew.
 */
function StateFrame({ id, variant }: { id: string; variant: Variant }) {
  const { width, height } = FRAMES[variant];
  const label = `${variant} ${width}`;
  const [shown, setShown] = useState<number>(height);

  // The frame's document is same-origin; Storybook renders the story into it after `load`, and
  // overlays open and animate later still, so the crop follows its changes.
  const onLoad = (event: SyntheticEvent<HTMLIFrameElement>) => {
    const doc = event.currentTarget.contentDocument;
    if (!doc?.body) return;
    const measure = () => {
      const bottom = contentBottom(doc);
      setShown(bottom > 0 ? Math.min(height, bottom + MARGIN) : height);
    };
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
      <div
        className="overflow-hidden rounded-lg border border-border"
        style={{ width: width * SCALE, height: shown * SCALE }}
      >
        <iframe
          src={`iframe.html?id=${id}&viewMode=story`}
          title={label}
          onLoad={onLoad}
          style={{
            width: `${width}px`,
            height: `${height}px`,
            border: 0,
            transform: `scale(${SCALE})`,
            transformOrigin: "0 0",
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
 * and `· Mobile` stories carry, holding a frame of each of the two side by side.
 *
 * @param title - The story file's title, from the story context, which the state stories' ids
 * derive from.
 * @param states - The story file's states by name, the same record its state stories render.
 */
export function StatePanels({ title, states }: { title: string; states: Record<string, unknown> }) {
  return (
    <div className="flex flex-col gap-6">
      {Object.keys(states).map((state) => (
        <section
          key={state}
          data-state-panel={state}
          className="flex flex-col items-start gap-3 rounded-xl border border-border p-4"
        >
          <h2 className="text-xs font-medium text-muted-foreground">{state}</h2>
          <div className="flex flex-wrap items-start gap-4">
            {(Object.keys(FRAMES) as Variant[]).map((variant) => (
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
        <StatePanels title={context.title} states={states} />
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
