import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { FLUENT_WITHDRAWAL_OP_ID } from "@fluent.xyz/connect/internal/bridge/withdrawal";
import { TransactionReviewScreen } from "@fluent.xyz/connect/internal/components/TransactionReviewScreen";
import type { FluentBatchOperationReview } from "@fluent.xyz/connect/internal/widget/batchOperation";

import {
  CONTRACT,
  COUNTERPARTY,
  EXTERNAL_WALLET_ACCOUNT,
  FLUENT_ID_ACCOUNT,
  track,
} from "../fixtures";
import { componentEntry, DESKTOP, MOBILE } from "../states";

const noop = () => {};

/** A mint that pays 0.01 ETH, then an approval: two calls, one with value. */
const calls = [
  { label: "Mint", to: CONTRACT, value: 10_000_000_000_000_000n, data: "0x1249c58b" },
  { label: "Approve", to: COUNTERPARTY, value: 0n, data: "0x095ea7b3" },
] as const;

/**
 * A Withdrawal's calls: an approval, then a call whose label says a whole sentence and writes
 * out the address paid on Ethereum.
 */
const withdrawalCalls = [
  { label: "Approve 10 USDnr", to: COUNTERPARTY, value: 0n, data: "0x095ea7b3" },
  {
    label: "Withdraw 10 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum as 5 USDC",
    to: CONTRACT,
    value: 0n,
    data: "0x3c48b0a2",
  },
] as const;

type ExampleCalls = typeof calls | typeof withdrawalCalls;

function operation(
  account: FluentBatchOperationReview["account"],
  reviewed: ExampleCalls,
): FluentBatchOperationReview {
  return {
    id: reviewed === calls ? undefined : FLUENT_WITHDRAWAL_OP_ID,
    reviewTitle: reviewed === calls ? "Mint a pass" : "Withdraw USDnr",
    calls: reviewed.map(({ label, to, value }) => ({ label, to, value })),
    encodedCalls: reviewed.map((call) => ({ ...call })),
    account,
  };
}

/** The Review in the drawer's width, as the account drawer shows it. */
function ExampleReview({
  appName = "Fluent Chess",
  account,
  reviewed = calls,
  onConfirm = noop,
  onCancel = noop,
}: {
  appName?: string;
  /** The Widget account signing; none before a Fluent ID's account is ready. */
  account?: FluentBatchOperationReview["account"];
  /** The calls under review. */
  reviewed?: ExampleCalls;
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <TransactionReviewScreen
        operation={operation(account, reviewed)}
        network="testnet"
        appName={appName}
        track={track}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </div>
  );
}

const states = {
  "Fluent ID": () => <ExampleReview account={FLUENT_ID_ACCOUNT} />,
  "External wallet": () => <ExampleReview account={EXTERNAL_WALLET_ACCOUNT} />,
  "No account yet": () => <ExampleReview account={undefined} />,
  Withdrawal: () => <ExampleReview account={FLUENT_ID_ACCOUNT} reviewed={withdrawalCalls} />,
};

const meta: Meta = {
  title: "Review/TransactionReviewScreen",
  tags: ["!dev"],
  parameters: {
    a11y: {
      config: {
        rules: [
          // The component wraps each call's row in a `div` inside the calls `dl`; reported for a fix in the package.
          { id: "definition-list", enabled: false },
          // The same wrapper leaves each call's `dt` and `dd` outside a direct `dl` child.
          { id: "dlitem", enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Playground: StoryObj<typeof ExampleReview> = {
  name: "Playground",
  args: { appName: "Fluent Chess", onConfirm: fn(), onCancel: fn() },
  render: (args) => <ExampleReview account={FLUENT_ID_ACCOUNT} {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Confirm and sign" }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
};
export const AllStates: Story = {
  name: "TransactionReviewScreen",
  tags: ["dev"],
  ...componentEntry(states, Playground),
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
export const NoAccountYetDesktop: Story = {
  name: "No account yet · Desktop",
  ...DESKTOP,
  render: states["No account yet"],
};
export const NoAccountYetMobile: Story = {
  name: "No account yet · Mobile",
  ...MOBILE,
  render: states["No account yet"],
};
export const WithdrawalDesktop: Story = {
  name: "Withdrawal · Desktop",
  ...DESKTOP,
  render: states.Withdrawal,
};
export const WithdrawalMobile: Story = {
  name: "Withdrawal · Mobile",
  ...MOBILE,
  render: states.Withdrawal,
};
