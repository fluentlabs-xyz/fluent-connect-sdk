import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen } from "storybook/test";
import { SignatureReviewModal } from "@fluent.xyz/connect/internal/components/SignatureReviewModal";
import type { FluentSignatureReview } from "@fluent.xyz/connect/internal/widget/signRequest";

import {
  EXTERNAL_WALLET,
  EXTERNAL_WALLET_ACCOUNT,
  FLUENT_ID,
  FLUENT_ID_ACCOUNT,
} from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const noop = () => {};
const ORIGIN = "https://chess.example";

const message: Extract<FluentSignatureReview, { kind: "message" }> = {
  kind: "message",
  origin: ORIGIN,
  account: FLUENT_ID_ACCOUNT,
  address: FLUENT_ID,
  message: "Welcome to Fluent Chess.\n\nSign to log in. This costs nothing.\n\nNonce: 4f1c9a",
};

const typedData: FluentSignatureReview = {
  kind: "typedData",
  origin: ORIGIN,
  account: FLUENT_ID_ACCOUNT,
  address: FLUENT_ID,
  typedData: {
    domain: { name: "Fluent Chess", version: "1", chainId: 20994 },
    types: {
      Move: [
        { name: "game", type: "uint256" },
        { name: "move", type: "string" },
      ],
    },
    primaryType: "Move",
    message: { game: 42n, move: "e2e4" },
  },
};

const externalWallet: Extract<FluentSignatureReview, { kind: "message" }> = {
  ...message,
  account: EXTERNAL_WALLET_ACCOUNT,
  address: EXTERNAL_WALLET,
};

/** A message Review whose origin and text the Controls panel edits. */
function ExampleReview({
  origin = ORIGIN,
  text = "Sign to log in.",
  onConfirm = noop,
  onCancel = noop,
}: {
  /** The page asking for the signature. */
  origin?: string;
  /** The message to sign. */
  text?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  return (
    <SignatureReviewModal
      review={{ ...message, origin, message: text }}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

const states = {
  Message: () => <SignatureReviewModal review={message} onConfirm={noop} onCancel={noop} />,
  "Typed data": () => <SignatureReviewModal review={typedData} onConfirm={noop} onCancel={noop} />,
  "External wallet": () => (
    <SignatureReviewModal review={externalWallet} onConfirm={noop} onCancel={noop} />
  ),
};

const meta: Meta = { title: "Review/SignatureReviewModal", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "SignatureReviewModal",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleReview> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { origin: ORIGIN, text: "Sign to log in.", onConfirm: fn(), onCancel: fn() },
  render: (args) => <ExampleReview {...args} />,
  play: async ({ args, userEvent }) => {
    // The Review portals into the widget's top layer, outside the story's canvas.
    await userEvent.click(await screen.findByRole("button", { name: "Confirm and sign" }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};
export const MessageDesktop: Story = {
  name: "Message · Desktop",
  ...DESKTOP,
  render: states.Message,
};
export const MessageMobile: Story = { name: "Message · Mobile", ...MOBILE, render: states.Message };
export const TypedDataDesktop: Story = {
  name: "Typed data · Desktop",
  ...DESKTOP,
  render: states["Typed data"],
};
export const TypedDataMobile: Story = {
  name: "Typed data · Mobile",
  ...MOBILE,
  render: states["Typed data"],
};
export const ExternalWalletDesktop: Story = {
  name: "External wallet · Desktop",
  ...DESKTOP,
  render: states["External wallet"],
};
export const ExternalWalletMobile: Story = {
  name: "External wallet · Mobile",
  ...MOBILE,
  render: states["External wallet"],
};
