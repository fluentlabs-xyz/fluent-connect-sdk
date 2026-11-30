import type { Meta, StoryObj } from "@storybook/react-vite";
import { type DepositStep, DepositSteps } from "@fluent.xyz/connect/internal/bridge/DepositSteps";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

function steps(
  bridge: DepositStep["status"],
  swap: DepositStep["status"],
): readonly [DepositStep, DepositStep] {
  return [
    { title: "Bridge to Fluent", caption: "ETH lands on your Fluent account.", status: bridge },
    {
      title: "Swap to USDnr",
      caption: "Your Fluent account swaps the ETH it received for USDnr.",
      status: swap,
    },
  ];
}

/** The stepper in the drawer's width. */
function Frame({ children }: { children: React.ReactNode }) {
  return <div className="dark flex w-full max-w-sm flex-col text-foreground">{children}</div>;
}

const states = {
  "Nothing signed": () => (
    <Frame>
      <DepositSteps
        headline="Deposit ETH, receive USDnr"
        description="The bridge runs first; the swap is a second confirmation once it lands."
        steps={steps("active", "waiting")}
      />
    </Frame>
  ),
  Bridging: () => (
    <Frame>
      <DepositSteps
        headline="Bridging to Fluent"
        description="The swap to USDnr runs once the deposit has landed."
        steps={steps("active", "waiting")}
        busy
      />
    </Frame>
  ),
  "Swap is next": () => (
    <Frame>
      <DepositSteps
        headline="Bridge done — the swap is left"
        description="What landed is ETH; the swap turns it into USDnr."
        steps={steps("done", "active")}
      />
    </Frame>
  ),
  Done: () => (
    <Frame>
      <DepositSteps
        headline="Deposit complete"
        description="You deposited ETH and ended up with USDnr on Fluent."
        steps={steps("done", "done")}
      />
    </Frame>
  ),
  "Swap failed": () => (
    <Frame>
      <DepositSteps
        headline="Bridge done — the swap is left"
        description="The ETH the bridge delivered becomes USDnr."
        steps={steps("done", "failed")}
      />
    </Frame>
  ),
};

const meta: Meta = {
  title: "Bridging/DepositSteps",
  tags: ["!dev"],
  parameters: {
    a11y: {
      config: {
        rules: [
          // The steps' captions (foreground at 45%) and a waiting step's label sit below 4.5:1 by design; reported for the package.
          { id: "color-contrast", enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "DepositSteps",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof DepositSteps> = {
  name: "Playground",
  tags: ["autodocs"],
  args: {
    headline: "Bridging to Fluent",
    description: "The swap to USDnr runs once the deposit has landed.",
    steps: steps("active", "waiting"),
    busy: true,
  },
  render: (args) => (
    <Frame>
      <DepositSteps {...args} />
    </Frame>
  ),
};
export const NothingSignedDesktop: Story = {
  name: "Nothing signed · Desktop",
  ...DESKTOP,
  render: states["Nothing signed"],
};
export const NothingSignedMobile: Story = {
  name: "Nothing signed · Mobile",
  ...MOBILE,
  render: states["Nothing signed"],
};
export const BridgingDesktop: Story = {
  name: "Bridging · Desktop",
  ...DESKTOP,
  render: states.Bridging,
};
export const BridgingMobile: Story = {
  name: "Bridging · Mobile",
  ...MOBILE,
  render: states.Bridging,
};
export const SwapIsNextDesktop: Story = {
  name: "Swap is next · Desktop",
  ...DESKTOP,
  render: states["Swap is next"],
};
export const SwapIsNextMobile: Story = {
  name: "Swap is next · Mobile",
  ...MOBILE,
  render: states["Swap is next"],
};
export const DoneDesktop: Story = { name: "Done · Desktop", ...DESKTOP, render: states.Done };
export const DoneMobile: Story = { name: "Done · Mobile", ...MOBILE, render: states.Done };
export const SwapFailedDesktop: Story = {
  name: "Swap failed · Desktop",
  ...DESKTOP,
  render: states["Swap failed"],
};
export const SwapFailedMobile: Story = {
  name: "Swap failed · Mobile",
  ...MOBILE,
  render: states["Swap failed"],
};
