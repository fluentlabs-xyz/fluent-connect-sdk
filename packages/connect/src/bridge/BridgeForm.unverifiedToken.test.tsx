/**
 * @vitest-environment jsdom
 *
 * An Unverified token on the Bridge form: an address typed into the Send list's search is looked
 * up on Ethereum, the token it names can be picked and is deposited over the canonical bridge,
 * and nothing a Default token owns is lent to it by its symbol.
 *
 * Fakes:
 * - the JSON-RPC endpoints of both chains, a `viem@2.52.0` `custom()` transport answering the
 *   wallet's code and balance, the token's ERC-20 reads and the gateway's mapping reads;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, connected on the source chain, whose
 *   `eth_sendTransaction` leaves through `fetch`, where it is recorded;
 * - `fetch`, also for the price reads and the Order deposit probe the form starts;
 * - browser storage, jsdom's own `localStorage`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { erc20GatewayAbi } from "./abi";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { getFluentBridgeRoute } from "./route";

const WALLET = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const FLUENT_ID = getAddress("0x1ccF23916C572379630b067e9a0CbBddb56C5e72");
const TOKEN = getAddress("0xdAC17F958D2ee523a2206206994597C13D831ec7");
const PEGGED = getAddress("0x272D16013823935eD0D32a77131014b26bd9d008");
const NOT_A_TOKEN = getAddress("0x00000000000000000000000000000000000000Aa");
const APPROVAL_HASH = `0x${"ab".repeat(32)}`;

const mainnetRoute = getFluentBridgeRoute("mainnet");
if (!mainnetRoute?.erc20Gateway) throw new Error("mainnet has no ERC-20 gateway");
const route = mainnetRoute;
const gateway = mainnetRoute.erc20Gateway;

/** What the token at `TOKEN` calls itself; a test renames it. */
let tokenSymbol = "USDT";

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

/** A contract read of either chain: the token, the gateway, or the bridge's fee. */
function contractRead({ to, data }: { to: Address; data: Hex }): Hex | string {
  if (to.toLowerCase() === gateway.toLowerCase()) {
    const call = decodeFunctionData({ abi: erc20GatewayAbi, data });
    if (call.functionName === "sendTokens") throw new Error("nothing is simulated in this test");
    return encodeFunctionResult({
      abi: erc20GatewayAbi,
      functionName: call.functionName,
      result: call.functionName === "getTokenMapping" ? zeroAddress : PEGGED,
    });
  }
  if (to.toLowerCase() === TOKEN.toLowerCase()) {
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName === "symbol") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: tokenSymbol });
    }
    if (functionName === "name") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: "Tether USD" });
    }
    if (functionName === "decimals") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: 6 });
    }
    // A thousand of the token held, and nothing approved.
    return word(functionName === "balanceOf" ? 1_000_000_000n : 0n);
  }
  if (to.toLowerCase() === NOT_A_TOKEN.toLowerCase()) throw new Error("execution reverted");
  // The bridge's message fee.
  return word(100_000_000_000_000n);
}

/** The widget's wagmi config for `WALLET`, an account a key controls that holds one ETH. */
function widgetConfig(): Config {
  const fluent = getFluentChainForNetwork("mainnet");
  const rpc = custom(
    {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        if (method === "eth_getCode") return "0x";
        if (method === "eth_getBalance") return word(10n ** 18n);
        if (method === "eth_call") return contractRead((params as [{ to: Address; data: Hex }])[0]);
        throw new Error(`${method} is not answered in this test`);
      },
    },
    // No retries: a reverted read is this fake's answer, and a retry would wait out its delay.
    { retryCount: 0 },
  );
  return createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: rpc, [route.source.id]: rpc },
    connectors: [mock({ accounts: [WALLET] })],
    multiInjectedProviderDiscovery: false,
  });
}

/**
 * Renders the form for a Fluent ID and then connects `WALLET` on the source chain:
 * `WagmiProvider` drops the connections a config holds when it mounts without reconnecting.
 */
async function renderForm() {
  const config = widgetConfig();
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BridgeWalletPicker route={route}>
          <BridgeForm
            route={route}
            network="mainnet"
            recipient={FLUENT_ID}
            onOpenPortal={vi.fn()}
          />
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

/** Opens the Send list and types `text` into its search. */
function search(text: string) {
  fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
  fireEvent.change(screen.getByLabelText("Search tokens"), { target: { value: text } });
}

/** Looks `TOKEN` up by its address and picks the row it resolves to. */
async function pickToken() {
  search(TOKEN);
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(tokenSymbol) }));
}

/** The transactions the wallet was asked to send. */
let sent: { to: Address; data: Hex }[] = [];

beforeEach(() => {
  tokenSymbol = "USDT";
  sent = [];
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string; params?: unknown[] })
          : {};
      if (request.method === "eth_sendTransaction") {
        sent.push((request.params as [{ to: Address; data: Hex }])[0]);
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: request.id, result: APPROVAL_HASH }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeForm with an Unverified token", () => {
  it("finds a token by its address on Ethereum and labels it unverified", async () => {
    await renderForm();
    search(TOKEN);

    const row = await screen.findByRole("option", { name: /USDT/ });

    expect(row.textContent).toContain("Tether USD · unverified · 0xdAC1...1ec7");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("deposits the picked token over the canonical bridge, approving the gateway first", async () => {
    await renderForm();
    await pickToken();

    expect(screen.getByRole("button", { name: "Token to deposit" }).textContent).toContain("USDT");
    // Where it arrives on Fluent is said before anything is signed.
    expect(screen.getByText(/arrives on .+ as the bridged token 0x272D\.\.\.d008/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const approve = await screen.findByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(approve);
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(getAddress(sent[0]?.to ?? zeroAddress)).toBe(TOKEN);
    expect(decodeFunctionData({ abi: erc20Abi, data: sent[0]?.data ?? "0x" })).toMatchObject({
      functionName: "approve",
      args: [gateway, 25_000_000n],
    });
  });

  it("picks the listed token for an address the page lists", async () => {
    await renderForm();
    search("0xd8a271974e8edae9d7b58e3370dc1669427503f4");

    const rows = await screen.findAllByRole("option");

    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("BLEND");
    expect(rows[0]?.textContent).not.toContain("unverified");
  });

  it("says so when no ERC-20 answers at the address", async () => {
    await renderForm();
    search(NOT_A_TOKEN);

    expect(
      await screen.findByText(/^No ERC-20 token the bridge carries answers at this address/),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("lists a token picked before without its address being typed again", async () => {
    await renderForm();
    await pickToken();

    fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));

    const row = screen.getByRole("option", { name: /USDT/ });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.textContent).toContain("unverified");
  });

  it("returns to a listed token when one is picked after it", async () => {
    await renderForm();
    await pickToken();

    fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
    fireEvent.click(screen.getByRole("option", { name: /^ETH/ }));

    expect(screen.getByLabelText("Amount to deposit in ETH")).toBeTruthy();
    expect(screen.queryByText(/is not a token Fluent lists/)).toBeNull();
  });

  it("offers no Fluent swap and no price to a token that calls itself USDnr", async () => {
    tokenSymbol = "USDnr";
    await renderForm();
    await pickToken();

    fireEvent.change(screen.getByLabelText("Amount to deposit in USDnr"), {
      target: { value: "25" },
    });

    expect(await screen.findByRole("button", { name: "Approve USDnr" })).toBeTruthy();
    // The Receive side is a chip, not the list a Two-step deposit is picked from.
    expect(screen.queryByRole("button", { name: "Token to receive on Fluent" })).toBeNull();
    expect(screen.getByText(/USDnr is not a token Fluent lists/)).toBeTruthy();
  });
});
