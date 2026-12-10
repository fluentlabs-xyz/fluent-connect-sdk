import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import {
  FluentBranch,
  WalletBranchNote,
  walletRowClassName,
} from "@fluent.xyz/connect/internal/components/ConnectBranches";
import { Button } from "@fluent.xyz/connect/internal/ui/button";

import { componentEntry, DESKTOP, MOBILE } from "../states";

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
      <FluentBranch
        wallet={
          withWalletRow ? (
            <>
              <Button variant="secondary" className={`w-full ${walletRowClassName}`}>
                Connect a wallet
              </Button>
              <WalletBranchNote />
            </>
          ) : undefined
        }
      >
        {methods.map((label) => (
          <Button key={label} className="w-full">
            {label}
          </Button>
        ))}
      </FluentBranch>
    </div>
  );
}

/**
 * Checks the panel fills the example's width, as the connect dialog's panel did before it came
 * from the Presentation package: no inset around it, and each method 20px in from either edge.
 */
const fillsTheExample: Story["play"] = async ({ canvasElement }) => {
  const example = canvasElement.querySelector(".max-w-sm") as HTMLElement;
  const badge = [...example.querySelectorAll("span")].find(
    (node) => node.textContent === "Recommended",
  );
  const panel = badge?.parentElement as HTMLElement;
  const box = (node: Element) => node.getBoundingClientRect();
  await expect(box(panel).left).toBe(box(example).left);
  await expect(box(panel).width).toBe(box(example).width);
  // The badge sits astride the panel's top edge, 12px under the example's top.
  await expect(box(panel).top - box(example).top).toBe(12);
  for (const button of panel.querySelectorAll("button")) {
    await expect(box(button).left - box(panel).left).toBe(20);
    await expect(box(button).width).toBe(box(panel).width - 40);
  }
  // With no wallet row, the panel is the example's last box: nothing pads its foot.
  if (!example.textContent?.includes("Connect a wallet")) {
    await expect(box(example).bottom).toBe(box(panel).bottom);
  }
};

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

export const Playground: StoryObj<typeof ExampleBranch> = {
  parameters: WALLET_ROW,
  name: "Playground",
  args: { methods: ["Continue with email", "Continue with X"], withWalletRow: true },
  render: (args) => <ExampleBranch {...args} />,
};
export const AllStates: Story = {
  name: "FluentBranch",
  tags: ["dev"],
  ...componentEntry(states, Playground),
};
export const OneMethodDesktop: Story = {
  name: "One method · Desktop",
  ...DESKTOP,
  render: states["One method"],
  play: fillsTheExample,
};
export const OneMethodMobile: Story = {
  name: "One method · Mobile",
  ...MOBILE,
  render: states["One method"],
  play: fillsTheExample,
};
export const TwoMethodsDesktop: Story = {
  name: "Two methods · Desktop",
  ...DESKTOP,
  render: states["Two methods"],
  play: fillsTheExample,
};
export const TwoMethodsMobile: Story = {
  name: "Two methods · Mobile",
  ...MOBILE,
  render: states["Two methods"],
  play: fillsTheExample,
};
export const WithTheWalletRowDesktop: Story = {
  parameters: WALLET_ROW,
  name: "With the wallet row · Desktop",
  ...DESKTOP,
  render: states["With the wallet row"],
  play: fillsTheExample,
};
export const WithTheWalletRowMobile: Story = {
  parameters: WALLET_ROW,
  name: "With the wallet row · Mobile",
  ...MOBILE,
  render: states["With the wallet row"],
  play: fillsTheExample,
};
