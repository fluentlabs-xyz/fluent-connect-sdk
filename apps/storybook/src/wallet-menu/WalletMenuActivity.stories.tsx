import type { Meta, StoryObj } from "@storybook/react-vite";
import { WalletMenuActivity } from "@fluent.xyz/connect/internal/components/WalletMenuActivity";
import type {
  FluentTransactionHistoryEntry,
  FluentTransactionMovementEntry,
} from "@fluent.xyz/connect/internal/core/transactionHistory";

import {
  COUNTERPARTY,
  EXTERNAL_WALLET,
  FLUENT_ID,
  hash,
  token,
  TOKENS,
  USD_PRICES_BY_IDENTITY,
} from "../fixtures";
import { type NetworkStub, withNetworkStubs } from "../networkStubs";
import {
  BRIDGE_HISTORY_FAILING_STUBS,
  BRIDGE_HISTORY_STUBS,
  SOURCE_RPC_STUBS,
} from "../serviceStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";
import { withWagmi } from "../wagmiStub";

/*
 * The list renders the Fluent ID's history it is given, and reads the connected External wallet's
 * bridge transfers itself, through wagmi, from the bridge indexer and the Hyperlane explorer.
 * Every story answers both itself, and the source chain's RPC the wallet asks, so none reaches a
 * service; the wallet is wagmi's `mock` connector.
 */

const noop = () => {};

const at = Date.parse("2026-09-25T10:05:00Z");

/** One token movement of the Fluent ID's history, confirmed, with the fixture counterparty. */
function movement(
  id: string,
  direction: FluentTransactionMovementEntry["direction"],
  symbol: string,
  amount: string,
): FluentTransactionMovementEntry {
  return {
    kind: "movement",
    id,
    status: "confirmed",
    timestamp: at,
    hash: hash(id),
    direction,
    tokenIdentity: token(symbol).identity,
    symbol,
    amount,
    counterparty: COUNTERPARTY,
  };
}

/** A Fluent ID's history: ETH received, USDnr sent, BLEND received. */
const ENTRIES: FluentTransactionHistoryEntry[] = [
  movement("a1", "received", "ETH", "0.05"),
  movement("b2", "sent", "USDnr", "40"),
  movement("c3", "received", "BLEND", "1200"),
];

/** The Activity panel of a Fluent ID with an External wallet beside it. */
function ExampleActivity({
  entries = ENTRIES,
  busy = false,
  error,
}: {
  /** The Fluent ID's history, newest first. */
  entries?: FluentTransactionHistoryEntry[];
  /** The history's first page is still loading. */
  busy?: boolean;
  /** Why the history could not be read. */
  error?: string;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <WalletMenuActivity
        network="testnet"
        fluent={{
          address: FLUENT_ID,
          entries,
          busy,
          loadingMore: false,
          hasMore: false,
          loadMore: noop,
          error: error ?? null,
        }}
        externalWalletAddress={EXTERNAL_WALLET}
        usdPrices={USD_PRICES_BY_IDENTITY}
        tokens={TOKENS}
        onOpenBridgeRow={noop}
        onOpenFluentEntry={noop}
      />
    </div>
  );
}

const states = {
  "Fluent ID": () => <ExampleActivity />,
  "With bridge transfers": () => <ExampleActivity />,
  Loading: () => <ExampleActivity entries={[]} busy />,
  "No activity": () => <ExampleActivity entries={[]} />,
  "History failed": () => <ExampleActivity entries={[]} error="FluentScan request failed: 503" />,
  "Bridge history failed": () => <ExampleActivity />,
};

const meta: Meta = {
  title: "Wallet menu/WalletMenuActivity",
  tags: ["!dev"],
  decorators: [withWagmi, withNetworkStubs],
  parameters: { stubs: [...SOURCE_RPC_STUBS, ...BRIDGE_HISTORY_STUBS] },
};
export default meta;
type Story = StoryObj;

/** The External wallet connected, its bridge history answered by `stubs`. */
const withWallet = (stubs: NetworkStub[]) => ({
  parameters: { externalWallet: true, stubs: [...SOURCE_RPC_STUBS, ...stubs] },
});

export const AllStates: Story = {
  name: "WalletMenuActivity",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleActivity> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { busy: false },
  render: (args) => <ExampleActivity {...args} />,
};
export const FluentIdDesktop: Story = {
  name: "Fluent ID · Desktop",
  ...DESKTOP,
  render: states["Fluent ID"],
};
export const FluentIdMobile: Story = {
  name: "Fluent ID · Mobile",
  ...MOBILE,
  render: states["Fluent ID"],
};
export const WithBridgeTransfersDesktop: Story = {
  name: "With bridge transfers · Desktop",
  ...DESKTOP,
  ...withWallet(BRIDGE_HISTORY_STUBS),
  render: states["With bridge transfers"],
};
export const WithBridgeTransfersMobile: Story = {
  name: "With bridge transfers · Mobile",
  ...MOBILE,
  ...withWallet(BRIDGE_HISTORY_STUBS),
  render: states["With bridge transfers"],
};
export const LoadingDesktop: Story = {
  name: "Loading · Desktop",
  ...DESKTOP,
  render: states.Loading,
};
export const LoadingMobile: Story = { name: "Loading · Mobile", ...MOBILE, render: states.Loading };
export const NoActivityDesktop: Story = {
  name: "No activity · Desktop",
  ...DESKTOP,
  render: states["No activity"],
};
export const NoActivityMobile: Story = {
  name: "No activity · Mobile",
  ...MOBILE,
  render: states["No activity"],
};
export const HistoryFailedDesktop: Story = {
  name: "History failed · Desktop",
  ...DESKTOP,
  render: states["History failed"],
};
export const HistoryFailedMobile: Story = {
  name: "History failed · Mobile",
  ...MOBILE,
  render: states["History failed"],
};
export const BridgeHistoryFailedDesktop: Story = {
  name: "Bridge history failed · Desktop",
  ...DESKTOP,
  ...withWallet(BRIDGE_HISTORY_FAILING_STUBS),
  render: states["Bridge history failed"],
};
export const BridgeHistoryFailedMobile: Story = {
  name: "Bridge history failed · Mobile",
  ...MOBILE,
  ...withWallet(BRIDGE_HISTORY_FAILING_STUBS),
  render: states["Bridge history failed"],
};
