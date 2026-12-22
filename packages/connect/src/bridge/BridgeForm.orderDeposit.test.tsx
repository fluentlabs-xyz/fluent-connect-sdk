/**
 * @vitest-environment jsdom
 *
 * What the Bridge form says of an Order deposit before it is signed: how many times the wallet
 * asks, which follows the allowance the chain holds for the order's contract, and the token,
 * the chain and the time its quote names.
 *
 * Fakes:
 * - the JSON-RPC endpoints of both chains, a `viem@2.52.0` `custom()` transport answering the
 *   wallet's code, its balances and the allowance;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, connected on the source chain;
 * - `fetch`, carrying the order API's `POST /quote` for USDC leaving Ethereum, and answering the
 *   Passport subsidy quotes and price reads.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  concatHex,
  custom,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  padHex,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { PassportSession } from "./passportSubsidy";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { getFluentBridgeRoute } from "./route";

const WALLET: Address = "0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df";
const USDC = getAddress("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
const USDNR = getAddress("0xD48e565561416dE59DA1050ED70b8d75e8eF28f9");
const ORDER_BOOK = getAddress("0xe39B012AB3b20E94a9beEa557eB0DE4171D4D3E4");
/** What the solver keeps of an order leaving Ethereum: one USDC. */
const SOLVER_FEE = 1_000_000n;

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}` as Hex;

/** What the chain holds of USDC for the order book, from the wallet; `undefined` fails the read. */
let allowance: bigint | undefined = 0n;
/** The solver's estimate of the time to fill, in seconds. */
let fillSeconds = 60;

function getRoute() {
  const route = getFluentBridgeRoute("mainnet");
  if (!route) throw new Error("mainnet has no bridge route");
  return route;
}

type OrderQuoteRequest = {
  route: { source: { chain: string } };
  amountIn: string;
  recipient: Address;
};

/**
 * `POST /quote` as the order API answers it for USDC leaving Ethereum: an approval of the amount
 * to the order book, then the order, which names the recipient. An order leaving Fluent gets
 * the empty answer the form takes for no route.
 */
function orderQuote(request: OrderQuoteRequest): Response {
  if (request.route.source.chain !== "Ethereum") return new Response("{}", { status: 200 });
  const amountIn = BigInt(request.amountIn);
  const evm = (to: Address, data: Hex) => ({
    provider: "limit-order",
    data: { type: "evm", chain: "Ethereum", chainId: 1, to, data, value: "0" },
  });
  const quote = {
    quoteId: "provider-1",
    route: {
      source: { chain: "Ethereum", address: USDC },
      destination: { chain: "Fluent", address: USDNR },
    },
    amountIn: request.amountIn,
    recipient: request.recipient,
    amountOut: (amountIn - SOLVER_FEE).toString(),
    estFillTime: fillSeconds,
    payloads: [
      evm(
        USDC,
        encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [ORDER_BOOK, amountIn],
        }),
      ),
      evm(
        ORDER_BOOK,
        concatHex(["0x3c48b0a2", word(amountIn), padHex(request.recipient, { size: 32 })]),
      ),
    ],
  };
  return new Response(JSON.stringify([quote]), { status: 200 });
}

/** The widget's wagmi config for `WALLET`, which holds ETH and USDC on the source chain. */
function widgetConfig(): Config {
  const route = getRoute();
  const fluent = getFluentChainForNetwork("mainnet");
  const rpc = custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method === "eth_getCode") return "0x";
      if (method === "eth_getBalance") return word(parseEther("1"));
      if (method === "eth_call") {
        const [{ data }] = params as [{ data?: Hex }];
        // `allowance(address,address)`; every other read is a balance.
        if (!data?.startsWith("0xdd62ed3e")) return word(1_000_000_000n);
        if (allowance === undefined) throw new Error("the allowance read failed");
        return word(allowance);
      }
      throw new Error(`${method} is not answered in this test`);
    },
  });
  return createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: rpc, [route.source.id]: rpc },
    connectors: [mock({ accounts: [WALLET] })],
    multiInjectedProviderDiscovery: false,
  });
}

/** Renders the form, connects `WALLET` on the source chain and types 40 USDC. */
async function renderDepositOf40Usdc(passport = false) {
  const route = getRoute();
  const config = widgetConfig();
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <PassportSession.Provider
          value={
            passport
              ? {
                  subject: WALLET,
                  api: "https://service.test",
                  getAuthToken: async () => "session",
                }
              : undefined
          }
        >
          <BridgeWalletPicker route={route}>
            <BridgeForm route={route} network="mainnet" onOpenPortal={vi.fn()} />
          </BridgeWalletPicker>
        </PassportSession.Provider>
      </QueryClientProvider>
    </WagmiProvider>,
  );
  const [connector] = config.connectors;
  if (!connector) throw new Error("the config registers no connector");
  await act(async () => {
    await connect(config, { connector, chainId: route.source.id });
  });
  fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
  fireEvent.click(screen.getByRole("option", { name: /USDC/ }));
  fireEvent.change(await screen.findByLabelText("Amount to deposit in USDC"), {
    target: { value: "40" },
  });
  // The quote is in once the form names what the solver keeps of it.
  await screen.findByText("1 USDC", undefined, { timeout: 3_000 });
}

beforeEach(() => {
  allowance = 0n;
  fillSeconds = 60;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/subsidies/quote")
        ? Response.json({
            eligible: true,
            quote_id: "q1",
            expires_at: "2027-01-15T12:01:00Z",
            policy_version: 3,
            original_fee_usd_cents: 100,
            covered_usd_cents: 100,
            user_fee_usd_cents: 0,
            remaining: 1,
            resets_at: "2027-02-01T00:00:00Z",
            mode: "reimbursement",
            reason: null,
          })
        : String(input).endsWith("/quote") && typeof init?.body === "string"
          ? orderQuote(JSON.parse(init.body) as OrderQuoteRequest)
          : new Response("{}", { status: 200 }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeForm's note on an Order deposit", () => {
  it("quotes a free Order deposit against the provider reference and the USDC solver fee", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    await renderDepositOf40Usdc(true);
    expect(await screen.findByText(/Estimated net fee \$0.00/)).toBeTruthy();
    const quote = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith("/subsidies/quote"));
    expect(JSON.parse(String(quote?.[1]?.body))).toMatchObject({
      route: "m0",
      provider_quote_id: "provider-1",
      fee_atomic: "1000000",
      fee_asset: USDC.toLowerCase(),
      amount_atomic: "40000000",
    });
  });
  it("says the wallet asks twice while the order book's allowance falls short", async () => {
    await renderDepositOf40Usdc();

    expect(
      await screen.findByText(
        "You'll confirm twice in your wallet: approve USDC, then deposit. " +
          "Your USDnr arrives on Fluent in about a minute.",
      ),
    ).toBeTruthy();
  });

  it("names the deposit alone once the allowance covers the amount", async () => {
    allowance = 40_000_000n;
    await renderDepositOf40Usdc();

    expect(
      await screen.findByText(
        "You'll confirm the deposit in your wallet. Your USDnr arrives on Fluent in about a minute.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/confirm twice/)).toBeNull();
  });

  it("promises neither count while the allowance cannot be read", async () => {
    allowance = undefined;
    await renderDepositOf40Usdc();

    expect(
      await screen.findByText(
        "You'll confirm the deposit in your wallet, after an approval of USDC if it needs one. " +
          "Your USDnr arrives on Fluent in about a minute.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/confirm twice/)).toBeNull();
  });

  it("gives the solver's own estimate of the arrival", async () => {
    fillSeconds = 240;
    await renderDepositOf40Usdc();

    expect(
      await screen.findByText(/Your USDnr arrives on Fluent in about 4 minutes\./),
    ).toBeTruthy();
  });
});
