import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  AMOUNT_INPUT_CLASS,
  AmountCard,
  getAmountFontStyle,
} from "@fluent.xyz/connect/internal/components/AmountForm";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/** The card as Send lays it out: the label, the figure's input, and a balance line under it. */
function ExampleAmountCard({
  label = "You send",
  amount = "",
  footer,
}: {
  label?: string;
  /** The figure typed into the input. */
  amount?: string;
  /** The line under the figure, such as the balance; none when empty. */
  footer?: string;
}) {
  return (
    <div className="w-full max-w-sm @container">
      <AmountCard
        label={label}
        footer={footer ? <span className="text-xs text-foreground/60">{footer}</span> : undefined}
      >
        <input
          aria-label="Amount"
          inputMode="decimal"
          placeholder="0"
          value={amount}
          readOnly
          className={AMOUNT_INPUT_CLASS}
          style={getAmountFontStyle(amount || "0")}
        />
      </AmountCard>
    </div>
  );
}

const states = {
  Empty: () => <ExampleAmountCard />,
  Typed: () => <ExampleAmountCard amount="25.5" footer="Balance: 120 USDnr" />,
  "Long figure": () => (
    <ExampleAmountCard amount="123456789.123456" footer="Balance: 3,400 BLEND" />
  ),
};

const meta: Meta = { title: "Tokens/AmountCard", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "AmountCard",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleAmountCard> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { label: "You send", amount: "25.5", footer: "Balance: 120 USDnr" },
  render: (args) => <ExampleAmountCard {...args} />,
};
export const EmptyDesktop: Story = { name: "Empty · Desktop", ...DESKTOP, render: states.Empty };
export const EmptyMobile: Story = { name: "Empty · Mobile", ...MOBILE, render: states.Empty };
export const TypedDesktop: Story = { name: "Typed · Desktop", ...DESKTOP, render: states.Typed };
export const TypedMobile: Story = { name: "Typed · Mobile", ...MOBILE, render: states.Typed };
export const LongFigureDesktop: Story = {
  name: "Long figure · Desktop",
  ...DESKTOP,
  render: states["Long figure"],
};
export const LongFigureMobile: Story = {
  name: "Long figure · Mobile",
  ...MOBILE,
  render: states["Long figure"],
};
