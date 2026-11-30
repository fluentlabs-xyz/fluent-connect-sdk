import type { Meta, StoryObj } from "@storybook/react-vite";
import { ActivityTokenTile } from "@fluent.xyz/connect/internal/bridge/ActivityTokenTile";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  "ETH from Ethereum": () => <ActivityTokenTile tokenSymbol="ETH" badge="l1_to_l2" />,
  "USDnr from Ethereum": () => <ActivityTokenTile tokenSymbol="USDnr" badge="l1_to_l2" />,
  "BLEND on Fluent": () => <ActivityTokenTile tokenSymbol="BLEND" badge="l2_to_l1" />,
  "Token with no glyph": () => <ActivityTokenTile tokenSymbol="WBTC" badge="l2_to_l1" />,
  "In a list row": () => (
    <div className="group rounded-xl bg-white/5 p-2.5">
      <ActivityTokenTile tokenSymbol="ETH" badge="l1_to_l2" surface="row" />
    </div>
  ),
};

const meta: Meta = { title: "Activity/ActivityTokenTile", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "ActivityTokenTile",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ActivityTokenTile> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { tokenSymbol: "ETH", badge: "l1_to_l2", surface: "page" },
  argTypes: {
    tokenSymbol: { control: "select", options: ["ETH", "USDnr", "BLEND", "WBTC"] },
    badge: { control: "radio", options: ["l1_to_l2", "l2_to_l1"] },
    surface: { control: "radio", options: ["page", "row"] },
  },
  render: (args) => <ActivityTokenTile {...args} />,
};
export const EthFromEthereumDesktop: Story = {
  name: "ETH from Ethereum · Desktop",
  ...DESKTOP,
  render: states["ETH from Ethereum"],
};
export const EthFromEthereumMobile: Story = {
  name: "ETH from Ethereum · Mobile",
  ...MOBILE,
  render: states["ETH from Ethereum"],
};
export const UsdnrFromEthereumDesktop: Story = {
  name: "USDnr from Ethereum · Desktop",
  ...DESKTOP,
  render: states["USDnr from Ethereum"],
};
export const UsdnrFromEthereumMobile: Story = {
  name: "USDnr from Ethereum · Mobile",
  ...MOBILE,
  render: states["USDnr from Ethereum"],
};
export const BlendOnFluentDesktop: Story = {
  name: "BLEND on Fluent · Desktop",
  ...DESKTOP,
  render: states["BLEND on Fluent"],
};
export const BlendOnFluentMobile: Story = {
  name: "BLEND on Fluent · Mobile",
  ...MOBILE,
  render: states["BLEND on Fluent"],
};
export const TokenWithNoGlyphDesktop: Story = {
  name: "Token with no glyph · Desktop",
  ...DESKTOP,
  render: states["Token with no glyph"],
};
export const TokenWithNoGlyphMobile: Story = {
  name: "Token with no glyph · Mobile",
  ...MOBILE,
  render: states["Token with no glyph"],
};
export const InAListRowDesktop: Story = {
  name: "In a list row · Desktop",
  ...DESKTOP,
  render: states["In a list row"],
};
export const InAListRowMobile: Story = {
  name: "In a list row · Mobile",
  ...MOBILE,
  render: states["In a list row"],
};
