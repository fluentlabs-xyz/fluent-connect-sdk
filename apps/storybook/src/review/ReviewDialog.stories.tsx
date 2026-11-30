import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen } from "storybook/test";
import { ReviewDialog } from "@fluent.xyz/connect/internal/components/ReviewDialog";

import { FLUENT_ID } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const noop = () => {};

/** What a Review's body holds between the signing account and the footnote. */
function Body({ text }: { text: string }) {
  return (
    <div className="my-3 rounded-xl border border-[#49eded]/20 bg-[#49eded]/10 p-3 text-sm">
      {text}
    </div>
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

export const AllStates: Story = {
  name: "ReviewDialog",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ReviewDialog> = {
  name: "Playground",
  tags: ["autodocs"],
  args: {
    eyebrow: "Fluent signature review",
    title: "Sign message",
    ariaLabel: "Confirm Fluent signature",
    address: FLUENT_ID,
    footnote: "Confirming signs this request with your Fluent ID. Nothing is sent on chain.",
    onConfirm: fn(),
    onCancel: fn(),
  },
  render: (args) => (
    <ReviewDialog {...args}>
      <Body text="Welcome to the App. Sign to log in." />
    </ReviewDialog>
  ),
  play: async ({ args, userEvent }) => {
    // The Review portals into the widget's top layer, outside the story's canvas.
    await userEvent.click(await screen.findByRole("button", { name: "Confirm and sign" }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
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
