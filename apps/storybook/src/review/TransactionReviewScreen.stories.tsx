import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { TransactionReviewScreen } from "@fluent.xyz/connect/internal/components/TransactionReviewScreen";
import type { FluentBatchOperationReview } from "@fluent.xyz/connect/internal/widget/batchOperation";

import {
  CONTRACT,
  COUNTERPARTY,
  EXTERNAL_WALLET_ACCOUNT,
  FLUENT_ID_ACCOUNT,
  track,
} from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const noop = () => {};

/** A mint that pays 0.01 ETH, then an approval: two calls, one with value. */
const calls = [
  { label: "Mint", to: CONTRACT, value: 10_000_000_000_000_000n, data: "0x1249c58b" },
  { label: "Approve", to: COUNTERPARTY, value: 0n, data: "0x095ea7b3" },
] as const;

function operation(account: FluentBatchOperationReview["account"]): FluentBatchOperationReview {
  return {
    reviewTitle: "Mint a pass",
    calls: calls.map(({ label, to, value }) => ({ label, to, value })),
    encodedCalls: calls.map((call) => ({ ...call })),
    account,
  };
}

/** The Review in the drawer's width, as the account drawer shows it. */
function ExampleReview({
  appName = "Fluent Chess",
  account,
  onConfirm = noop,
  onCancel = noop,
}: {
  appName?: string;
  /** The Widget account signing; none before a Fluent ID's account is ready. */
  account?: FluentBatchOperationReview["account"];
  onConfirm?: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <TransactionReviewScreen
        operation={operation(account)}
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

export const AllStates: Story = {
  name: "TransactionReviewScreen",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleReview> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { appName: "Fluent Chess", onConfirm: fn(), onCancel: fn() },
  render: (args) => <ExampleReview account={FLUENT_ID_ACCOUNT} {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Confirm and sign" }));
    await expect(args.onConfirm).toHaveBeenCalledOnce();
  },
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
