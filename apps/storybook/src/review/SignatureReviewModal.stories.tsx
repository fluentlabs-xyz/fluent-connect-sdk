import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { SignatureReviewModal } from "@fluent.xyz/connect/internal/components/SignatureReviewModal";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import type { FluentSignatureReview } from "@fluent.xyz/connect/internal/widget/signRequest";

import {
  EXTERNAL_WALLET,
  EXTERNAL_WALLET_ACCOUNT,
  FLUENT_ID,
  FLUENT_ID_ACCOUNT,
} from "../fixtures";
import { componentEntry, DESKTOP, MOBILE } from "../states";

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

/**
 * A message Review whose origin and text the Controls panel edits, behind a button that opens it,
 * so the live instance does not cover the gallery until asked: the Review is modal. Confirming or
 * cancelling calls the story's spy, then closes it.
 */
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
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <SignatureReviewModal
        review={open ? { ...message, origin, message: text } : null}
        onConfirm={() => {
          onConfirm();
          setOpen(false);
        }}
        onCancel={() => {
          onCancel();
          setOpen(false);
        }}
      />
    </>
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

export const Playground: StoryObj<typeof ExampleReview> = {
  name: "Playground",
  args: { origin: ORIGIN, text: "Sign to log in.", onConfirm: fn(), onCancel: fn() },
  render: (args) => <ExampleReview {...args} />,
  play: async ({ args, userEvent }) => {
    // The Review portals into the widget's top layer, outside the story's canvas.
    const review = () => screen.queryByRole("dialog", { name: "Confirm Fluent signature" });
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
  name: "SignatureReviewModal",
  tags: ["dev"],
  ...componentEntry(states, Playground),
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
