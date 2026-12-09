/**
 * @vitest-environment jsdom
 *
 * The `Playground` stories of `Review/ReviewDialog` and `Review/SignatureReviewModal`, read through
 * Storybook's portable stories with the project annotations of `.storybook/preview.tsx`: each
 * renders its modal closed beside a button named `Open`; `Open` opens it, and `Cancel`, the
 * modal's `Close` control and `Confirm and sign` each close it again, calling the story's
 * `onCancel` or `onConfirm` spy once per press. Each `Playground`'s own `play` opens and cancels,
 * then opens and confirms, so after it ran no dialog is open and each spy was called once.
 *
 * Fakes: none; the Review portals into the preview's top layer, as in the browser, and the play
 * gets the `userEvent` of `storybook/test`, which the browser runtime puts in its context.
 */
import { composeStory, setProjectAnnotations } from "@storybook/react-vite";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { userEvent } from "storybook/test";
import { afterEach, beforeAll, describe, expect, it, type Mock } from "vitest";

import preview from "../.storybook/preview";
import * as ReviewDialogStories from "../src/review/ReviewDialog.stories";
import * as SignatureReviewModalStories from "../src/review/SignatureReviewModal.stories";

type Composed = ReturnType<typeof composeStory> & {
  args: Record<string, unknown>;
  run: (context?: Record<string, unknown>) => Promise<void>;
};

const FILES = {
  "Review/ReviewDialog": ReviewDialogStories,
  "Review/SignatureReviewModal": SignatureReviewModalStories,
} as const;

/**
 * The dialogs open in the document: every element with role `dialog` or `alertdialog`, a native
 * `<dialog>` only while it is open, since the preview's top layer is a native `<dialog>` that
 * stays in the document closed while nothing is shown in it.
 */
const openDialogs = () =>
  Array.from(
    document.body.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog:not([role])'),
  ).filter((element) => !(element instanceof HTMLDialogElement) || element.open);

function playground(title: keyof typeof FILES): Composed {
  const { Playground, default: meta } = FILES[title];
  return composeStory(
    Playground as Parameters<typeof composeStory>[0],
    meta,
  ) as unknown as Composed;
}

function spy(story: Composed, name: "onConfirm" | "onCancel"): Mock {
  return story.args[name] as Mock;
}

beforeAll(() => {
  setProjectAnnotations(preview);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe.each(Object.keys(FILES) as Array<keyof typeof FILES>)("the %s Playground", (title) => {
  it("renders its modal closed, beside a button named Open", async () => {
    const story = playground(title);
    render(createElement(story));
    await act(async () => {});

    expect(screen.queryByRole("button", { name: "Open" })).not.toBeNull();
    expect(openDialogs()).toEqual([]);
  });

  it("opens on Open, and closes on Cancel, Close and Confirm, calling each spy once per press", async () => {
    const story = playground(title);
    const onCancel = spy(story, "onCancel");
    const onConfirm = spy(story, "onConfirm");
    onCancel.mockClear();
    onConfirm.mockClear();
    render(createElement(story));
    await act(async () => {});
    const open = screen.queryByRole("button", { name: "Open" });
    expect(open).not.toBeNull();

    fireEvent.click(open as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(openDialogs()).toEqual([]));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(openDialogs()).toEqual([]));
    expect(onCancel).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm and sign" }));
    await waitFor(() => expect(openDialogs()).toEqual([]));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("plays Open, Cancel, Open and Confirm, leaving no dialog open and each spy called once", async () => {
    const story = playground(title);
    const onCancel = spy(story, "onCancel");
    const onConfirm = spy(story, "onConfirm");
    onCancel.mockClear();
    onConfirm.mockClear();

    // jsdom has no Storybook runtime to set the context's `userEvent`; the browser's is this one.
    await story.run({ userEvent: userEvent.setup() });

    expect(openDialogs()).toEqual([]);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
