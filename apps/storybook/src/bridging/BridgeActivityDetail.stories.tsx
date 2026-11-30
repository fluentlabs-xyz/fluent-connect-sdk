import type { Meta, StoryObj } from "@storybook/react-vite";
import { BridgeActivityDetail } from "@fluent.xyz/connect/internal/bridge/BridgeActivityDetail";

import { EXTERNAL_WALLET, track } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";
import { ROW_USD, ROWS } from "./rows";

type Row = keyof typeof ROWS;

/** A bridge transfer's Activity page in the drawer's width. */
function ExampleDetail({ row = "Completed deposit" }: { row?: Row }) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <BridgeActivityDetail
        selection={{ row: ROWS[row], account: EXTERNAL_WALLET }}
        network="testnet"
        usd={ROW_USD[row]}
        track={track}
      />
    </div>
  );
}

const states = Object.fromEntries(
  (Object.keys(ROWS) as Row[]).map((row) => [row, () => <ExampleDetail row={row} />]),
) as Record<Row, () => React.JSX.Element>;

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

const meta: Meta = { title: "Bridging/BridgeActivityDetail", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "BridgeActivityDetail",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDetail> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { row: "Completed deposit" },
  argTypes: { row: { control: "select", options: Object.keys(ROWS) } },
  render: (args) => <ExampleDetail {...args} />,
};
export const CompletedDepositDesktop: Story = {
  name: "Completed deposit · Desktop",
  ...DESKTOP,
  render: states["Completed deposit"],
};
export const CompletedDepositMobile: Story = {
  name: "Completed deposit · Mobile",
  ...MOBILE,
  render: states["Completed deposit"],
};
export const PendingDepositDesktop: Story = {
  name: "Pending deposit · Desktop",
  ...DESKTOP,
  render: states["Pending deposit"],
};
export const PendingDepositMobile: Story = {
  name: "Pending deposit · Mobile",
  ...MOBILE,
  render: states["Pending deposit"],
};
export const ConfirmingDepositDesktop: Story = {
  name: "Confirming deposit · Desktop",
  ...DESKTOP,
  render: states["Confirming deposit"],
};
export const ConfirmingDepositMobile: Story = {
  name: "Confirming deposit · Mobile",
  ...MOBILE,
  render: states["Confirming deposit"],
};
export const FailedWithdrawalDesktop: Story = {
  parameters: FAILED,
  name: "Failed withdrawal · Desktop",
  ...DESKTOP,
  render: states["Failed withdrawal"],
};
export const FailedWithdrawalMobile: Story = {
  parameters: FAILED,
  name: "Failed withdrawal · Mobile",
  ...MOBILE,
  render: states["Failed withdrawal"],
};
