/**
 * @vitest-environment jsdom
 *
 * A phone whose browser asks for the desktop site sends a desktop's user agent, so RainbowKit
 * 2.2.8 shows its desktop list there. `BridgeWalletPicker` still lists its wallets on it, and a
 * tap opens the wallet app on the link that carries the WalletConnect pairing.
 *
 * Fakes:
 * - `fetch`, for the price and fee reads the form starts;
 * - the user agent, the one Chrome on Android sends with "Desktop site" on;
 * - `matchMedia`, which answers for a phone's primary pointer;
 * - `window.open`, which RainbowKit 2.2.8 opens a wallet's `desktop` link with;
 * - RainbowKit's `getWalletConnectConnector`, building a connector that, like the `walletConnect`
 *   of `@wagmi/connectors` 6.2.0, emits the pairing as `display_uri` on its provider while
 *   `connect()` is pending.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, http } from "wagmi";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { getFluentBridgeRoute } from "./route";

const ANDROID_DESKTOP_SITE_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/130.0.0.0 Safari/537.36";

/** The WalletConnect provider the picker's three wallets share. */
const provider = vi.hoisted(() => {
  const listeners = new Map<string, Array<(payload: string) => void>>();
  return {
    once(event: string, listener: (payload: string) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    emit(event: string, payload: string) {
      const waiting = listeners.get(event) ?? [];
      listeners.delete(event);
      for (const listener of waiting) listener(payload);
    },
    listenerCount: (event: string) => listeners.get(event)?.length ?? 0,
    reset: () => listeners.clear(),
  };
});

vi.mock("@rainbow-me/rainbowkit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rainbow-me/rainbowkit")>();
  const { createConnector } = await import("wagmi");
  return {
    ...actual,
    getWalletConnectConnector: () => (walletDetails: object) =>
      createConnector(() => ({
        id: "walletConnect",
        name: "WalletConnect",
        type: "walletConnect",
        // Pending until the wallet approves the pairing, which no wallet does here.
        connect: () => new Promise<never>(() => {}),
        async disconnect() {},
        async getAccounts() {
          return [];
        },
        async getChainId() {
          return 1;
        },
        async getProvider() {
          return provider;
        },
        async isAuthorized() {
          return false;
        },
        onAccountsChanged() {},
        onChainChanged() {},
        onDisconnect() {},
        ...walletDetails,
      })),
  };
});

function renderPicker() {
  const route = getFluentBridgeRoute("mainnet");
  if (!route) throw new Error("mainnet has no bridge route");
  const fluent = getFluentChainForNetwork("mainnet");
  const config = createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: http(), [route.source.id]: http() },
    multiInjectedProviderDiscovery: false,
  });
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

const open = vi.fn();

beforeEach(() => {
  vi.spyOn(Navigator.prototype, "userAgent", "get").mockReturnValue(
    ANDROID_DESKTOP_SITE_USER_AGENT,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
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
  vi.stubGlobal("open", open);
});

afterEach(() => {
  cleanup();
  provider.reset();
  open.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeWalletPicker on a phone that asks for the desktop site", () => {
  it("lists wallets to open from the Connect a wallet button", async () => {
    renderPicker();

    fireEvent.click(await screen.findByRole("button", { name: "Connect a wallet" }));

    expect(await screen.findByText(/MetaMask/)).toBeTruthy();
    expect(await screen.findByText(/Trust/)).toBeTruthy();
    expect(await screen.findByText(/Rainbow/)).toBeTruthy();
  });

  it("opens the tapped wallet on its link once the pairing arrives, with no QR code", async () => {
    renderPicker();
    fireEvent.click(await screen.findByRole("button", { name: "Connect a wallet" }));

    fireEvent.click(await screen.findByText(/MetaMask/));
    await vi.waitFor(() => expect(provider.listenerCount("display_uri")).toBe(1));
    expect(open).not.toHaveBeenCalled();
    provider.emit("display_uri", "wc:pairing@2");

    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledWith("metamask://wc?uri=wc%3Apairing%402", "_self"),
    );
    expect(await screen.findByText(/Opening MetaMask/)).toBeTruthy();
    expect(screen.queryByText(/Scan with/)).toBeNull();
  });
});
