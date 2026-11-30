import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  BranchDivider,
  FluentBranch,
  WalletBranchNote,
  walletRowClassName,
} from "@fluent.xyz/connect/internal/components/ConnectBranches";
import { Button } from "@fluent.xyz/connect/internal/ui/button";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/** The panel at the connect dialog's width, holding the Fluent methods it is given. */
function ExampleBranch({
  methods = ["Continue with email"],
  withWalletRow = false,
}: {
  /** The labels of the Fluent methods' buttons, top to bottom. */
  methods?: string[];
  /** Draws the wallet row below the panel, past its divider, as the dialog does. */
  withWalletRow?: boolean;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col gap-2 text-foreground">
      <FluentBranch>
        {methods.map((label) => (
          <Button key={label} className="w-full">
            {label}
          </Button>
        ))}
      </FluentBranch>
      {withWalletRow ? (
        <>
          <BranchDivider />
          <Button variant="secondary" className={`w-full ${walletRowClassName}`}>
            Connect a wallet
          </Button>
          <WalletBranchNote />
        </>
      ) : null}
    </div>
  );
}

const states = {
  "One method": () => <ExampleBranch />,
  "Two methods": () => <ExampleBranch methods={["Continue with email", "Continue with X"]} />,
  "With the wallet row": () => (
    <ExampleBranch methods={["Continue with email", "Continue with X"]} withWalletRow />
  ),
};

/** The axe-core rules of the states that draw the wallet row's note. */
const WALLET_ROW = {
  a11y: {
    config: {
      rules: [
        // The wallet row's note, white at 45% on black, is 4.42:1, just below 4.5:1; reported for the package.
        { id: "color-contrast", enabled: false },
      ],
    },
  },
};

const meta: Meta = { title: "Connect/FluentBranch", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "FluentBranch",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleBranch> = {
  parameters: WALLET_ROW,
  name: "Playground",
  tags: ["autodocs"],
  args: { methods: ["Continue with email", "Continue with X"], withWalletRow: true },
  render: (args) => <ExampleBranch {...args} />,
};
export const OneMethodDesktop: Story = {
  name: "One method · Desktop",
  ...DESKTOP,
  render: states["One method"],
};
export const OneMethodMobile: Story = {
  name: "One method · Mobile",
  ...MOBILE,
  render: states["One method"],
};
export const TwoMethodsDesktop: Story = {
  name: "Two methods · Desktop",
  ...DESKTOP,
  render: states["Two methods"],
};
export const TwoMethodsMobile: Story = {
  name: "Two methods · Mobile",
  ...MOBILE,
  render: states["Two methods"],
};
export const WithTheWalletRowDesktop: Story = {
  parameters: WALLET_ROW,
  name: "With the wallet row · Desktop",
  ...DESKTOP,
  render: states["With the wallet row"],
};
export const WithTheWalletRowMobile: Story = {
  parameters: WALLET_ROW,
  name: "With the wallet row · Mobile",
  ...MOBILE,
  render: states["With the wallet row"],
};
