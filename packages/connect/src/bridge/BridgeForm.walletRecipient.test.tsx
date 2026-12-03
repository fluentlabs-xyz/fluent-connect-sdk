/**
 * @vitest-environment jsdom
 *
 * Whom the Bridge form says a Deposit is credited to: the Fluent ID where the widget has one,
 * else the connected wallet's own address, and for a wallet that is a contract on the source
 * chain nobody, with the way to a Fluent ID offered instead.
 *
 * Fakes:
 * - the JSON-RPC endpoints of both chains, a `viem@2.52.0` `custom()` transport answering the
 *   wallet's code and balance;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, connected on the source chain;
 * - `fetch`, for the price reads and the Order deposit probe the form starts.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { custom, type Address, type Hex } from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { getFluentBridgeRoute } from "./route";

const wallet: Address = "0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df";
const fluentId: Address = "0x1ccF23916C572379630b067e9a0CbBddb56C5e72";

function getRoute() {
  const route = getFluentBridgeRoute("mainnet");
  if (!route) throw new Error("mainnet has no bridge route");
  return route;
}

/** The widget's wagmi config for a `wallet` that holds `code` on the source chain. */
function widgetConfig(code: Hex): Config {
  const route = getRoute();
  const fluent = getFluentChainForNetwork("mainnet");
  const rpc = custom({
    async request({ method }: { method: string }) {
      if (method === "eth_getCode") return code;
      if (method === "eth_getBalance") return "0x0";
      throw new Error(`${method} is not answered in this test`);
    },
  });
  return createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: rpc, [route.source.id]: rpc },
    connectors: [mock({ accounts: [wallet] })],
    multiInjectedProviderDiscovery: false,
  });
}

/**
 * Renders the form and then connects `wallet` on the source chain: `WagmiProvider` drops the
 * connections a config holds when it mounts without reconnecting.
 */
async function renderForm(code: Hex, props: { recipient?: Address; onSignIn?: () => void } = {}) {
  const route = getRoute();
  const config = widgetConfig(code);
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BridgeWalletPicker route={route}>
          <BridgeForm route={route} network="mainnet" onOpenPortal={vi.fn()} {...props} />
        </BridgeWalletPicker>
      </QueryClientProvider>
    </WagmiProvider>,
  );
  const [connector] = config.connectors;
  if (!connector) throw new Error("the config registers no connector");
  await act(async () => {
    await connect(config, { connector, chainId: route.source.id });
  });
}

/** The "Deposit to" row's value, as a person reads it. */
const depositTo = () => screen.getByText("Deposit to").parentElement?.parentElement?.textContent;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeForm's recipient with a wallet connected", () => {
  it("is the wallet's own address when there is no Fluent ID", async () => {
    await renderForm("0x");

    expect(await screen.findByText("Your wallet")).toBeTruthy();
    expect(depositTo()).toContain("0x8077...A4Df");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(screen.queryByText("Sign in with Fluent")).toBeNull();
  });

  it("is the Fluent ID when the widget has one", async () => {
    await renderForm("0x", { recipient: fluentId });

    expect(await screen.findByText("Fluent account")).toBeTruthy();
    expect(depositTo()).toContain("0x1ccF...5e72");
    expect(screen.queryByText("Your wallet")).toBeNull();
  });

  it("is nobody for a wallet that is a contract on the source chain, which is offered a Fluent ID", async () => {
    const onSignIn = vi.fn();
    await renderForm("0x6080604052", { onSignIn });

    expect(await screen.findByText("Sign in with Fluent to get a deposit address")).toBeTruthy();
    expect(screen.getByText(/This wallet is a smart contract on Ethereum/)).toBeTruthy();
    expect(depositTo()).toContain("Not signed in");
    expect(screen.queryByText("Your wallet")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Sign in with Fluent" }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });
});
