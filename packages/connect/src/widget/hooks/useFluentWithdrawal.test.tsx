/**
 * @vitest-environment jsdom
 *
 * A Withdrawal from the press to its payout on Ethereum: the fee and the recipient's balance
 * are read at the press, the Widget account sends one Batch operation, and the bridge indexer
 * or a rise of that balance says when it arrived.
 *
 * Fakes:
 * - `fetch`, carrying the JSON-RPC reads of Ethereum and Fluent as `viem@2.52.0`'s `http`
 *   transport sends them (FluxFlow's quoter through Multicall3's `aggregate3` among them), the
 *   bridge indexer's GET, and the order API's two reads, which match a sender by its exact text;
 * - the batch API the widget hands this hook, whose `execute` decides the send's fate, in all but
 *   the cases of a failed send's message: those build the batch API with the real `createFluentBatchOp` over
 *   the `sendCalls` of `useFluentZeroDevAccount` (`test/fakes/smartAccountSend.ts`), whose own
 *   fakes from `test/fakes/fluentId.ts` are `@privy-io/react-auth@2.25.0`, `@zerodev/sdk@5.5.10`
 *   `createKernelAccount`, `@zerodev/ecdsa-validator@5.4.9` `signerToEcdsaValidator`, and `fetch`
 *   for Fluent testnet, the ZeroDev bundler, the sponsorship paymaster and fluent-connect-service;
 *   a case may answer some of the ZeroDev bundler's JSON-RPC methods itself, in front of those
 *   fakes, with the errors the bundler and its ERC-20 paymaster return (a revert at estimation,
 *   an `AA50` postOp revert, an `AA25` nonce refusal).
 *
 * `Request` is Node's own, minus the `signal`: viem builds one beside each `fetch`, and Node 24's
 * undici refuses jsdom's `AbortSignal` as another realm's. In a browser both share one realm.
 */
import { fluentTestnet } from "@fluent.xyz/connect-sdk";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  multicall3Abi,
  parseEther,
  type Address,
  padHex,
  type Hash,
  type Hex,
  UserRejectedRequestError,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  privyUserRejection,
  resetBoundary,
  stubNetwork,
  type Boundary,
} from "../../../test/fakes/fluentId";
import { renderSmartAccount } from "../../../test/fakes/smartAccountSend";
import { ORDER_API_QUOTE_40_USDNR_TO_USDC } from "../../../test/fixtures/orderDepositApi";
import type { OrderDepositQuote } from "../../bridge/orderDepositApi";
import { getFluentBridgeRoute } from "../../bridge/route";
import { getBridgeToken } from "../../bridge/tokens";
import type { BridgeTxItem } from "../../bridge/txHistory";
import { FLUENT_WITHDRAWAL_OP_ID } from "../../bridge/withdrawal";
import { setDebugLogging } from "../../core/debugLogger";
import { fluentSwapQuoterAbi } from "../../swap/abi";
import { getFluentSwapContracts } from "../../swap/contracts";
import {
  createFluentBatchOp,
  type FluentBatchApi,
  type FluentBatchOperation,
  type FluentBatchOperationInput,
  type FluentExecuteResult,
} from "../batchOperation";
import { FluentReviewRejectedError } from "../reviewRejected";
import { resetAuthTokenSessions } from "./useAuthToken";
import {
  FLUENT_WITHDRAWAL_POLL_MS,
  FLUENT_WITHDRAWAL_SLOW_AFTER_MS,
  useFluentWithdrawal,
} from "./useFluentWithdrawal";

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);

const FLUENT_ID = getAddress("0x092AE7564C6611a114C20C6df766B5B35A52334A");
const OTHER_FLUENT_ID = getAddress("0x1111111111111111111111111111111111111111");
const WALLET = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const SENT_HASH = `0x${"aa".repeat(32)}` as Hash;
const RECEIVED_HASH = `0x${"bb".repeat(32)}` as Hash;
const ORDER_ID = `0x${"cc".repeat(32)}` as Hash;
const FEE = 123_069_233_100_000n;

const route = getFluentBridgeRoute("mainnet");
if (!route?.withdrawal) throw new Error("mainnet has no withdrawal contracts");
const contracts = route.withdrawal;
const eth = getBridgeToken("mainnet", "ETH");
const usdnr = getBridgeToken("mainnet", "USDnr");
const usdc = getBridgeToken("mainnet", "USDC");

/** The quote the order API gave for forty USDnr paid to `WALLET`, as the client reads it. */
const [captured] = ORDER_API_QUOTE_40_USDNR_TO_USDC;
if (!captured) throw new Error("the captured quote is empty");
const ORDER_QUOTE: OrderDepositQuote = {
  amountIn: 40_000_000n,
  amountOut: 35_000_000n,
  fillSeconds: 60,
  payloads: captured.payloads.map(({ data }) => ({
    chainId: data.chainId,
    to: getAddress(data.to),
    data: data.data as Hex,
    value: 0n,
  })),
};
const ORDER_BOOK = getAddress("0xe39B012AB3b20E94a9beEa557eB0DE4171D4D3E4");
const swapContracts = getFluentSwapContracts("mainnet");
if (!swapContracts) throw new Error("mainnet has no swap contracts");
/** What the fast path charges for USDnr here: its floor, the portal's quote being below it. */
const USDNR_FEE = 183_344_787_958_644n;

/** What the fake chains and the fake indexer answer; tests move these between polls. */
const world = {
  /** The recipient's balance on Ethereum, of ETH and of every ERC-20 alike. */
  ethereumBalance: 0n,
  /** The bridge indexer's entries for the sender. */
  indexer: [] as Partial<BridgeTxItem>[],
  indexerReads: 0,
  /** The status the order API gives the Order withdrawal sent in `SENT_HASH`; none, no order. */
  order: undefined as "CREATED" | "COMPLETED" | "CANCELLED" | undefined,
  /** What FluxFlow's 0.3% USDnr pool pays for one smallest unit of USDnr, in wei. */
  weiPerUsdnrUnit: 600_000_000n,
};

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

/**
 * Multicall3's `aggregate3` as FluxFlow's quoter answers it: the direct 0.3% route prices at
 * the world's rate, and every other route reverts, as a route through pools that do not exist
 * does.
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
            result: [call.args[0].amountIn * world.weiPerUsdnrUnit, 0n, 0, 0n],
          }),
        }
      : { success: false, returnData: "0x" as Hex };
  });
  return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
}

function rpcResult(url: string, method: string, params: unknown[]): unknown {
  if (url.includes("rpc.fluent.xyz")) {
    if (method === "eth_chainId") return "0x6313";
    if (method === "eth_call") {
      const [{ to, data }] = params as [{ to: Address; data: Hex }];
      if (to.toLowerCase() === swapContracts?.multicall.toLowerCase()) return quoterMulticall(data);
      // Every other read of Fluent is the fee: the bridge's message fee and the portal's quote.
      return word(FEE);
    }
  } else {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_getBalance") return word(world.ethereumBalance);
    if (method === "eth_call") return word(world.ethereumBalance);
  }
  throw new Error(`unexpected ${method} to ${url}`);
}

/**
 * `GET /orders` as the order API lists an order opened on Fluent: chain ids as strings, the
 * token paid out padded to 32 bytes, and the sender in lowercase, which is the only text of it
 * the `sender` filter matches.
 */
function listedOrders(url: URL) {
  const listed =
    world.order !== undefined && url.searchParams.get("sender") === FLUENT_ID.toLowerCase();
  return {
    orders: listed
      ? [
          {
            orderId: ORDER_ID,
            createdAt: 1796367909,
            originChainId: "25363",
            sender: FLUENT_ID.toLowerCase(),
            tokenIn: usdnr.l2Address?.toLowerCase(),
            amountIn: "40000000",
            destChainId: "1",
            tokenOut: padHex(usdc.l1Address as Address, { size: 32 }),
            amountOut: "35000000",
            openTx: SENT_HASH,
            amountOutFilled: world.order === "COMPLETED" ? "35000000" : "0",
            status: world.order,
          },
        ]
      : [],
  };
}

/** `GET /orders/Fluent/{orderId}`: the one read that names the solver's transaction. */
function orderInFull() {
  return {
    orderId: ORDER_ID,
    sender: padHex(FLUENT_ID, { size: 32 }),
    recipient: padHex(WALLET, { size: 32 }),
    originChainId: 25363,
    destChainId: 1,
    tokenIn: padHex(usdnr.l2Address as Address, { size: 32 }),
    tokenOut: padHex(usdc.l1Address as Address, { size: 32 }),
    amountIn: "40000000",
    amountOut: "35000000",
    createdAt: 1796367909,
    status: world.order,
    amountOutFilled: "35000000",
    openTx: SENT_HASH,
    fills: [{ filledAt: 1796367923, chainId: 1, transactionHash: RECEIVED_HASH }],
  };
}

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/m0/orders")) {
    const body = url.includes(`/orders/Fluent/${ORDER_ID}`)
      ? orderInFull()
      : listedOrders(new URL(url));
    return new Response(JSON.stringify(body), { status: 200 });
  }
  if (url.includes("/indexer/v1/transactions")) {
    world.indexerReads += 1;
    return new Response(JSON.stringify({ items: world.indexer, has_more: false }), {
      status: 200,
    });
  }
  const request = JSON.parse(String(init?.body)) as {
    id: number;
    method: string;
    params: unknown[];
  };
  const body = {
    jsonrpc: "2.0",
    id: request.id,
    result: rpcResult(url, request.method, request.params),
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
});

/** Node's `Request`, which takes the rest of jsdom's `RequestInit` as it is. */
class SignalFreeRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, { ...init, signal: undefined });
  }
}

/** A stand-in batch API recording each operation; `send` decides each one's fate. */
function widgetStub(address: Address, send: () => Promise<FluentExecuteResult>) {
  const created: FluentBatchOperationInput[] = [];
  const widget = {
    account: { address, connected: true, executionReady: true, type: "smart" },
    createBatchOp(input: FluentBatchOperationInput) {
      created.push(input);
      return {
        ...input,
        encodedCalls: [],
        canExecute: true,
        execute: () => send(),
      } as unknown as FluentBatchOperation;
    },
  } as unknown as FluentBatchApi;
  return { widget, created };
}

const mined: FluentExecuteResult = {
  hash: SENT_HASH,
  hashes: [SENT_HASH],
  atomic: true,
  sponsored: false,
};

/** What the widget shows when gas can be neither sponsored nor paid from the account. */
const CANNOT_PAY_GAS =
  "Not enough ETH to pay the network fee. Add ETH, or choose USDnr as the Gas payment in Settings.";
const BUNDLER_URL = "https://rpc.zerodev.app/api/v3/project/chain/25363";

/** A JSON-RPC error as the ZeroDev bundler answers one: HTTP 200 with an `error` member. */
function bundlerError(id: unknown, error: { code: number; message: string; data?: Hex }) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The ZeroDev bundler's own answer to some of its methods, ahead of `test/fakes/fluentId.ts`. */
type BundlerAnswers = Record<string, (id: unknown) => Response>;

/**
 * Returns the batch API of a Fluent ID whose operations run through the real
 * `createFluentBatchOp` and `sendCalls`, against the boundary `script` describes, and the errors
 * `sendCalls` rejected with. The smart account is on Fluent testnet, the one network
 * `renderSmartAccount` builds; the reads of this hook still reach `fetchStub`. Timers are real:
 * the send waits on the transports' own. `signingMode` is the widget's default: `"prompt"` signs
 * through Privy's `useSignMessage`, where `script.promptRefusal` can decline.
 */
async function smartAccountWidget(
  script: Partial<Boundary>,
  options: { sponsored: boolean; signingMode?: "silent" | "prompt"; reviewDismissed?: boolean },
  bundler: BundlerAnswers = {},
) {
  vi.useRealTimers();
  resetAuthTokenSessions();
  resetBoundary(script);
  stubNetwork();
  const network = globalThis.fetch;
  const smartAccountHosts = new Set([
    new URL(fluentTestnet.rpcUrls.default.http[0] ?? "").host,
    new URL(BUNDLER_URL).host,
  ]);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "object" && "url" in input ? input.url : String(input));
    const reachesSmartAccount =
      smartAccountHosts.has(url.host) || /\/(paymaster|auth|me)\//.test(url.pathname);
    if (!reachesSmartAccount) return fetchStub(input, init);
    if (url.host === new URL(BUNDLER_URL).host && typeof init?.body === "string") {
      const { id, method } = JSON.parse(init.body) as { id?: unknown; method?: string };
      const answer = method === undefined ? undefined : bundler[method];
      if (answer) return Promise.resolve(answer(id));
    }
    return network(input, init);
  });
  const account = renderSmartAccount(options);
  await waitFor(() => expect(account.current.privyAuthenticated).toBe(true));
  const rejections: unknown[] = [];
  const sendCalls = async (...args: Parameters<typeof account.current.sendCalls>) => {
    try {
      return await account.current.sendCalls(...args);
    } catch (error) {
      rejections.push(error);
      throw error;
    }
  };
  // Safe: `useFluentWithdrawal` reaches only `account` and `createBatchOp` of the Widget API.
  const widget = {
    account: { address: FLUENT_ID, connected: true, executionReady: true, type: "smart" },
    createBatchOp: (input: FluentBatchOperationInput) =>
      createFluentBatchOp(input, {
        smartAccountReady: true,
        defaultSigningMode: options.signingMode ?? "silent",
        // The widget's Review, which the person dismisses where a case says so.
        confirm: async () => {
          if (options.reviewDismissed) throw new FluentReviewRejectedError("transaction");
        },
        sendCalls: sendCalls as never,
      }),
  } as unknown as FluentBatchApi;
  return { widget, rejections };
}

function mount(send: () => Promise<FluentExecuteResult> = async () => mined, gasSymbol = "ETH") {
  const stub = widgetStub(FLUENT_ID, send);
  return { ...stub, ...mountWith(stub.widget, gasSymbol) };
}

/** Renders the hook over `widget`, the Widget API it is handed. */
function mountWith(widget: FluentBatchApi, gasSymbol = "ETH") {
  const track = vi.fn();
  const view = renderHook(
    ({ widget }) =>
      useFluentWithdrawal({
        widget,
        network: "mainnet",
        gasSymbol,
        track,
        refreshBalances: vi.fn(),
      }),
    { initialProps: { widget } },
  );
  return { track, view };
}

type View = ReturnType<typeof mount>["view"];

/**
 * Presses Withdraw for half an ETH, or for forty USDnr, and lets the send finish. With
 * `feeBudget`, the USDnr pays the bridge fee, up to that much of it.
 */
async function withdraw(view: View, token = eth, feeBudget?: bigint) {
  await act(async () => {
    await view.result.current.send(
      token === eth
        ? { token, amount: parseEther("0.5"), amountText: "0.5", recipient: WALLET }
        : { token, amount: 40_000_000n, amountText: "40", recipient: WALLET, feeBudget },
    );
  });
}

/** Runs the polls due in the next `ms`, and the reads they start. */
async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchStub);
  vi.stubGlobal("Request", SignalFreeRequest);
  world.ethereumBalance = 0n;
  world.indexer = [];
  world.indexerReads = 0;
  world.order = undefined;
  world.weiPerUsdnrUnit = 600_000_000n;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useFluentWithdrawal: the send", () => {
  it("sends one Batch operation carrying the fee read from Fluent at the press", async () => {
    const { view, created } = mount();

    await withdraw(view);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ id: FLUENT_WITHDRAWAL_OP_ID, reviewTitle: "Withdraw ETH" });
    expect(created[0]?.calls).toMatchObject([
      { to: contracts.nativeGateway, value: parseEther("0.5") + FEE, args: [WALLET] },
    ]);
    expect(view.result.current.state).toMatchObject({
      phase: "relaying",
      withdrawal: {
        hash: SENT_HASH,
        sender: FLUENT_ID,
        recipient: WALLET,
        via: "bridge",
        received: { token: { symbol: "ETH" }, amount: parseEther("0.5") },
      },
    });
    expect(view.result.current.draft).toBeUndefined();
  });

  it("buys the fee with the withdrawn USDnr, within the budget, before the Withdrawal", async () => {
    const { view, created, track } = mount();

    // At 0.0006 ETH a USDnr the fee costs 0.310182 USDnr.
    await withdraw(view, usdnr, 320_000n);

    expect(created[0]?.calls.map((call) => call.label)).toEqual([
      "Approve 0.310182 USDnr",
      "Swap 0.310182 USDnr for ETH to pay the bridge fee",
      "Approve 40 USDnr",
      "Withdraw 40 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum",
    ]);
    expect(created[0]?.calls.map((call) => call.to)).toEqual([
      usdnr.l2Address,
      swapContracts.router,
      usdnr.l2Address,
      contracts.fastPathPortal,
    ]);
    expect(created[0]?.calls[3]?.value).toBe(USDNR_FEE);
    expect(view.result.current.state.phase).toBe("relaying");
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_sent", {
      symbol: "USDnr",
      received_symbol: "USDnr",
      gas_symbol: "ETH",
      account_type: "smart",
      fee_symbol: "USDnr",
    });
  });

  it("sends nothing when the fee costs more USDnr at the press than the budget", async () => {
    const { view, created, track } = mount();
    // ETH got dearer since the form priced the fee: the same fee now costs 0.372218 USDnr.
    world.weiPerUsdnrUnit = 500_000_000n;

    await withdraw(view, usdnr, 320_000n);

    expect(created).toEqual([]);
    expect(view.result.current.state).toEqual({
      phase: "idle",
      error:
        "The bridge fee now costs more USDnr than the form showed, so the withdrawal was not " +
        "sent. Nothing left your account. Try again.",
    });
    expect(view.result.current.draft).toEqual({
      symbol: "USDnr",
      amountText: "40",
      receive: "USDnr",
    });
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_failed", { reason: "fee_price_moved" });
  });

  it("returns to the form with the typed amount kept when the Review is refused", async () => {
    const { view, track } = mount(async () => {
      throw new FluentReviewRejectedError("transaction");
    });

    await withdraw(view);

    expect(view.result.current.state).toEqual({ phase: "idle" });
    expect(view.result.current.draft).toEqual({
      symbol: "ETH",
      amountText: "0.5",
      receive: "ETH",
    });
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_failed", { reason: "rejected" });
  });

  it("says the bridge fee changed when the gateway refuses the fee it was sent", async () => {
    const { view } = mount(async () => {
      throw new Error("execution reverted, data: 0x629e9f8b");
    });

    await withdraw(view);

    expect(view.result.current.state).toEqual({
      phase: "idle",
      error:
        "The bridge fee changed before the withdrawal was sent, so the bridge refused it. " +
        "Nothing left your account. Try again.",
    });
  });

  it("says the withdrawal was not sent for any other failure, and follows nothing", async () => {
    const { view } = mount(async () => {
      throw new Error("The bundler is unreachable");
    });

    await withdraw(view);
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state).toEqual({
      phase: "idle",
      error: "The withdrawal was not sent. Try again.",
    });
    expect(world.indexerReads).toBe(0);
  });

  it("drops the draft when asked to start over", async () => {
    const { view } = mount(async () => {
      throw new FluentReviewRejectedError("transaction");
    });
    await withdraw(view);

    act(() => view.result.current.reset());

    expect(view.result.current.draft).toBeUndefined();
  });
});

/** The sentences a failed withdrawal shows besides the Gas payment's two. */
const WOULD_FAIL = "The transaction would fail. Check the amount and your balance, then try again.";
const UNREACHABLE = "Fluent could not be reached. Check your connection and try again.";
const CANCELLED = "Cancelled.";
const NOT_SENT = "The withdrawal was not sent. Try again.";
const GAS_TOKEN_CANNOT_PAY =
  "Not enough USDnr to pay the network fee. Pay the fee in ETH or add USDnr.";
/** Every sentence a failed withdrawal may show the person, and nothing else. */
const PLAIN_MESSAGES = [
  CANNOT_PAY_GAS,
  GAS_TOKEN_CANNOT_PAY,
  CANCELLED,
  WOULD_FAIL,
  UNREACHABLE,
  NOT_SENT,
];

/** The bundler's answer when the operation's calls revert at its gas estimate. */
const revertsAtEstimate: BundlerAnswers = {
  eth_estimateUserOperationGas: (id) =>
    bundlerError(id, {
      code: -32521,
      message: "execution reverted: ERC20: transfer amount exceeds balance",
    }),
};
/** The ERC-20 paymaster's answer when the Gas token cannot pay the fee in its `postOp`. */
const gasTokenRefused: BundlerAnswers = {
  zd_sponsorUserOperation: (id) =>
    bundlerError(id, {
      code: -32500,
      message: "UserOperation reverted during simulation with reason: AA50 postOp reverted",
      // `TransferFromFailed()`, the Gas token's `transferFrom` in `postOp`.
      data: "0x7939f424",
    }),
};
/** The bundler's refusal of a submission for a reason none of the other categories names. */
const refusedForNonce: BundlerAnswers = {
  eth_sendUserOperation: (id) =>
    bundlerError(id, { code: -32500, message: "AA25 invalid account nonce" }),
};

type FailureCase = {
  script: Partial<Boundary>;
  sponsored: boolean;
  signingMode?: "silent" | "prompt";
  bundler?: BundlerAnswers;
  gasSymbol?: string;
  shows: string;
};

const FAILURES: Record<string, FailureCase> = {
  "Sponsorship is refused and the account cannot pay the gas in ETH": {
    script: { sponsorship: "denies", submissions: ["reject"] },
    sponsored: true,
    shows: CANNOT_PAY_GAS,
  },
  "Sponsorship is off and the account cannot pay the gas in ETH": {
    script: { submissions: ["reject"] },
    sponsored: false,
    shows: CANNOT_PAY_GAS,
  },
  "the Gas token cannot pay the fee": {
    script: {},
    sponsored: false,
    bundler: gasTokenRefused,
    gasSymbol: "USDnr",
    shows: GAS_TOKEN_CANNOT_PAY,
  },
  "the Signer declines to sign": {
    script: { promptRefusal: privyUserRejection },
    sponsored: false,
    signingMode: "prompt",
    shows: CANCELLED,
  },
  "the Signer declines to sign through viem": {
    script: {
      promptRefusal: () => new UserRejectedRequestError(new Error("User rejected the request.")),
    },
    sponsored: false,
    signingMode: "prompt",
    shows: CANCELLED,
  },
  "the calls revert at the bundler's estimate": {
    script: {},
    sponsored: false,
    bundler: revertsAtEstimate,
    shows: WOULD_FAIL,
  },
  "Sponsorship is refused and the calls revert at the bundler's estimate": {
    script: { sponsorship: "denies" },
    sponsored: true,
    bundler: revertsAtEstimate,
    shows: WOULD_FAIL,
  },
  "the operation is mined and its calls revert": {
    script: { operationReverts: true },
    sponsored: false,
    shows: WOULD_FAIL,
  },
  "Fluent cannot be reached and the account cannot pay the gas": {
    script: { sponsorship: "no_response", submissions: ["reject"] },
    sponsored: true,
    shows: UNREACHABLE,
  },
  "the bundler gets the submission and gives no answer": {
    script: { submissions: ["no_response"] },
    sponsored: false,
    shows: UNREACHABLE,
  },
  "the bundler refuses the submission for another reason": {
    script: {},
    sponsored: false,
    bundler: refusedForNonce,
    shows: NOT_SENT,
  },
};

/** Withdraws half an ETH over the real execution path `failure` scripts, and returns the rejection. */
async function failWithdrawal(failure: FailureCase) {
  const { widget, rejections } = await smartAccountWidget(
    failure.script,
    { sponsored: failure.sponsored, signingMode: failure.signingMode },
    failure.bundler,
  );
  const { view } = mountWith(widget, failure.gasSymbol);

  await withdraw(view);

  expect(rejections).toHaveLength(1);
  const state = view.result.current.state as { phase: string; error?: string };
  expect(state.phase).toBe("idle");
  return { shown: state.error, rejection: rejections[0] };
}

describe("useFluentWithdrawal: what the person reads when the send fails", () => {
  it.each(Object.entries(FAILURES))("when %s", async (_when, failure) => {
    const { shown } = await failWithdrawal(failure);

    expect(shown).toBe(failure.shows);
  });

  it("is nothing when the person dismisses the Review, which a Withdrawal treats as no error", async () => {
    const { widget, rejections } = await smartAccountWidget(
      {},
      { sponsored: false, signingMode: "prompt", reviewDismissed: true },
    );
    const { view } = mountWith(widget);

    await withdraw(view);

    // The Review comes before the send: `sendCalls` is never reached.
    expect(rejections).toHaveLength(0);
    expect(view.result.current.state).toEqual({ phase: "idle" });
  });
});

describe("useFluentWithdrawal: the raw error of a failed send", () => {
  afterEach(() => {
    setDebugLogging(false);
  });

  it.each(Object.entries(FAILURES))(
    "stays out of what the person reads, and reaches the debug log, when %s",
    async (_when, failure) => {
      setDebugLogging(true);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const { shown, rejection } = await failWithdrawal(failure);

      expect(PLAIN_MESSAGES).toContain(shown);
      expect(shown).not.toMatch(
        /AA\d\d|execution reverted|nonce|prefund|0x|fetch|HTTP|user rejected/i,
      );
      expect(logged).toHaveBeenCalledWith("[FluentBridge] withdrawal failed", rejection);
    },
  );

  it("reaches no console while debug logging is off", async () => {
    setDebugLogging(false);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const { rejection } = await failWithdrawal(
      FAILURES["the bundler refuses the submission for another reason"] as FailureCase,
    );

    expect(logged.mock.calls.flat()).not.toContain(rejection);
  });
});

describe("useFluentWithdrawal: the payout", () => {
  it("settles with the payout's hash once the indexer says the bridge relayed it", async () => {
    const { view } = mount();
    await withdraw(view);
    await elapse(0);
    expect(view.result.current.state.phase).toBe("relaying");

    world.indexer = [
      { sent_tx_hash: SENT_HASH, status: "relayed", received_tx_hash: RECEIVED_HASH },
    ];
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state).toMatchObject({
      phase: "settled",
      receivedHash: RECEIVED_HASH,
    });
  });

  it("settles when the recipient's balance on Ethereum rises, then asks for the hash", async () => {
    world.ethereumBalance = parseEther("1");
    const { view } = mount();
    await withdraw(view);
    await elapse(0);
    expect(view.result.current.state).toMatchObject({
      phase: "relaying",
      withdrawal: { baseline: parseEther("1") },
    });

    world.ethereumBalance = parseEther("1.5");
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);
    expect(view.result.current.state.phase).toBe("settled");
    expect(view.result.current.state).not.toHaveProperty("receivedHash");

    world.indexer = [
      { sent_tx_hash: SENT_HASH, status: "relayed", received_tx_hash: RECEIVED_HASH },
    ];
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);
    expect(view.result.current.state).toMatchObject({
      phase: "settled",
      receivedHash: RECEIVED_HASH,
    });
  });

  it("settles a payout that reached Ethereum before the send came back", async () => {
    const { view } = mount(async () => {
      world.ethereumBalance = 40_000_000n;
      return mined;
    });
    await withdraw(view, usdnr);
    await elapse(0);

    expect(view.result.current.state).toMatchObject({
      phase: "settled",
      withdrawal: { baseline: 0n },
    });
  });

  it("keeps following when the balance rises by less than half of what is paid out", async () => {
    const { view } = mount();
    await withdraw(view);

    world.ethereumBalance = parseEther("0.01");
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);
    expect(view.result.current.state.phase).toBe("relaying");

    world.indexer = [{ sent_tx_hash: SENT_HASH, status: "failed", successful_call: false }];
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);
    expect(view.result.current.state.phase).toBe("failed");
  });

  it("follows a fast-path Withdrawal by the balance alone, never asking the indexer", async () => {
    const { view, created } = mount();
    await withdraw(view, usdnr);
    await elapse(0);

    expect(created[0]?.calls).toHaveLength(2);
    expect(view.result.current.state).toMatchObject({
      phase: "relaying",
      withdrawal: {
        via: "fast-path",
        token: { symbol: "USDnr", l1Address: usdnr.l1Address },
      },
    });

    world.ethereumBalance = 40_000_000n;
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state.phase).toBe("settled");
    expect(world.indexerReads).toBe(0);
  });

  it("says the Withdrawal failed when the indexer says the bridge could not deliver it", async () => {
    const { view, track } = mount();
    await withdraw(view);

    world.indexer = [{ sent_tx_hash: SENT_HASH, status: "failed", successful_call: false }];
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state).toMatchObject({
      phase: "failed",
      message: "The bridge could not pay this withdrawal out on Ethereum.",
    });
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_failed", { reason: "bridge_failed" });
  });

  it("calls a canonical Withdrawal slow after twenty minutes on its way", async () => {
    const { view } = mount();
    await withdraw(view);
    await elapse(0);
    expect(view.result.current.slow).toBe(false);

    await elapse(FLUENT_WITHDRAWAL_SLOW_AFTER_MS.bridge);

    expect(view.result.current.slow).toBe(true);
  });

  it("stops following when asked to start over", async () => {
    const { view } = mount();
    await withdraw(view);
    await elapse(0);

    act(() => view.result.current.reset());
    const reads = world.indexerReads;
    await elapse(FLUENT_WITHDRAWAL_POLL_MS * 3);

    expect(view.result.current.state).toEqual({ phase: "idle" });
    expect(world.indexerReads).toBe(reads);
  });
});

describe("useFluentWithdrawal: an Order withdrawal", () => {
  /** Presses Withdraw for forty USDnr to be paid out as USDC to `recipient`. */
  async function withdrawAsUsdc(
    view: View,
    recipient: Address = WALLET,
    quote: OrderDepositQuote = ORDER_QUOTE,
  ) {
    await act(async () => {
      await view.result.current.send({
        token: usdnr,
        amount: 40_000_000n,
        amountText: "40",
        recipient,
        order: { quote, delivered: usdc },
      });
    });
  }

  it("opens the order the form quoted as one Batch operation that carries no ETH", async () => {
    const { view, created, track } = mount();

    await withdrawAsUsdc(view);

    expect(created[0]).toMatchObject({
      id: FLUENT_WITHDRAWAL_OP_ID,
      reviewTitle: "Withdraw USDnr",
    });
    expect(created[0]?.calls).toEqual([
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label: "Approve 40 USDnr",
        to: usdnr.l2Address,
        data: ORDER_QUOTE.payloads[0]?.data,
        value: 0n,
      },
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label:
          "Withdraw 40 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum as 35 USDC",
        to: ORDER_BOOK,
        data: ORDER_QUOTE.payloads[1]?.data,
        value: 0n,
      },
    ]);
    expect(view.result.current.state).toMatchObject({
      phase: "relaying",
      withdrawal: {
        via: "order",
        token: { symbol: "USDnr" },
        amount: 40_000_000n,
        received: { token: { symbol: "USDC", l1Address: usdc.l1Address }, amount: 35_000_000n },
      },
    });
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_sent", {
      symbol: "USDnr",
      received_symbol: "USDC",
      gas_symbol: "ETH",
      account_type: "smart",
      fee_symbol: "USDnr",
    });
  });

  it("asks for ETH or USDnr as the Gas payment when Sponsorship is refused and the account cannot pay the gas", async () => {
    const { widget, rejections } = await smartAccountWidget(
      { sponsorship: "denies", submissions: ["reject"] },
      { sponsored: true },
    );
    const { view } = mountWith(widget);

    await withdrawAsUsdc(view);

    expect(rejections).toHaveLength(1);
    expect(view.result.current.state).toEqual({ phase: "idle", error: CANNOT_PAY_GAS });
  });

  it("asks for ETH or USDnr as the Gas payment when Sponsorship is off and the account cannot pay the gas", async () => {
    const { widget, rejections } = await smartAccountWidget(
      { submissions: ["reject"] },
      { sponsored: false },
    );
    const { view } = mountWith(widget);

    await withdrawAsUsdc(view);

    expect(rejections).toHaveLength(1);
    expect(view.result.current.state).toEqual({ phase: "idle", error: CANNOT_PAY_GAS });
  });

  it("sends nothing for a quote whose order pays somebody else", async () => {
    const { view, created } = mount();

    await withdrawAsUsdc(view, OTHER_FLUENT_ID);

    expect(created).toEqual([]);
    expect(view.result.current.state).toEqual({
      phase: "idle",
      error: "The withdrawal's quote was refused: its order does not name the recipient",
    });
  });

  it("sends nothing for a quote whose approval and order go to another contract", async () => {
    const { view, created } = mount();
    const [approval, order] = ORDER_QUOTE.payloads;
    if (!approval || !order) throw new Error("the captured quote lacks a payload");
    const elsewhere = padHex(OTHER_FLUENT_ID, { size: 32 }).slice(2).toLowerCase();
    const orderBook = padHex(ORDER_BOOK, { size: 32 }).slice(2).toLowerCase();

    await withdrawAsUsdc(view, WALLET, {
      ...ORDER_QUOTE,
      payloads: [
        { ...approval, data: approval.data.replace(orderBook, elsewhere) as Hex },
        { ...order, to: OTHER_FLUENT_ID },
      ],
    });

    expect(created).toEqual([]);
    expect(view.result.current.state).toEqual({
      phase: "idle",
      error: "The withdrawal's quote was refused: its order does not go to the order book",
    });
  });

  it("sends nothing for a quote that promises more than its order pays", async () => {
    const { view, created } = mount();

    await withdrawAsUsdc(view, WALLET, { ...ORDER_QUOTE, amountOut: 39_000_000n });

    expect(created).toEqual([]);
    expect(view.result.current.state).toEqual({
      phase: "idle",
      error:
        "The withdrawal's quote was refused: its order pays another amount than the quote says",
    });
  });

  it("settles with the solver's transaction once the order API says the order is filled", async () => {
    const { view } = mount();
    await withdrawAsUsdc(view);

    world.order = "CREATED";
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);
    expect(view.result.current.state.phase).toBe("relaying");

    world.order = "COMPLETED";
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state).toMatchObject({
      phase: "settled",
      receivedHash: RECEIVED_HASH,
    });
    expect(world.indexerReads).toBe(0);
  });

  it("settles when the recipient's USDC on Ethereum rises before the order API lists the order", async () => {
    const { view } = mount();
    await withdrawAsUsdc(view);
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    world.ethereumBalance = 35_000_000n;
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state.phase).toBe("settled");
  });

  it("says the order was cancelled when no solver filled it", async () => {
    const { view, track } = mount();
    await withdrawAsUsdc(view);

    world.order = "CANCELLED";
    await elapse(FLUENT_WITHDRAWAL_POLL_MS);

    expect(view.result.current.state).toMatchObject({
      phase: "failed",
      message: "The order was cancelled before a solver filled it.",
    });
    expect(track).toHaveBeenCalledWith("bridge_withdrawal_failed", { reason: "order_cancelled" });
  });
});

describe("useFluentWithdrawal: another Widget account", () => {
  it("inherits neither the Withdrawal on its way nor the draft", async () => {
    const { view } = mount();
    await withdraw(view);
    await elapse(0);

    view.rerender({ widget: widgetStub(OTHER_FLUENT_ID, async () => mined).widget });

    expect(view.result.current.state).toEqual({ phase: "idle" });
    expect(view.result.current.draft).toBeUndefined();
  });

  it("is not handed a send that finishes after the account changed", async () => {
    let finish: (result: FluentExecuteResult) => void = () => {};
    const { view } = mount(
      () =>
        new Promise<FluentExecuteResult>((resolve) => {
          finish = resolve;
        }),
    );
    let sending: Promise<void> = Promise.resolve();
    act(() => {
      sending = view.result.current.send({
        token: eth,
        amount: parseEther("0.5"),
        amountText: "0.5",
        recipient: WALLET,
      });
    });
    await elapse(0);
    expect(view.result.current.state.phase).toBe("sending");

    view.rerender({ widget: widgetStub(OTHER_FLUENT_ID, async () => mined).widget });
    await act(async () => {
      finish(mined);
      await sending;
    });

    expect(view.result.current.state).toEqual({ phase: "idle" });
  });
});
