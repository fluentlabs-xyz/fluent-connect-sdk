import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import {
  type BridgeTokenOption,
  BridgeTokenPicker,
} from "@fluent.xyz/connect/internal/bridge/BridgeTokenPicker";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const OPTIONS: BridgeTokenOption[] = [
  { symbol: "ETH", name: "Ether" },
  { symbol: "USDnr", name: "USDnr" },
  { symbol: "BLEND", name: "Blend" },
];

const WITH_UNAVAILABLE: BridgeTokenOption[] = [
  ...OPTIONS,
  { symbol: "USDC", name: "USD Coin", caption: "Not bridged on testnet", disabled: true },
];

const noop = () => {};

/**
 * The picker in a box the size of the drawer: it covers the form it opens over, so the box holds
 * its fixed position the way the drawer does.
 */
function ExamplePicker({
  options = OPTIONS,
  value = "ETH",
  chain = "source",
  networkName = "Sepolia",
  onSelect = noop,
  onBack = noop,
}: {
  options?: BridgeTokenOption[];
  value?: string;
  chain?: "source" | "destination";
  networkName?: string;
  onSelect?: (id: string) => void;
  onBack?: () => void;
}) {
  return (
    <div className="dark relative h-[560px] w-full max-w-sm overflow-hidden rounded-3xl text-foreground [transform:translateZ(0)]">
      <BridgeTokenPicker
        options={options}
        value={value}
        chain={chain}
        networkName={networkName}
        onSelect={onSelect}
        onBack={onBack}
      />
    </div>
  );
}

const states = {
  "From Ethereum": () => <ExamplePicker />,
  "To Fluent": () => (
    <ExamplePicker chain="destination" networkName="Fluent Testnet" value="USDnr" />
  ),
  "With an unavailable token": () => <ExamplePicker options={WITH_UNAVAILABLE} />,
};

const meta: Meta = { title: "Bridging/BridgeTokenPicker", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "BridgeTokenPicker",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExamplePicker> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { value: "ETH", chain: "source", networkName: "Sepolia", onSelect: fn(), onBack: fn() },
  argTypes: {
    value: { control: "select", options: OPTIONS.map((option) => option.symbol) },
    chain: { control: "radio", options: ["source", "destination"] },
  },
  render: (args) => <ExamplePicker {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("option", { name: /USDnr/ }));
    await expect(args.onSelect).toHaveBeenCalledWith("USDnr");
  },
};
export const FromEthereumDesktop: Story = {
  name: "From Ethereum · Desktop",
  ...DESKTOP,
  render: states["From Ethereum"],
};
export const FromEthereumMobile: Story = {
  name: "From Ethereum · Mobile",
  ...MOBILE,
  render: states["From Ethereum"],
};
export const ToFluentDesktop: Story = {
  name: "To Fluent · Desktop",
  ...DESKTOP,
  render: states["To Fluent"],
};
export const ToFluentMobile: Story = {
  name: "To Fluent · Mobile",
  ...MOBILE,
  render: states["To Fluent"],
};
export const WithAnUnavailableTokenDesktop: Story = {
  name: "With an unavailable token · Desktop",
  ...DESKTOP,
  render: states["With an unavailable token"],
};
export const WithAnUnavailableTokenMobile: Story = {
  name: "With an unavailable token · Mobile",
  ...MOBILE,
  render: states["With an unavailable token"],
};
