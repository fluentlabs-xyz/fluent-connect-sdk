/**
 * @vitest-environment jsdom
 *
 * A Withdrawal on the Bridge page: the page offers it beside the Deposit, names the External
 * wallet's address it is paid out to on Ethereum, and has the Widget account send it.
 *
 * Fakes:
 * - the JSON-RPC endpoints of both chains as the page's wagmi config reads them, a
 *   `viem@2.52.0` `custom()` transport answering the wallet's code, the balances, the fee and
 *   FluxFlow's quoter through Multicall3's `aggregate3`;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, connected on Ethereum;
 * - `fetch`, carrying Fluent's JSON-RPC for the fee and the quoter read at the press, as
 *   `viem@2.52.0`'s `http` transport sends it, the order API's `POST /quote` for USDnr leaving
 *   Fluent, Passport subsidy requests, and answering the price reads and the Order deposit probe;
 * - the batch API the widget hands `useFluentWithdrawal`, recording each operation.
 *
 * `Request` is Node's own, minus the `signal`: viem builds one beside each `fetch`, and Node 24's
 * undici refuses jsdom's `AbortSignal` as another realm's. In a browser both share one realm.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  concatHex,
  custom,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  multicall3Abi,
  padHex,
  parseEther,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import type { FluentWidgetConfig } from "../core/config";
import { getFluentChainForNetwork } from "../core/network";
import { fluentSwapQuoterAbi } from "../swap/abi";
import { getFluentSwapContracts } from "../swap/contracts";
import type {
  FluentBatchApi,
  FluentBatchOperation,
  FluentBatchOperationInput,
} from "../widget/batchOperation";
import { useFluentWithdrawal } from "../widget/hooks/useFluentWithdrawal";
import { PassportSession } from "./passportSubsidy";
import { BridgeScreen } from "./BridgeScreen";
import { getFluentBridgeRoute, type FluentBridgeRoute } from "./route";

const WALLET = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const FLUENT_ID = getAddress("0x1ccF23916C572379630b067e9a0CbBddb56C5e72");
const SENT_HASH = `0x${"aa".repeat(32)}` as Hash;
const FEE = 123_069_233_100_000n;

const mainnetRoute = getFluentBridgeRoute("mainnet");
if (!mainnetRoute?.withdrawal) throw new Error("mainnet has no withdrawal contracts");
const route: FluentBridgeRoute = mainnetRoute;
const contracts = mainnetRoute.withdrawal;

const swapContracts = getFluentSwapContracts("mainnet");
if (!swapContracts) throw new Error("mainnet has no swap contracts");
const { router: swapRouter, multicall } = swapContracts;
/** What every account holds of every ERC-20 when a test starts. */
const TOKEN_BALANCE = parseEther("100");
/** What every account holds of every ERC-20 now; a test moves it. */
let tokenBalance = TOKEN_BALANCE;
/** How many smallest units of a token FluxFlow's 0.3% pool takes for one wei: 0.00002 ETH a BLEND. */
const TOKEN_UNITS_PER_WEI = 50_000n;

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

const USDNR = getAddress("0xD48e565561416dE59DA1050ED70b8d75e8eF28f9");
const USDC = getAddress("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
const ORDER_BOOK = getAddress("0xe39B012AB3b20E94a9beEa557eB0DE4171D4D3E4");
/** What the solver keeps of an order leaving Fluent, whatever its size: five USDnr. */
const SOLVER_FEE = 5_000_000n;
/** What the solver keeps of an order of `amountIn`; flat unless a test prices it otherwise. */
let solverFeeOf: (amountIn: bigint) => bigint = () => SOLVER_FEE;
/** The solver's estimate of the time to fill, in seconds. */
let fillSeconds = 60;

type OrderQuoteRequest = {
  route: { source: { chain: string; address: Address }; destination: { chain: string } };
  amountIn: string;
  sender: Address;
  recipient: Address;
};

/**
 * `POST /quote` as the order API answers it for USDnr leaving Fluent: an approval of the amount
 * to the order book, then the order, whose words name the amounts, the recipient and, last, the
 * sender; `NoQuotesAvailable` for an amount the solver's fee would swallow. An order towards
 * Fluent gets the empty answer the Deposit form's probe takes for no route.
 */
function orderQuote(request: OrderQuoteRequest): Response {
  if (request.route.source.chain !== "Fluent") return new Response("{}", { status: 200 });
  const amountIn = BigInt(request.amountIn);
  const solverFee = solverFeeOf(amountIn);
  if (amountIn <= solverFee) {
    return new Response(JSON.stringify({ code: "NoQuotesAvailable", message: "No quotes" }), {
      status: 404,
    });
  }
  const amountOut = amountIn - solverFee;
  const evm = (to: Address, data: Hex) => ({
    provider: "limit-order",
    data: { type: "evm", chain: "Fluent", chainId: 25363, to, data, value: "0" },
  });
  const order = concatHex([
    "0x3c48b0a2",
    word(1n) as Hex,
    word(0x6b15b525n) as Hex,
    padHex(USDNR, { size: 32 }),
    padHex(USDC, { size: 32 }),
    word(amountIn) as Hex,
    word(amountOut) as Hex,
    padHex(request.recipient, { size: 32 }),
    padHex("0x12E9B6C507Ed27eaE9Cc55910B862de26925827B", { size: 32 }),
    padHex(request.sender, { size: 32 }),
  ]);
  const quote = {
    route: {
      source: { chain: "Fluent", address: USDNR },
      destination: { chain: "Ethereum", address: USDC },
    },
    amountIn: request.amountIn,
    recipient: request.recipient,
    amountOut: amountOut.toString(),
    estFillTime: fillSeconds,
    payloads: [
      evm(
        USDNR,
        encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [ORDER_BOOK, amountIn],
        }),
      ),
      evm(ORDER_BOOK, order),
    ],
  };
  return new Response(JSON.stringify([quote]), { status: 200 });
}

/**
 * Multicall3's `aggregate3` as FluxFlow's quoter answers it: the direct 0.3% route prices at a
 * flat rate, and every other route reverts, as a route through pools that do not exist does.
 */
function quoterMulticall(data: Hex): Hex {
  const { args } = decodeFunctionData({ abi: multicall3Abi, data });
  const [calls] = args as unknown as [readonly { callData: Hex }[]];
  const results = calls.map(({ callData }) => {
    const call = decodeFunctionData({ abi: fluentSwapQuoterAbi, data: callData });
    return call.functionName === "quoteExactInputSingle" && call.args[0].fee === 3_000
      ? {
          success: true,
          returnData: encodeFunctionResult({
            abi: fluentSwapQuoterAbi,
            functionName: "quoteExactInputSingle",
            result: [call.args[0].amountIn / TOKEN_UNITS_PER_WEI, 0n, 0, 0n],
          }),
        }
      : { success: false, returnData: "0x" as Hex };
  });
  return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
}

/** A contract read of either chain: the quoter, an ERC-20 balance, or the bridge's fee. */
function contractRead({ to, data }: { to?: Address; data?: Hex }): Hex | string {
  if (to?.toLowerCase() === multicall.toLowerCase() && data) return quoterMulticall(data);
  // `balanceOf(address)`.
  if (data?.startsWith("0x70a08231")) return word(tokenBalance);
  return word(FEE);
}

/**
 * The page's wagmi config for a `WALLET` that holds `code` on both chains, where every account
 * holds `ethBalance`.
 */
function widgetConfig(code: Hex, ethBalance: bigint): Config {
  const fluent = getFluentChainForNetwork("mainnet");
  const rpc = custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method === "eth_getCode") return code;
      if (method === "eth_getBalance") return word(ethBalance);
      if (method === "eth_call") return contractRead((params as [{ to: Address; data: Hex }])[0]);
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

/** A stand-in batch API for `account`, recording each operation and mining every send. */
function widgetStub(account: { address: Address; type: "smart" | "eoa" }) {
  const created: FluentBatchOperationInput[] = [];
  const widget = {
    account: { ...account, connected: true, executionReady: true },
    createBatchOp(input: FluentBatchOperationInput) {
      created.push(input);
      return {
        ...input,
        encodedCalls: [],
        canExecute: true,
        execute: async () => ({
          hash: SENT_HASH,
          hashes: [SENT_HASH],
          atomic: true,
          sponsored: false,
        }),
      } as unknown as FluentBatchOperation;
    },
  } as unknown as FluentBatchApi;
  return { widget, created };
}

const CONFIG: FluentWidgetConfig = {
  appId: `app_${"0".repeat(32)}`,
  privyClientId: "client-test",
  network: "mainnet",
};

const track = vi.fn();
const refreshBalances = vi.fn();

/** The Bridge page as the widget mounts it, with the Withdrawal held above it. */
function Page({
  widget,
  offerWithdrawal,
  gasSymbol,
}: {
  widget: FluentBatchApi;
  offerWithdrawal: boolean;
  gasSymbol: string;
}) {
  const withdrawal = useFluentWithdrawal({
    widget,
    network: "mainnet",
    gasSymbol,
    track,
    refreshBalances,
  });
  return (
    <BridgeScreen
      config={CONFIG}
      recipient={widget.account.type === "smart" ? widget.account.address : undefined}
      track={track}
      withdrawal={offerWithdrawal ? withdrawal : undefined}
    />
  );
}

/**
 * Renders the page for `account` and, unless told not to, connects `WALLET` on Ethereum:
 * `WagmiProvider` drops the connections a config holds when it mounts without reconnecting.
 */
async function renderPage({
  passport = false,
  account = { address: FLUENT_ID, type: "smart" as const },
  code = "0x" as Hex,
  ethBalance = parseEther("1"),
  connectWallet = true,
  offerWithdrawal = true,
  gasSymbol = "ETH",
}: {
  passport?: boolean;
  account?: { address: Address; type: "smart" | "eoa" };
  code?: Hex;
  ethBalance?: bigint;
  connectWallet?: boolean;
  offerWithdrawal?: boolean;
  /** The Gas token in User settings. */
  gasSymbol?: string;
} = {}) {
  const config = widgetConfig(code, ethBalance);
  const stub = widgetStub(account);
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <PassportSession.Provider
          value={
            passport
              ? {
                  subject: account.address,
                  api: "https://service.test",
                  getAuthToken: async () => "session",
                }
              : undefined
          }
        >
          <Page widget={stub.widget} offerWithdrawal={offerWithdrawal} gasSymbol={gasSymbol} />
        </PassportSession.Provider>
      </QueryClientProvider>
    </WagmiProvider>,
  );
  if (connectWallet) {
    const [connector] = config.connectors;
    if (!connector) throw new Error("the config registers no connector");
    await act(async () => {
      await connect(config, { connector, chainId: route.source.id });
    });
  }
  return stub;
}

const openWithdraw = () => fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));

/** Opens the Withdrawal form, which starts on USDnr on mainnet, and picks `symbol` on it. */
function openWithdrawOf(symbol: "ETH" | "BLEND" | "USDnr") {
  openWithdraw();
  fireEvent.click(screen.getByRole("button", { name: "Token to withdraw" }));
  fireEvent.click(screen.getByRole("option", { name: new RegExp(symbol) }));
  return screen.getByLabelText(`Amount to withdraw in ${symbol}`);
}

/** The "Withdraw to" row's value, as a person reads it. */
const withdrawTo = () => screen.getByText("Withdraw to").parentElement?.parentElement?.textContent;

/** Node's `Request`, which takes the rest of jsdom's `RequestInit` as it is. */
class SignalFreeRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, { ...init, signal: undefined });
  }
}

const eligible = {
  eligible: true,
  quote_id: "q1",
  expires_at: "2027-01-15T12:01:00Z",
  policy_version: 3,
  original_fee_usd_cents: 500,
  covered_usd_cents: 400,
  user_fee_usd_cents: 100,
  remaining: 1,
  resets_at: "2027-02-01T00:00:00Z",
  mode: "reimbursement",
  reason: null,
};
let reason: string | undefined;
let conflict = false;
beforeEach(() => {
  conflict = false;
  reason = undefined;
  tokenBalance = TOKEN_BALANCE;
  solverFeeOf = () => SOLVER_FEE;
  fillSeconds = 60;
  vi.stubGlobal("Request", SignalFreeRequest);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/subsidies/quote"))
        return Response.json(
          reason
            ? { eligible: false, reason, remaining: 0, resets_at: eligible.resets_at }
            : eligible,
        );
      if (String(input).endsWith("/subsidies/confirm"))
        return conflict
          ? Response.json({ reason: "requote_required" }, { status: 409 })
          : Response.json({
              authorization_id: "a1",
              remaining: 0,
              expires_at: "2027-01-15T12:02:00Z",
            });
      if (String(input).endsWith("/subsidies/submissions"))
        return Response.json({ status: "pending" }, { status: 202 });
      if (String(input).endsWith("/api/m0/quote") && typeof init?.body === "string") {
        return orderQuote(JSON.parse(init.body) as OrderQuoteRequest);
      }
      const request =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as {
              id?: number;
              method?: string;
              params?: [{ to: Address; data: Hex }];
            })
          : {};
      // Fluent's JSON-RPC, asked for the fee and its price at the press; anything else is a
      // price read or the Order deposit probe, which an empty answer satisfies.
      if (request.method === "eth_call" && request.params) {
        const result = contractRead(request.params[0]);
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeScreen with a Withdrawal held above it", () => {
  it.each(["quota_exhausted", "unsupported_route", "disabled"])(
    "offers ordinary pricing when Passport replies %s",
    async (value) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
      reason = value;
      await renderPage({ passport: true });
      fireEvent.change(openWithdrawOf("ETH"), { target: { value: "0.5" } });
      expect(await screen.findByText(/Standard fee applies/)).toBeTruthy();
      expect(screen.getByText(/0 monthly uses left/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Withdraw to Ethereum" }));
      expect(await screen.findByText("Funds on the way")).toBeTruthy();
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/confirm"))).toBe(
        false,
      );
    },
  );
  it("ignores an eligible quote that arrives after the amount changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    const network = vi.mocked(fetch).getMockImplementation();
    if (!network) throw new Error("Missing HTTP fixture");
    let deliver: ((value: Response) => void) | undefined;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).endsWith("/subsidies/quote") && !deliver)
        return new Promise<Response>((resolve) => {
          deliver = resolve;
        });
      return network(url, init);
    });
    await renderPage({ passport: true });
    const input = openWithdrawOf("ETH");
    fireEvent.change(input, { target: { value: "0.5" } });
    await vi.waitFor(() => expect(deliver).toBeDefined());
    reason = "quota_exhausted";
    fireEvent.change(input, { target: { value: "0.4" } });
    await screen.findByText(/Monthly allowance used/);
    await act(async () => deliver?.(Response.json(eligible)));
    expect(screen.queryByText(/Projected reimbursement/)).toBeNull();
    expect(screen.getByText(/Monthly allowance used/)).toBeTruthy();
  });
  it("requires a second press at the standard fee when confirmation is unavailable", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    await renderPage({ passport: true });
    fireEvent.change(openWithdrawOf("ETH"), { target: { value: "0.5" } });
    await screen.findByText(/Estimated net fee/);
    const network = vi.mocked(fetch).getMockImplementation();
    if (!network) throw new Error("Missing HTTP fixture");
    vi.mocked(fetch).mockImplementation((url, init) =>
      String(url).endsWith("/confirm")
        ? Promise.resolve(new Response(null, { status: 503 }))
        : network(url, init),
    );
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Withdraw to Ethereum" }));
    submit();
    expect(await screen.findByText(/Standard fee applies/)).toBeTruthy();
    expect(screen.queryByText("Funds on the way")).toBeNull();
    submit();
    expect(await screen.findByText("Funds on the way")).toBeTruthy();
  });
  it("pauses a stale Passport withdrawal until the user accepts the refreshed fee", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    const { created } = await renderPage({ passport: true });
    fireEvent.change(openWithdrawOf("ETH"), { target: { value: "0.5" } });
    expect(await screen.findByText(/Estimated net fee \$1.00/)).toBeTruthy();
    expect(screen.getByText("Upfront fee $5.00")).toBeTruthy();
    expect(screen.getByText("Projected reimbursement $4.00")).toBeTruthy();
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Withdraw to Ethereum" }));
    conflict = true;
    submit();
    expect(await screen.findByText(/Terms updated/)).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/submissions"))).toBe(
      false,
    );
    conflict = false;
    submit();
    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(created.at(-1)?.calls).toMatchObject([{ value: parseEther("0.5") + FEE }]);
    const reports = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/submissions"));
    const confirmations = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/confirm"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]).toMatchObject({
      operation_id: expect.any(String),
      direction: "withdrawal",
      fee_atomic: FEE.toString(),
      sender: FLUENT_ID,
      recipient: WALLET,
    });
    expect(confirmations[1]).toEqual(confirmations[0]);
    expect(reports).toHaveLength(1);
    expect(JSON.parse(String(reports[0]?.[1]?.body))).toMatchObject({
      authorization_id: "a1",
      tx_hash: SENT_HASH,
    });
  });
  it("quotes the remaining allowance and confirms a new operation for an identical Withdrawal", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    const network = vi.mocked(fetch).getMockImplementation();
    if (!network) throw new Error("Missing HTTP fixture");
    let quotes = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/subsidies/quote")) {
        quotes++;
        return Response.json({ ...eligible, quote_id: `q${quotes}`, remaining: 3 - quotes });
      }
      return network(url, init);
    });
    await renderPage({ passport: true });
    fireEvent.change(openWithdrawOf("ETH"), { target: { value: "0.5" } });
    const submit = () =>
      fireEvent.click(screen.getByRole("button", { name: "Withdraw to Ethereum" }));
    await screen.findByText(/2 monthly uses left/);
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Make another withdrawal" }));
    await screen.findByText(/1 monthly use left/);
    expect(screen.queryByText(/Terms updated/)).toBeNull();
    submit();
    await screen.findByText("Funds on the way");
    const confirmations = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/confirm"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(confirmations.map((body) => body.quote_id)).toEqual(["q1", "q2"]);
    expect(confirmations[1].operation_id).toEqual(expect.any(String));
    expect(confirmations[1].operation_id).not.toBe(confirmations[0].operation_id);
  });

  it("opens on the Deposit and switches to the Withdrawal form", async () => {
    await renderPage();

    expect(screen.getByRole("button", { name: "Deposit" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByLabelText(/Amount to deposit in/)).toBeTruthy();

    openWithdraw();

    // On mainnet it opens on USDnr, the token most Deposits land as.
    expect(screen.getByLabelText("Amount to withdraw in USDnr")).toBeTruthy();
    expect(screen.queryByLabelText(/Amount to deposit in/)).toBeNull();
  });

  it("has a Fluent ID send the Withdrawal to the wallet connected beside it", async () => {
    const { created } = await renderPage();
    const input = openWithdrawOf("ETH");

    expect(await screen.findByText("Your wallet on Ethereum")).toBeTruthy();
    expect(withdrawTo()).toContain("0x8077...A4Df");

    fireEvent.change(input, { target: { value: "0.5" } });
    const press = await screen.findByRole("button", { name: "Withdraw to Ethereum" });
    await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(created).toHaveLength(1);
    expect(created[0]?.calls).toMatchObject([
      { to: contracts.nativeGateway, value: parseEther("0.5") + FEE, args: [WALLET] },
    ]);
  });

  it("pays an External wallet that is the Widget account at its own address", async () => {
    await renderPage({ account: { address: WALLET, type: "eoa" } });
    openWithdraw();

    expect(await screen.findByText("Your wallet on Ethereum")).toBeTruthy();
    expect(withdrawTo()).toContain("0x8077...A4Df");
    expect(screen.queryByRole("button", { name: "Disconnect wallet" })).toBeNull();
  });

  it("refuses more than the account holds once the fee and the gas reserve are kept", async () => {
    await renderPage();
    const input = openWithdrawOf("ETH");
    await screen.findByText("Your wallet on Ethereum");

    fireEvent.change(input, { target: { value: "1" } });

    expect(await screen.findByText(/^Maximum 0\.9996\d* ETH$/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Withdraw to Ethereum" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  /** Opens the Withdrawal form on BLEND for an account holding a hundred of it. */
  async function openBlend() {
    const input = openWithdrawOf("BLEND");
    await screen.findByText("Your wallet on Ethereum");
    return input;
  }

  it("pays the bridge fee out of the BLEND a Fluent ID withdraws when its ETH falls short", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
    const { created } = await renderPage({ passport: true, ethBalance: parseEther("0.0001") });
    const input = await openBlend();

    // At 0.00002 ETH a BLEND the fee costs 6.246227 BLEND.
    expect(await screen.findByText("≈ 6.246227 BLEND")).toBeTruthy();

    // "Max" keeps the fee's budget, five percent above its cost, out of the hundred BLEND.
    fireEvent.click(screen.getByRole("button", { name: "Max" }));
    expect((input as HTMLInputElement).value).toBe("93.441461220977386934");

    fireEvent.change(input, { target: { value: "10" } });
    const press = screen.getByRole("button", { name: "Withdraw to Ethereum" });
    await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(created[0]?.calls.map((call) => call.label)).toEqual([
      "Approve 6.246227 BLEND",
      "Swap 6.246227 BLEND for ETH to pay the bridge fee",
      "Withdraw 10 BLEND to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum",
    ]);
    // BLEND itself for the approval, FluxFlow's router, then the bridge's gateway.
    expect(created[0]?.calls.map((call) => getAddress(call.to))).toEqual([
      getAddress("0x1385B8f55A84f2BdA13EeD4099d29Eae03d553b2"),
      swapRouter,
      contracts.erc20Gateway,
    ]);
    expect(created[0]?.calls[2]?.value).toBe(FEE);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/confirm"))).toBe(
      true,
    );
  });

  it("refuses more BLEND than the account holds once the fee's budget is kept", async () => {
    await renderPage({ ethBalance: parseEther("0.0001") });
    const input = await openBlend();
    await screen.findByText("≈ 6.246227 BLEND");

    fireEvent.change(input, { target: { value: "95" } });

    expect(await screen.findByText("Maximum 93.441461220977386934 BLEND")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Withdraw to Ethereum" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("keeps the gas reserve's worth of BLEND when a Fluent ID pays its gas in BLEND", async () => {
    await renderPage({ gasSymbol: "BLEND" });
    const input = await openBlend();

    // At 0.00002 ETH a BLEND the reserve of 0.0002 ETH costs 10.150753 BLEND.
    const max = screen.getByRole("button", { name: "Max" });
    await vi.waitFor(() => expect((max as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(max);
    expect((input as HTMLInputElement).value).toBe("89.849246231155778894");

    fireEvent.change(input, { target: { value: "95" } });
    expect(await screen.findByText(/^Maximum 89\.849246\d* BLEND$/)).toBeTruthy();
  });

  it("shows what the account holds after a Withdrawal when another one is started", async () => {
    await renderPage();
    const input = await openBlend();
    expect(await screen.findByText("100 BLEND")).toBeTruthy();

    fireEvent.change(input, { target: { value: "10" } });
    const press = screen.getByRole("button", { name: "Withdraw to Ethereum" });
    await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
    tokenBalance = parseEther("90");
    await act(async () => {
      fireEvent.click(press);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Make another withdrawal" }));

    expect(await screen.findByText("90 BLEND")).toBeTruthy();
  });

  it("asks an External wallet whose ETH falls short of the bridge fee to add ETH", async () => {
    const { created } = await renderPage({
      account: { address: WALLET, type: "eoa" },
      ethBalance: parseEther("0.0001"),
    });
    const input = await openBlend();

    fireEvent.change(input, { target: { value: "10" } });

    expect(
      await screen.findByText(
        "The bridge fee is about 0.0001230692331 ETH, and this wallet holds 0.0001 ETH on " +
          "Fluent Mainnet. Add ETH to it to withdraw BLEND.",
      ),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Withdraw to Ethereum" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(created).toEqual([]);
  });

  /** Opens the Withdrawal form on USDnr, once the order API has answered for the pair. */
  async function openUsdnr() {
    openWithdraw();
    await screen.findByText("Your wallet on Ethereum");
    // Offered at once and usable once the order API has answered for the pair.
    await screen.findByRole("button", { name: "Token to receive" });
    return screen.getByLabelText("Amount to withdraw in USDnr");
  }

  it("pays a USDnr Withdrawal out as USDC through the order the service quoted", async () => {
    // No ETH at all: the solver keeps its fee out of the amount, and the bridge is paid nothing.
    const { created } = await renderPage({ passport: true, ethBalance: 0n });
    const input = await openUsdnr();
    expect(screen.getByRole("button", { name: "Token to receive" }).textContent).toContain("USDC");

    fireEvent.change(input, { target: { value: "40" } });

    expect(await screen.findByText("5 USDnr", undefined, { timeout: 3_000 })).toBeTruthy();
    expect(screen.getByText("Solver fee")).toBeTruthy();
    expect(screen.queryByText("Passport subsidy")).toBeNull();
    expect(screen.getByText("about a minute")).toBeTruthy();
    expect(
      screen.getByText(
        "A solver pays out USDC to your wallet on Ethereum, usually within a minute.",
      ),
    ).toBeTruthy();
    // Five USDnr for the 40 typed and for the amount the form probed the pair with.
    expect(
      screen.getByText(
        "The solver fee is a flat 5 USDnr at any amount. Larger withdrawals cost less per dollar.",
      ),
    ).toBeTruthy();
    const press = screen.getByRole("button", { name: "Withdraw to Ethereum" });
    await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(created[0]?.calls.map((call) => [call.label, call.to, call.value])).toEqual([
      ["Approve 40 USDnr", USDNR, 0n],
      [
        "Withdraw 40 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum as 35 USDC",
        ORDER_BOOK,
        0n,
      ],
    ]);
    // The order was asked for the Fluent ID, to be paid to the wallet beside it.
    const asked = vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([url]) => String(url).endsWith("/api/m0/quote"))
      .map(([, init]) => JSON.parse(String(init?.body)) as OrderQuoteRequest)
      .find((request) => request.amountIn === "40000000");
    expect(asked).toMatchObject({
      route: {
        source: { chain: "Fluent", address: USDNR },
        destination: { chain: "Ethereum", address: USDC.toLowerCase() },
      },
      sender: FLUENT_ID,
      recipient: WALLET,
    });
  });

  it("states the quoted fee and the solver's own estimate when the fee grows with the amount", async () => {
    solverFeeOf = (amountIn) => amountIn / 10n;
    fillSeconds = 180;
    await renderPage();
    const input = await openUsdnr();

    fireEvent.change(input, { target: { value: "40" } });

    expect(
      await screen.findByText("The solver fee for this withdrawal is 4 USDnr.", undefined, {
        timeout: 3_000,
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/flat/)).toBeNull();
    expect(screen.getByText("about 3 minutes")).toBeTruthy();
    expect(
      screen.getByText(
        "A solver pays out USDC to your wallet on Ethereum, usually within 3 minutes.",
      ),
    ).toBeTruthy();
  });

  it("says no solver takes an amount its fee would leave nothing of", async () => {
    await renderPage();
    const input = await openUsdnr();

    fireEvent.change(input, { target: { value: "3" } });

    expect(
      await screen.findByText(
        "No solver takes this amount right now: its fee would leave nothing to pay out. " +
          "Withdraw more, or receive USDnr instead.",
        undefined,
        { timeout: 3_000 },
      ),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Withdraw to Ethereum" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("sends USDnr itself over the fast path when the person picks it to receive", async () => {
    const { created } = await renderPage();
    await openUsdnr();

    fireEvent.click(screen.getByRole("button", { name: "Token to receive" }));
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options.join(" ")).toMatch(
      /USDC.*Arrives in about a minute.*USDnr.*Arrives in a few minutes/,
    );
    fireEvent.click(screen.getByRole("option", { name: /USDnr/ }));

    expect(await screen.findByText("Settlement fee")).toBeTruthy();
    // The list took the form's place, so the amount field is a new one.
    fireEvent.change(screen.getByLabelText("Amount to withdraw in USDnr"), {
      target: { value: "40" },
    });
    const press = await screen.findByRole("button", { name: "Withdraw to Ethereum" });
    await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(created[0]?.calls.map((call) => call.label)).toEqual([
      "Approve 40 USDnr",
      "Withdraw 40 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum",
    ]);
  });

  it("does not pay a wallet that is a smart contract, and points to the Portal", async () => {
    const { created } = await renderPage({ code: "0x6080604052" });
    openWithdraw();

    expect(await screen.findByText("This wallet cannot receive the withdrawal")).toBeTruthy();
    expect(withdrawTo()).toContain("No wallet");
    expect(screen.getByRole("button", { name: "Open Fluent Portal" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw to Ethereum" })).toBeNull();
    expect(created).toHaveLength(0);
  });

  it("asks a Fluent ID with no wallet beside it to connect the one that is paid", async () => {
    await renderPage({ connectWallet: false });
    openWithdraw();

    expect(
      screen.getByText(/Connect the wallet that receives the withdrawal on Ethereum/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect a wallet" })).toBeTruthy();
    expect(withdrawTo()).toContain("No wallet");
  });

  it("lists ETH, BLEND and USDnr to withdraw, and not USDC", async () => {
    await renderPage();
    openWithdraw();

    fireEvent.click(screen.getByRole("button", { name: "Token to withdraw" }));

    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toHaveLength(3);
    expect(options.join(" ")).toMatch(/ETH.*BLEND.*USDnr/);
    expect(options.join(" ")).not.toContain("USDC");
  });
});

describe("BridgeScreen with no Withdrawal to hold", () => {
  it("offers the Deposit alone", async () => {
    await renderPage({ offerWithdrawal: false });

    expect(screen.getByLabelText(/Amount to deposit in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});
