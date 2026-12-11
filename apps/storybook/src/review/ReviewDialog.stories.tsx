import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { ReviewDialog } from "@fluent.xyz/connect/internal/components/ReviewDialog";
import { Button } from "@fluent.xyz/connect/internal/ui/button";

import { FLUENT_ID } from "../fixtures";
import { componentEntry, DESKTOP, MOBILE } from "../states";

const noop = () => {};

/** What a Review's body holds between the signing account and the footnote. */
function Body({ text }: { text: string }) {
  return (
    <div className="my-3 rounded-xl border border-[#49eded]/20 bg-[#49eded]/10 p-3 text-sm">
      {text}
    </div>
  );
}

/**
 * A button that opens the Review, so the live instance does not cover the gallery until asked:
 * the Review is modal. Confirming or cancelling calls the story's spy, then closes it.
 */
function PlaygroundReview({
  onConfirm,
  onCancel,
  ...props
}: Omit<ComponentProps<typeof ReviewDialog>, "children">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      {open ? (
        <ReviewDialog
          {...props}
          onConfirm={(event) => {
            onConfirm(event);
            setOpen(false);
          }}
          onCancel={() => {
            onCancel();
            setOpen(false);
          }}
        >
          <Body text="Welcome to the App. Sign to log in." />
        </ReviewDialog>
      ) : null}
    </>
  );
}

const states = {
  "With address": () => (
    <ReviewDialog
      eyebrow="Fluent signature review"
      title="Sign message"
      ariaLabel="Confirm Fluent signature"
      address={FLUENT_ID}
      footnote="Confirming signs this request with your Fluent ID. Nothing is sent on chain."
      onConfirm={noop}
      onCancel={noop}
    >
      <Body text="Welcome to the App. Sign to log in." />
    </ReviewDialog>
  ),
  "Without address": () => (
    <ReviewDialog
      eyebrow="Fluent signature review"
      title="Sign message"
      ariaLabel="Confirm Fluent signature"
      footnote="Confirming signs this request with your Fluent ID. Nothing is sent on chain."
      onConfirm={noop}
      onCancel={noop}
    >
      <Body text="Welcome to the App. Sign to log in." />
    </ReviewDialog>
  ),
};

const meta: Meta = { title: "Review/ReviewDialog", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const Playground: StoryObj<typeof PlaygroundReview> = {
  name: "Playground",
  args: {
    eyebrow: "Fluent signature review",
    title: "Sign message",
    ariaLabel: "Confirm Fluent signature",
    address: FLUENT_ID,
    footnote: "Confirming signs this request with your Fluent ID. Nothing is sent on chain.",
    onConfirm: fn(),
    onCancel: fn(),
  },
  render: (args) => <PlaygroundReview {...args} />,
  play: async ({ args, userEvent }) => {
    // The Review portals into the widget's top layer, outside the story's canvas.
    const review = () => screen.queryByRole("dialog", { name: args.ariaLabel });
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(review()).not.toBeInTheDocument());
    await expect(args.onCancel).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm and sign" }));
    await waitFor(() => expect(review()).not.toBeInTheDocument());
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};
export const AllStates: Story = {
  name: "ReviewDialog",
  tags: ["dev"],
  ...componentEntry(states, Playground),
};
export const WithAddressDesktop: Story = {
  name: "With address · Desktop",
  ...DESKTOP,
  render: states["With address"],
};
export const WithAddressMobile: Story = {
  name: "With address · Mobile",
  ...MOBILE,
  render: states["With address"],
};
export const WithoutAddressDesktop: Story = {
  name: "Without address · Desktop",
  ...DESKTOP,
  render: states["Without address"],
};
export const WithoutAddressMobile: Story = {
  name: "Without address · Mobile",
  ...MOBILE,
  render: states["Without address"],
};
