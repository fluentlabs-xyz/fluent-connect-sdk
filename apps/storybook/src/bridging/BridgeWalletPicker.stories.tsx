import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BridgeWalletPicker } from "@fluent.xyz/connect/internal/bridge/BridgeWalletPicker";
import { getFluentBridgeRoute } from "@fluent.xyz/connect/internal/bridge/route";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import { createConfig, http, WagmiProvider } from "wagmi";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const foundRoute = getFluentBridgeRoute("testnet");
if (!foundRoute) throw new Error("BridgeWalletPicker stories: no testnet bridge route");
const route = foundRoute;

/**
 * The widget's wagmi config stands in as one with no connector and no wallet discovery, on the
 * route's source chain, so nothing connects and nothing is requested.
 */
const withWagmi: Decorator = (Story) => {
  const config = createConfig({
    chains: [route.source],
    transports: { [route.source.id]: http() },
    connectors: [],
    multiInjectedProviderDiscovery: false,
  });
  return (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    </WagmiProvider>
  );
};

/** The picker around the Bridge page's wallet button, as the Bridge page wraps it. */
function ExamplePicker({ label = "Connect a wallet" }: { label?: string }) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <BridgeWalletPicker route={route}>
        <Button className="w-full">{label}</Button>
      </BridgeWalletPicker>
    </div>
  );
}

const states = {
  "Wallet button": () => <ExamplePicker />,
};

const meta: Meta = {
  title: "Bridging/BridgeWalletPicker",
  tags: ["!dev"],
  decorators: [withWagmi],
};
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "BridgeWalletPicker",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExamplePicker> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { label: "Connect a wallet" },
  render: (args) => <ExamplePicker {...args} />,
};
export const WalletButtonDesktop: Story = {
  name: "Wallet button · Desktop",
  ...DESKTOP,
  render: states["Wallet button"],
};
export const WalletButtonMobile: Story = {
  name: "Wallet button · Mobile",
  ...MOBILE,
  render: states["Wallet button"],
};
