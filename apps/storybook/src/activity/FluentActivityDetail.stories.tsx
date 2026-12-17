import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  type FluentActivitySelection,
  FluentActivityDetail,
} from "@fluent.xyz/connect/internal/components/FluentActivityDetail";
import type { FluentTransactionMovementEntry } from "@fluent.xyz/connect/internal/core/transactionHistory";
import type { FluentWidgetNetwork } from "@fluent.xyz/connect/internal/core/network";

import { CONTRACT, COUNTERPARTY, FLUENT_ID, hash, priceOf, token, track } from "../fixtures";
import { componentEntry, DESKTOP, MOBILE } from "../states";

const at = Date.parse("2026-09-25T10:05:00Z");

function movement(
  id: string,
  direction: FluentTransactionMovementEntry["direction"],
  symbol: string,
  amount: string,
  counterparty: `0x${string}` = COUNTERPARTY,
): FluentTransactionMovementEntry {
  return {
    kind: "movement",
    id,
    status: "confirmed",
    timestamp: at,
    hash: hash("8c8d"),
    direction,
    tokenIdentity: token(symbol).identity,
    symbol,
    amount,
    counterparty,
  };
}

const selections = {
  Received: { entry: movement("r", "received", "ETH", "0.001"), account: FLUENT_ID },
  Sent: {
    entry: {
      kind: "operation",
      id: "s",
      status: "confirmed",
      timestamp: at,
      hash: hash("7a7b"),
      transactionHash: hash("8c8d"),
      movements: [
        // Paid to the address the ERC-20 paymaster charges gas to, which makes it the Fee row.
        movement("s-fee", "sent", "USDnr", "0.0006", "0x766362585c175D0f2983D8D193252E4a05Cd8077"),
        movement("s-send", "sent", "USDnr", "40"),
      ],
    },
    account: FLUENT_ID,
  },
  Swap: {
    entry: {
      kind: "operation",
      id: "w",
      status: "confirmed",
      timestamp: at,
      hash: hash("c3d4"),
      transactionHash: hash("e5f6"),
      movements: [
        movement("w-paid", "sent", "BLEND", "1", CONTRACT),
        movement("w-received", "received", "USDnr", "250", CONTRACT),
      ],
    },
    account: FLUENT_ID,
  },
  Failed: {
    entry: { ...movement("f", "sent", "USDnr", "40"), status: "failed" },
    account: FLUENT_ID,
  },
  "Operation that moved nothing": {
    entry: {
      kind: "operation",
      id: "o",
      status: "confirmed",
      timestamp: at,
      hash: hash("5e77"),
      transactionHash: hash("5e78"),
      movements: [],
    },
    account: FLUENT_ID,
  },
} satisfies Record<string, FluentActivitySelection>;

/** The Activity page in the drawer's width. */
function ExampleDetail({
  selection = selections.Sent,
  network = "testnet",
}: {
  selection?: FluentActivitySelection;
  network?: FluentWidgetNetwork;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <FluentActivityDetail
        selection={selection}
        network={network}
        priceOf={priceOf}
        track={track}
      />
    </div>
  );
}

const states = {
  Received: () => <ExampleDetail selection={selections.Received} />,
  Sent: () => <ExampleDetail selection={selections.Sent} />,
  Swap: () => <ExampleDetail selection={selections.Swap} />,
  Failed: () => <ExampleDetail selection={selections.Failed} />,
  "Operation that moved nothing": () => (
    <ExampleDetail selection={selections["Operation that moved nothing"]} />
  ),
};

/** The axe-core rules of a failed transfer's states, whose struck-through USD value is dimmed. */
const FAILED = {
  a11y: {
    config: {
      rules: [
        // The struck-through USD value of a failed transfer is dimmed to half opacity by design, below 4.5:1; reported for the package.
        { id: "color-contrast", enabled: false },
      ],
    },
  },
};

const meta: Meta = { title: "Activity/FluentActivityDetail", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const Playground: StoryObj<typeof ExampleDetail> = {
  name: "Playground",
  args: { network: "testnet" },
  argTypes: { network: { control: "radio", options: ["testnet", "mainnet"] } },
  render: (args) => <ExampleDetail {...args} />,
};
export const AllStates: Story = {
  name: "FluentActivityDetail",
  tags: ["dev"],
  ...componentEntry(states, Playground),
};
export const ReceivedDesktop: Story = {
  name: "Received · Desktop",
  ...DESKTOP,
  render: states.Received,
};
export const ReceivedMobile: Story = {
  name: "Received · Mobile",
  ...MOBILE,
  render: states.Received,
};
export const SentDesktop: Story = { name: "Sent · Desktop", ...DESKTOP, render: states.Sent };
export const SentMobile: Story = { name: "Sent · Mobile", ...MOBILE, render: states.Sent };
export const SwapDesktop: Story = { name: "Swap · Desktop", ...DESKTOP, render: states.Swap };
export const SwapMobile: Story = { name: "Swap · Mobile", ...MOBILE, render: states.Swap };
export const FailedDesktop: Story = {
  parameters: FAILED,
  name: "Failed · Desktop",
  ...DESKTOP,
  render: states.Failed,
};
export const FailedMobile: Story = {
  parameters: FAILED,
  name: "Failed · Mobile",
  ...MOBILE,
  render: states.Failed,
};
export const OperationThatMovedNothingDesktop: Story = {
  name: "Operation that moved nothing · Desktop",
  ...DESKTOP,
  render: states["Operation that moved nothing"],
};
export const OperationThatMovedNothingMobile: Story = {
  name: "Operation that moved nothing · Mobile",
  ...MOBILE,
  render: states["Operation that moved nothing"],
};
