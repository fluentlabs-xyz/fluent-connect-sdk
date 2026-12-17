/**
 * @vitest-environment jsdom
 *
 * A Fluent swap on the Bridge page: the page offers the Swap form where FluxFlow is deployed,
 * prices the pair, and has the picked account send the swap: the Fluent ID as one Batch
 * operation, the External wallet as a transaction per call.
 *
 * Fakes:
 * - Fluent's JSON-RPC endpoint as the page's wagmi config reads it, a `viem@2.52.0` `custom()`
 *   transport answering the balances;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, left unconnected;
 * - `fetch`, carrying Fluent's JSON-RPC for FluxFlow's quoter through Multicall3's
 *   `aggregate3` and for the receipts of an External wallet's transactions, as `viem@2.52.0`'s
 *   `http` transport sends it, and answering the price reads;
 * - the batch API the widget hands `useFluentSwap`, recording each operation;
 * - the External wallet beside a Fluent ID, a `viem@2.52.0` `WalletClient` reduced to
 *   `sendTransaction`, recording each transaction.
 *
 * `Request` is Node's own, minus the `signal`: viem builds one beside each `fetch`, and Node 24's
 * undici refuses jsdom's `AbortSignal` as another realm's. In a browser both share one realm.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  multicall3Abi,
  parseEther,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import type { FluentWidgetConfig } from "../core/config";
import { getFluentChainForNetwork, type FluentWidgetNetwork } from "../core/network";
import type { FluentExternalWalletState } from "../core/types";
import { fluentSwapQuoterAbi } from "../swap/abi";
import { FLUENT_SWAP_FORM_OP_ID } from "../swap/calls";
import { getFluentSwapContracts } from "../swap/contracts";
import type {
  FluentBatchApi,
  FluentBatchOperation,
  FluentBatchOperationInput,
} from "../widget/batchOperation";
import { useFluentSwap } from "../widget/hooks/useFluentSwap";
import { FluentReviewRejectedError } from "../widget/reviewRejected";
import { BridgeScreen } from "./BridgeScreen";
import { getFluentBridgeRoute } from "./route";

const WALLET = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const FLUENT_ID = getAddress("0x1ccF23916C572379630b067e9a0CbBddb56C5e72");
const SENT_HASH = `0x${"aa".repeat(32)}` as Hash;
const USDNR = getAddress("0xD48e565561416dE59DA1050ED70b8d75e8eF28f9");

const swapContracts = getFluentSwapContracts("mainnet");
if (!swapContracts) throw new Error("mainnet has no swap contracts");
const { router, multicall } = swapContracts;

/** What the account holds of every ERC-20, in the token's smallest unit: a hundred USDnr. */
const TOKEN_BALANCE = 100_000_000n;
/** How many smallest units of the bought token the quoter pays for one of the sold. */
const UNITS_OUT_PER_UNIT_IN = 2n;
/** Whether FluxFlow has a pool for the pair; a test turns it off. */
let poolExists = true;

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

/**
 * Multicall3's `aggregate3` as FluxFlow's quoter answers it: the direct 0.3% route prices at a
 * flat rate, and every other route reverts, as a route through pools that do not exist does.
 */
function quoterMulticall(data: Hex): Hex {
  const { args } = decodeFunctionData({ abi: multicall3Abi, data });
  const [calls] = args as unknown as [readonly { callData: Hex }[]];
  const results = calls.map(({ callData }) => {
    const call = decodeFunctionData({ abi: fluentSwapQuoterAbi, data: callData });
    return poolExists && call.functionName === "quoteExactInputSingle" && call.args[0].fee === 3_000
      ? {
          success: true,
          returnData: encodeFunctionResult({
            abi: fluentSwapQuoterAbi,
            functionName: "quoteExactInputSingle",
            result: [call.args[0].amountIn * UNITS_OUT_PER_UNIT_IN, 0n, 0, 0n],
          }),
        }
      : { success: false, returnData: "0x" as Hex };
  });
  return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
}

/** A contract read of Fluent: the quoter, or an ERC-20 balance. */
function contractRead({ to, data }: { to?: Address; data?: Hex }): Hex | string {
  if (to?.toLowerCase() === multicall.toLowerCase() && data) return quoterMulticall(data);
  return word(TOKEN_BALANCE);
}

/** The page's wagmi config, where every account holds `ethBalance`. */
function widgetConfig(network: FluentWidgetNetwork, ethBalance: bigint): Config {
  const route = getFluentBridgeRoute(network);
  if (!route) throw new Error(`${network} has no bridge route`);
  const fluent = getFluentChainForNetwork(network);
  const rpc = custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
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

/** A stand-in batch API for `account`, recording each operation and answering as `execute` does. */
function widgetStub(
  account: { address: Address; type: "smart" | "eoa" },
  execute: () => Promise<unknown>,
) {
  const created: FluentBatchOperationInput[] = [];
  const widget = {
    account: { ...account, connected: true, executionReady: true },
    createBatchOp(input: FluentBatchOperationInput) {
      created.push(input);
      return {
        ...input,
        encodedCalls: [],
        canExecute: true,
        execute,
      } as unknown as FluentBatchOperation;
    },
  } as unknown as FluentBatchApi;
  return { widget, created };
}

const track = vi.fn();
const refreshBalances = vi.fn();

/**
 * An External wallet connected beside a Fluent ID, recording what it is asked to send and
 * answering each with `SENT_HASH`.
 */
function walletBeside() {
  const sent: { to: Address; data: Hex; value: bigint }[] = [];
  // Safe: a swap reads only these members of the External wallet.
  const wallet = {
    configured: true,
    connected: true,
    address: WALLET,
    walletClient: {
      account: { address: WALLET },
      sendTransaction: async (transaction: { to: Address; data: Hex; value: bigint }) => {
        sent.push({ to: transaction.to, data: transaction.data, value: transaction.value });
        return SENT_HASH;
      },
    },
    switchChain: async () => {},
  } as unknown as FluentExternalWalletState;
  return { wallet, sent };
}

/** The Bridge page as the widget mounts it, with the Fluent swap held above it. */
function Page({
  widget,
  network,
  wallet,
}: {
  widget: FluentBatchApi;
  network: FluentWidgetNetwork;
  wallet?: FluentExternalWalletState;
}) {
  const swap = useFluentSwap({ widget, wallet, network, gasSymbol: "ETH", track, refreshBalances });
  const config: FluentWidgetConfig = {
    appId: `app_${"0".repeat(32)}`,
    privyClientId: "client-test",
    network,
  };
  return (
    <BridgeScreen
      config={config}
      recipient={widget.account.type === "smart" ? widget.account.address : undefined}
      track={track}
      swap={swap}
    />
  );
}

/** Mines every send, as a bundler that includes the operation does. */
const mined = async () => ({
  hash: SENT_HASH,
  hashes: [SENT_HASH],
  atomic: true,
  sponsored: false,
});

function renderPage({
  account = { address: FLUENT_ID, type: "smart" as const },
  network = "mainnet" as FluentWidgetNetwork,
  ethBalance = parseEther("1"),
  execute = mined as () => Promise<unknown>,
  wallet,
}: {
  account?: { address: Address; type: "smart" | "eoa" };
  network?: FluentWidgetNetwork;
  ethBalance?: bigint;
  execute?: () => Promise<unknown>;
  /** The External wallet connected beside a Fluent ID. */
  wallet?: FluentExternalWalletState;
} = {}) {
  const stub = widgetStub(account, execute);
  const config = widgetConfig(network, ethBalance);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (widget: FluentBatchApi) => (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <Page widget={widget} network={network} wallet={wallet} />
      </QueryClientProvider>
    </WagmiProvider>
  );
  const { rerender } = render(page(stub.widget));
  /** Hands the same page another batch API, as the widget does when the Widget account changes. */
  const show = (widget: FluentBatchApi) => rerender(page(widget));
  return { ...stub, show };
}

/** Opens the Swap form, which starts on USDnr sold for ETH on mainnet. */
function openSwap() {
  fireEvent.click(screen.getByRole("button", { name: "Swap" }));
  return screen.getByLabelText("Amount to swap in USDnr");
}

/** Opens the Sell card's account menu and picks the account named `label`, as a pointer does. */
async function pickAccount(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Account to swap from" }));
  const option = await screen.findByRole("option", { name: new RegExp(`^${label}`) });
  fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
  fireEvent.pointerUp(option, { pointerType: "mouse", button: 0 });
  fireEvent.click(option);
  await vi.waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Account to swap from" }).textContent).toMatch(
      new RegExp(`^${label}`),
    ),
  );
}

/** Types `amount` and waits for the press to be offered for it. */
async function quoted(input: HTMLElement, amount: string, name: string) {
  fireEvent.change(input, { target: { value: amount } });
  const press = await screen.findByRole("button", { name });
  await vi.waitFor(() => expect((press as HTMLButtonElement).disabled).toBe(false));
  return press;
}

/** Node's `Request`, which takes the rest of jsdom's `RequestInit` as it is. */
class SignalFreeRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, { ...init, signal: undefined });
  }
}

beforeEach(() => {
  poolExists = true;
  vi.stubGlobal("Request", SignalFreeRequest);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as {
              id?: number;
              method?: string;
              params?: [{ to: Address; data: Hex }];
            })
          : {};
      const answer = (result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      // The receipt of an External wallet's transaction, mined in the block the chain is at.
      if (request.method === "eth_blockNumber") return answer("0x10");
      if (request.method === "eth_getTransactionReceipt") {
        return answer({
          transactionHash: SENT_HASH,
          transactionIndex: "0x0",
          blockHash: SENT_HASH,
          blockNumber: "0x10",
          from: WALLET,
          to: router,
          cumulativeGasUsed: "0x1",
          gasUsed: "0x1",
          effectiveGasPrice: "0x1",
          contractAddress: null,
          logs: [],
          logsBloom: `0x${"0".repeat(512)}`,
          status: "0x1",
          type: "0x2",
        });
      }
      // Fluent's JSON-RPC, asked for the quote; anything else is a price read, which an empty
      // answer satisfies.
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
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeScreen with a Fluent swap held above it", () => {
  it("offers the Swap form to a Fluent ID on mainnet", () => {
    renderPage();

    expect(screen.getByRole("button", { name: "Deposit" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    const input = openSwap();

    expect(input).toBeTruthy();
    expect(screen.getByRole("button", { name: "Token to buy" }).textContent).toContain("ETH");
    expect(screen.queryByLabelText(/Amount to deposit in/)).toBeNull();
  });

  it("has an External wallet that is the Widget account send the approval and the swap, and says it confirms twice", async () => {
    const { created } = renderPage({ account: { address: WALLET, type: "eoa" } });
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");

    expect(
      screen.getByText(
        "You'll confirm twice in your wallet: approve USDnr, then swap. Gas is paid in ETH.",
      ),
    ).toBeTruthy();
    // One account to swap from, so it is named and nothing is picked.
    expect(screen.queryByRole("combobox", { name: "Account to swap from" })).toBeNull();
    expect(screen.getByText("Wallet")).toBeTruthy();
    expect(screen.getByText("To Wallet")).toBeTruthy();

    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Swap complete")).toBeTruthy();
    expect(created[0]?.calls).toMatchObject([
      { to: USDNR, method: "approve", args: [router, 10_000_000n] },
      { to: router, method: "multicall", value: 0n },
    ]);
  });

  it("tells an External wallet with no ETH that it cannot pay for gas", async () => {
    renderPage({ account: { address: WALLET, type: "eoa" }, ethBalance: 0n });

    fireEvent.change(openSwap(), { target: { value: "10" } });

    expect(
      await screen.findByText("This wallet holds no ETH on Fluent Mainnet to pay for gas."),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Swap USDnr to ETH/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("offers a Fluent ID alone no account to pick, and no wallet note", async () => {
    renderPage();
    await quoted(openSwap(), "10", "Swap USDnr to ETH");

    expect(screen.queryByRole("combobox", { name: "Account to swap from" })).toBeNull();
    expect(screen.getByText("Fluent account")).toBeTruthy();
    expect(screen.queryByText(/confirm twice/)).toBeNull();
  });

  it("sends the swap from the External wallet beside a Fluent ID once it is picked", async () => {
    const beside = walletBeside();
    const { created } = renderPage({ wallet: beside.wallet });
    openSwap();

    // The Fluent ID is the Widget account, and the form opens on it.
    const accounts = screen.getByRole("combobox", { name: "Account to swap from" });
    expect(accounts.textContent).toMatch(/^Fluent account/);
    expect(screen.getByText("To Fluent account")).toBeTruthy();
    await pickAccount("Wallet");
    expect(screen.getByText("To Wallet")).toBeTruthy();

    const press = await quoted(
      screen.getByLabelText("Amount to swap in USDnr"),
      "10",
      "Swap USDnr to ETH",
    );
    expect(screen.getByText(/You'll confirm twice in your wallet/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Swap complete", undefined, { timeout: 3_000 })).toBeTruthy();
    // The wallet sent both transactions itself; the Fluent ID's batch API was not asked.
    expect(created).toHaveLength(0);
    expect(beside.sent.map(({ to, value }) => [to, value])).toEqual([
      [USDNR, 0n],
      [router, 0n],
    ]);
    expect(refreshBalances).toHaveBeenCalledTimes(1);
  });

  it("returns to the form with nothing said when the External wallet declines", async () => {
    const beside = walletBeside();
    // As `viem@2.52.0` reports a wallet's refusal: EIP-1193 code 4001.
    Object.assign(beside.wallet.walletClient ?? {}, {
      sendTransaction: async () => {
        throw Object.assign(new Error("User rejected the request."), { code: 4001 });
      },
    });
    renderPage({ wallet: beside.wallet });
    openSwap();
    await pickAccount("Wallet");
    const press = await quoted(
      screen.getByLabelText("Amount to swap in USDnr"),
      "10",
      "Swap USDnr to ETH",
    );

    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByRole("button", { name: "Swap USDnr to ETH" })).toBeTruthy();
    expect(screen.queryByText(/was not sent/)).toBeNull();
    expect((screen.getByLabelText("Amount to swap in USDnr") as HTMLInputElement).value).toBe("10");
  });

  it("offers no Swap form on testnet, where FluxFlow is not deployed", () => {
    renderPage({ network: "testnet" });

    expect(screen.queryByRole("button", { name: "Swap" })).toBeNull();
  });

  it("has the Fluent ID send the approval and the swap as one Batch operation", async () => {
    const { created } = renderPage();
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");

    // Ten USDnr at two units out for each unit in, less the 0.5% the router may settle below.
    expect(screen.getByText("Minimum received")).toBeTruthy();

    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("Swap complete")).toBeTruthy();
    expect(created).toHaveLength(1);
    expect(created[0]?.id).toBe(FLUENT_SWAP_FORM_OP_ID);
    expect(created[0]?.calls).toMatchObject([
      { to: USDNR, method: "approve", args: [router, 10_000_000n] },
      // ETH is paid out of WETH9, so the swap and the unwrap go through the router's multicall.
      { to: router, method: "multicall", value: 0n },
    ]);
    expect(refreshBalances).toHaveBeenCalledTimes(1);
  });

  it("returns to an empty form after the swap, on the pair it sold", async () => {
    renderPage();
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");
    await act(async () => {
      fireEvent.click(press);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Make another swap" }));

    expect((screen.getByLabelText("Amount to swap in USDnr") as HTMLInputElement).value).toBe("");
  });

  it("keeps the pair and the amount when the Review is refused", async () => {
    const { created } = renderPage({
      execute: async () => {
        throw new FluentReviewRejectedError("transaction");
      },
    });
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");
    await act(async () => {
      fireEvent.click(press);
    });

    expect(created).toHaveLength(1);
    expect((screen.getByLabelText("Amount to swap in USDnr") as HTMLInputElement).value).toBe("10");
    expect(screen.queryByText("Swap complete")).toBeNull();
    expect(refreshBalances).not.toHaveBeenCalled();
  });

  it("says why a swap that failed was not sent, and keeps the form", async () => {
    renderPage({
      execute: async () => {
        throw new Error("the bundler refused the operation");
      },
    });
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");
    await act(async () => {
      fireEvent.click(press);
    });

    expect(await screen.findByText("the bundler refused the operation")).toBeTruthy();
    expect(screen.getByLabelText("Amount to swap in USDnr")).toBeTruthy();
  });

  it("sends another Fluent ID's swap while the previous one's is still out", async () => {
    let mine: (() => void) | undefined;
    const first = renderPage({
      execute: () =>
        new Promise((resolve) => {
          mine = () => resolve(mined());
        }),
    });
    const press = await quoted(openSwap(), "10", "Swap USDnr to ETH");
    await act(async () => {
      fireEvent.click(press);
    });
    expect(screen.getByText("Swapping")).toBeTruthy();

    const second = widgetStub({ address: WALLET, type: "smart" }, mined);
    first.show(second.widget);
    const pressAgain = await quoted(
      screen.getByLabelText("Amount to swap in USDnr"),
      "20",
      "Swap USDnr to ETH",
    );
    await act(async () => {
      fireEvent.click(pressAgain);
    });

    expect(second.created).toHaveLength(1);
    expect(await screen.findByText("Swap complete")).toBeTruthy();

    // Back on the first Fluent ID, whose swap is still out: the form says so and sends nothing.
    first.show(first.widget);
    const busy = await screen.findByRole("button", { name: /Finishing your last swap…/ });
    expect((busy as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      mine?.();
    });

    expect(await screen.findByText("Swap complete")).toBeTruthy();
    expect(first.created).toHaveLength(1);
  });

  it("refuses more than the account holds", async () => {
    renderPage();
    const input = openSwap();

    fireEvent.change(input, { target: { value: "101" } });

    expect(await screen.findByText("Maximum 100 USDnr")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Swap USDnr to ETH" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("keeps a gas reserve back when ETH is what is sold", async () => {
    renderPage();
    openSwap();

    fireEvent.click(screen.getByRole("button", { name: "Switch the tokens" }));
    fireEvent.change(screen.getByLabelText("Amount to swap in ETH"), { target: { value: "1" } });

    expect(await screen.findByText("Maximum 0.9998 ETH")).toBeTruthy();
  });

  it("turns the pair around when the token bought is picked to be sold", () => {
    renderPage();
    openSwap();

    fireEvent.click(screen.getByRole("button", { name: "Token to sell" }));
    fireEvent.click(screen.getByRole("option", { name: /ETH/ }));

    expect(screen.getByLabelText("Amount to swap in ETH")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Token to buy" }).textContent).toContain("USDnr");
  });

  it("says so when FluxFlow has no pool for the pair, and sends nothing", async () => {
    poolExists = false;
    const { created } = renderPage();

    fireEvent.change(openSwap(), { target: { value: "10" } });

    expect(
      await screen.findByText(/^There is no USDnr to ETH pool on .+ right now\.$/, undefined, {
        timeout: 3_000,
      }),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Swap USDnr to ETH" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(created).toHaveLength(0);
  });
});
