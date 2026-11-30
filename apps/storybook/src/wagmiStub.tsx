import type { Decorator } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { createConfig, http, WagmiProvider } from "wagmi";
import { mock } from "wagmi/connectors";

import { EXTERNAL_WALLET } from "./fixtures";
import { BRIDGE_ROUTE } from "./serviceStubs";

/*
 * The widget's wagmi config, as the Bridge page and Activity read the External wallet from it,
 * stood in by one on the bridge route's source chain with no wallet discovery and nothing kept
 * between stories. Its reads go to the source chain's RPC URL, which the stories stub.
 */

/**
 * Renders the story under wagmi and a query client. With `parameters.externalWallet` set, wagmi's
 * `mock` connector reconnects the fixture External wallet on mount, on the source chain; it holds
 * no key, so nothing it is asked to sign or send goes anywhere. With `parameters.wagmi` set to
 * `false` the story renders bare, as the widget does where it has no wagmi config.
 */
export const withWagmi: Decorator = (Story, { parameters }) =>
  parameters.wagmi === false ? (
    <Story />
  ) : (
    <WagmiStub connected={parameters.externalWallet === true}>
      <Story />
    </WagmiStub>
  );

function WagmiStub({ connected, children }: { connected: boolean; children: ReactNode }) {
  const [config] = useState(() =>
    createConfig({
      chains: [BRIDGE_ROUTE.source],
      transports: { [BRIDGE_ROUTE.source.id]: http() },
      connectors: connected
        ? [
            mock({
              accounts: [EXTERNAL_WALLET],
              features: { defaultConnected: true, reconnect: true },
            }),
          ]
        : [],
      multiInjectedProviderDiscovery: false,
      storage: null,
    }),
  );
  const [client] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={config} reconnectOnMount={connected}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
