import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { HistoryRow } from "@fluent.xyz/connect/internal/bridge/BridgeHistory";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";
import { ROW_USD, ROWS } from "./rows";

type Row = keyof typeof ROWS;
const noop = () => {};

/** One row in the Activity list's frame: a list in the drawer's width. */
function ExampleRow({
  row = "Completed deposit",
  onOpen = noop,
}: {
  row?: Row;
  onOpen?: () => void;
}) {
  return (
    <ul className="dark flex w-full max-w-sm flex-col rounded-2xl bg-white/5 p-1 text-sm text-foreground">
      <HistoryRow row={ROWS[row]} usd={ROW_USD[row]} onOpen={onOpen} />
    </ul>
  );
}

const states = Object.fromEntries(
  (Object.keys(ROWS) as Row[]).map((row) => [
    row.replace(/ (deposit|withdrawal)$/, ""),
    () => <ExampleRow row={row} />,
  ]),
) as Record<"Completed" | "Pending" | "Confirming" | "Failed", () => React.JSX.Element>;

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

const meta: Meta = { title: "Bridging/HistoryRow", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "HistoryRow",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleRow> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { row: "Pending deposit", onOpen: fn() },
  argTypes: { row: { control: "select", options: Object.keys(ROWS) } },
  render: (args) => <ExampleRow {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button"));
    await expect(args.onOpen).toHaveBeenCalledOnce();
  },
};
export const CompletedDesktop: Story = {
  name: "Completed · Desktop",
  ...DESKTOP,
  render: states.Completed,
};
export const CompletedMobile: Story = {
  name: "Completed · Mobile",
  ...MOBILE,
  render: states.Completed,
};
export const PendingDesktop: Story = {
  name: "Pending · Desktop",
  ...DESKTOP,
  render: states.Pending,
};
export const PendingMobile: Story = { name: "Pending · Mobile", ...MOBILE, render: states.Pending };
export const ConfirmingDesktop: Story = {
  name: "Confirming · Desktop",
  ...DESKTOP,
  render: states.Confirming,
};
export const ConfirmingMobile: Story = {
  name: "Confirming · Mobile",
  ...MOBILE,
  render: states.Confirming,
};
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
