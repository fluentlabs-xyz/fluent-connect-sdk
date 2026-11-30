import type { Meta, StoryObj } from "@storybook/react-vite";
import { SentTransferDetail } from "@fluent.xyz/connect/internal/components/SentTransferDetail";
import type { FluentPendingTransfer } from "@fluent.xyz/connect/internal/widget/tokenTransfer";

import { COUNTERPARTY, FLUENT_ID, hash, priceOf, token, track } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const pending: FluentPendingTransfer = {
  id: "send-1",
  tokenIdentity: token("USDnr").identity,
  symbol: "USDnr",
  amount: "40",
  to: COUNTERPARTY,
  startedAt: Date.parse("2026-09-25T10:05:00Z"),
};

/** A Send's Transfer page in the drawer's width. */
function ExampleDetail({
  amount = "40",
  symbol = "USDnr",
  sent = false,
}: {
  /** The decimal amount sent. */
  amount?: string;
  symbol?: string;
  /** The transfer has its transaction hash: Confirmed instead of Pending. */
  sent?: boolean;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <SentTransferDetail
        transfer={{
          ...pending,
          tokenIdentity: token(symbol).identity,
          symbol,
          amount,
          hash: sent ? hash("5413") : undefined,
        }}
        account={FLUENT_ID}
        network="testnet"
        priceOf={priceOf}
        track={track}
      />
    </div>
  );
}

const states = {
  Pending: () => <ExampleDetail />,
  Confirmed: () => <ExampleDetail sent />,
};

const meta: Meta = { title: "Activity/SentTransferDetail", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "SentTransferDetail",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDetail> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { amount: "40", symbol: "USDnr", sent: true },
  argTypes: { symbol: { control: "select", options: ["ETH", "USDnr", "BLEND"] } },
  render: (args) => <ExampleDetail {...args} />,
};
export const PendingDesktop: Story = {
  name: "Pending · Desktop",
  ...DESKTOP,
  render: states.Pending,
};
export const PendingMobile: Story = { name: "Pending · Mobile", ...MOBILE, render: states.Pending };
export const ConfirmedDesktop: Story = {
  name: "Confirmed · Desktop",
  ...DESKTOP,
  render: states.Confirmed,
};
export const ConfirmedMobile: Story = {
  name: "Confirmed · Mobile",
  ...MOBILE,
  render: states.Confirmed,
};
