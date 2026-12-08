/**
 * @vitest-environment jsdom
 *
 * On a phone `BridgeWalletPicker` lists wallets a person reaches by deep link. RainbowKit 2.2.8's
 * mobile list shows only connectors its own `connectorsForWallets` built, and the widget's wagmi
 * config, which Reown's adapter builds for AppKit, holds none of those, so the picker registers
 * its own after the config's others.
 *
 * Fakes:
 * - `fetch`, for the price and fee reads the form starts;
 * - the user agent, an iPhone's, which RainbowKit 2.2.8 reads to choose its mobile list;
 * - `matchMedia`, which answers for a phone's primary pointer in the "Desktop site" test;
 * - AppKit's WalletConnect connector, a wagmi connector with its id, first in the config and
 *   never connected.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, createConnector, http, type Config } from "wagmi";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { isBridgeWalletConnector } from "./bridgeWalletConnectors";
import { getFluentBridgeRoute } from "./route";

const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

/** AppKit's WalletConnect connector, as far as the lookup by id goes. */
const appKitWalletConnect = createConnector(() => ({
  id: "walletConnect",
  name: "WalletConnect",
  type: "walletConnect",
  async connect(): Promise<never> {
    throw new Error("Nothing connects in this test");
  },
  async disconnect() {},
  async getAccounts() {
    return [];
  },
  async getChainId() {
    return 1;
  },
  async getProvider() {
    return {};
  },
  async isAuthorized() {
    return false;
  },
  onAccountsChanged() {},
  onChainChanged() {},
  onDisconnect() {},
}));

function getRoute() {
  const route = getFluentBridgeRoute("mainnet");
  if (!route) throw new Error("mainnet has no bridge route");
  return route;
}

function createWidgetConfig(): Config {
  const route = getRoute();
  const fluent = getFluentChainForNetwork("mainnet");
  return createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: http(), [route.source.id]: http() },
    connectors: [appKitWalletConnect],
    multiInjectedProviderDiscovery: false,
  });
}

function renderPicker(config: Config) {
  const route = getRoute();
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={new QueryClient()}>
        <BridgeWalletPicker route={route}>
          <BridgeForm route={route} network="mainnet" onOpenPortal={vi.fn()} />
        </BridgeWalletPicker>
      </QueryClientProvider>
    </WagmiProvider>,
  );
}

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/130.0.0.0 Safari/537.36";

/** What Chrome on Android sends once a person turns "Desktop site" on. */
const ANDROID_DESKTOP_SITE_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/130.0.0.0 Safari/537.36";

/** The link fields RainbowKit 2.2.8 reads off a connector `connectorsForWallets` built. */
type WalletLinks = {
  rkDetails: {
    mobile?: { getUri?: (uri: string) => string };
    desktop?: { getUri?: (uri: string) => string };
    qrCode?: unknown;
  };
};

const bridgeConnectors = (config: Config) => config.connectors.filter(isBridgeWalletConnector);

beforeEach(() => {
  vi.spyOn(Navigator.prototype, "userAgent", "get").mockReturnValue(IPHONE_USER_AGENT);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeWalletPicker on a phone", () => {
  it("lists wallets to open from the Connect a wallet button", async () => {
    renderPicker(createWidgetConfig());

    fireEvent.click(await screen.findByRole("button", { name: "Connect a wallet" }));

    expect(await screen.findByText(/MetaMask/)).toBeTruthy();
    expect(await screen.findByText(/Trust/)).toBeTruthy();
    expect(await screen.findByText(/Rainbow/)).toBeTruthy();
  });

  it("registers its wallets once, after the config's own connectors", async () => {
    const config = createWidgetConfig();
    renderPicker(config);
    await vi.waitFor(() => expect(bridgeConnectors(config)).toHaveLength(3));

    // AppKit resolves its WalletConnect connector as the first one with that id,
    // and every one of the picker's shares it: AppKit's must stay in front.
    const [first] = config.connectors;
    expect(first?.id).toBe("walletConnect");
    expect(first && isBridgeWalletConnector(first)).toBe(false);
    expect(config.connectors.find((connector) => connector.id === "walletConnect")).toBe(first);
    for (const connector of bridgeConnectors(config)) expect(connector.id).toBe("walletConnect");

    // The page comes and goes with the drawer's tabs; the config keeps one set.
    cleanup();
    renderPicker(config);
    await screen.findByRole("button", { name: "Connect a wallet" });
    expect(bridgeConnectors(config)).toHaveLength(3);
  });

  it("registers no wallets on a desktop, which lists its extensions", async () => {
    vi.spyOn(Navigator.prototype, "userAgent", "get").mockReturnValue(DESKTOP_USER_AGENT);
    const config = createWidgetConfig();
    renderPicker(config);

    fireEvent.click(await screen.findByRole("button", { name: "Connect a wallet" }));

    await screen.findByRole("dialog");
    expect(screen.queryByText(/MetaMask/)).toBeNull();
    expect(bridgeConnectors(config)).toHaveLength(0);
  });

  it("lists its wallets, opened by link, on a phone that asks for the desktop site", async () => {
    vi.spyOn(Navigator.prototype, "userAgent", "get").mockReturnValue(
      ANDROID_DESKTOP_SITE_USER_AGENT,
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query === "(pointer: coarse)",
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      })),
    );
    const config = createWidgetConfig();
    renderPicker(config);

    fireEvent.click(await screen.findByRole("button", { name: "Connect a wallet" }));

    expect(await screen.findByText(/MetaMask/)).toBeTruthy();
    expect(await screen.findByText(/Trust/)).toBeTruthy();
    expect(await screen.findByText(/Rainbow/)).toBeTruthy();

    // RainbowKit shows its desktop list here: a wallet with a `qrCode` gets a QR view, one with
    // a `desktop` link has that link opened.
    const links = bridgeConnectors(config).map(
      (connector) => (connector as unknown as WalletLinks).rkDetails,
    );
    expect(links.map(({ desktop }) => desktop?.getUri?.("wc:pairing@2"))).toEqual([
      "metamask://wc?uri=wc%3Apairing%402",
      "trust://wc?uri=wc%3Apairing%402",
      "rainbow://wc?uri=wc%3Apairing%402&connector=rainbowkit",
    ]);
    for (const { qrCode } of links) expect(qrCode).toBeUndefined();
  });
});
