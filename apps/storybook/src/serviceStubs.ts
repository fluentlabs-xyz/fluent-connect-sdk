import { getFluentBridgeRoute } from "@fluent.xyz/connect/internal/bridge/route";
import { getBridgeTokens } from "@fluent.xyz/connect/internal/bridge/tokens";
import type { BridgeTxItem } from "@fluent.xyz/connect/internal/bridge/txHistory";
import { FLUENT_CONNECT_TESTNET_PUBLIC_API_URL } from "@fluent.xyz/connect/internal/core/config";
import {
  getFluentChainForNetwork,
  getFluentExplorerBaseUrl,
} from "@fluent.xyz/connect/internal/core/network";

import {
  BALANCES,
  COUNTERPARTY,
  EXTERNAL_WALLET,
  FLUENT_ID,
  hash,
  TOKENS,
  token,
  USD_PRICES,
} from "./fixtures";
import type { NetworkStub, NetworkStubRequest } from "./networkStubs";

/*
 * The services the data-loading components reach, answered from the fixtures: the testnet RPC,
 * the bridge route's source chain RPC, the price feeds, the service's reputation families, the
 * explorer and the bridge's history sources. Each export is a list of `parameters.stubs` entries
 * a story declares.
 */

/** A JSON-RPC 2.0 call, as viem's HTTP transport sends one per request. */
type RpcCall = { id?: number | string; method?: string; params?: unknown[] };

/** What a JSON-RPC call is answered with: its `result`, or an `error` to fail it. */
type RpcAnswer = { result: unknown } | { error: { code: number; message: string } };

/** A 32-byte ABI word holding `value`, as an `eth_call` of a `uint256` getter returns it. */
function word(value: bigint): `0x${string}` {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

/**
 * Stubs that answer every JSON-RPC call to `urls` with `answer(call)`, keeping the call's id. An
 * answer that is a promise is answered when it settles.
 */
function rpcStubs(
  urls: readonly string[],
  answer: (call: RpcCall) => RpcAnswer | Promise<RpcAnswer>,
): NetworkStub[] {
  return urls.map((url) => ({
    url,
    body: ({ body }: NetworkStubRequest) => {
      const call = (body ?? {}) as RpcCall;
      const envelope = (answered: RpcAnswer) => ({ jsonrpc: "2.0", id: call.id ?? 0, ...answered });
      const answered = answer(call);
      return answered instanceof Promise ? answered.then(envelope) : envelope(answered);
    },
  }));
}

/** The testnet chain the preview's Network provider puts every story on. */
export const TESTNET = getFluentChainForNetwork("testnet");

const BALANCE_OF = "0x70a08231";
const NAME = "0x06fdde03";
const SYMBOL = "0x95d89b41";
const DECIMALS = "0x313ce567";

/** An ABI-encoded `string` return value: its offset, its length, then its UTF-8 bytes padded. */
function abiString(value: string): `0x${string}` {
  const bytes = Array.from(new TextEncoder().encode(value), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const padded = bytes.padEnd(Math.ceil(bytes.length / 64) * 64 || 64, "0");
  return `0x${word(32n).slice(2)}${word(BigInt(bytes.length / 2)).slice(2)}${padded}`;
}

/** A token contract a person can paste into Add token: not one of the Default tokens. */
export const USER_TOKEN = {
  address: "0x5ba7c1a1f0e43ddef25d5b5d0a3e0c21b1bf1f6d",
  name: "Storybook Coin",
  symbol: "SBC",
  decimals: 18,
} as const;

/** A token contract that calls itself USDnr without being the Default token. */
export const IMPOSTOR_TOKEN = {
  address: "0x7d2c0e7c9b0a2fa3e4b6c8d1e2f3a4b5c6d7e8f9",
  name: "USDnr",
  symbol: "USDnr",
  decimals: 6,
} as const;

/** What each token contract on the stubbed testnet reports about itself, by lowercased address. */
const CONTRACTS = new Map(
  [
    ...TOKENS.flatMap((entry) =>
      entry.address
        ? [
            {
              address: entry.address,
              name: entry.name,
              symbol: entry.symbol,
              decimals: entry.decimals,
            },
          ]
        : [],
    ),
    USER_TOKEN,
    IMPOSTOR_TOKEN,
  ].map((contract) => [contract.address.toLowerCase(), contract]),
);

/** The fixture balance of the token at `to`, or of the native token when `to` is unset. */
function balanceOf(to?: string): bigint {
  const balance = BALANCES.find((entry) =>
    to ? entry.address?.toLowerCase() === to.toLowerCase() : entry.native,
  );
  return balance?.raw ?? 0n;
}

/** What an `eth_call` to a token contract returns; `0x`, as from an address with no code, else. */
function call({ to, data }: { to?: string; data?: string }): `0x${string}` {
  const contract = to ? CONTRACTS.get(to.toLowerCase()) : undefined;
  if (!contract || !data) return "0x";
  if (data.startsWith(BALANCE_OF)) return word(balanceOf(to));
  if (data.startsWith(NAME)) return abiString(contract.name);
  if (data.startsWith(SYMBOL)) return abiString(contract.symbol);
  if (data.startsWith(DECIMALS)) return word(BigInt(contract.decimals));
  return "0x";
}

// What the Send page's fee estimate reads: 65,000 gas, a token transfer's, at 1 gwei.
const ESTIMATED_GAS = 65_000n;
const GAS_PRICE = 10n ** 9n;

/**
 * The testnet RPC answering the reads the wallet menu takes: `eth_getBalance` and `balanceOf`
 * from `BALANCES`, each token contract's name, symbol and decimals, and the chain id; and the
 * Send page's fee estimate, a fixed gas and gas price whatever the transfer.
 */
export const FLUENT_RPC_STUBS: NetworkStub[] = rpcStubs(
  TESTNET.rpcUrls.default.http,
  ({ method, params }) => {
    if (method === "eth_chainId") return { result: `0x${TESTNET.id.toString(16)}` };
    if (method === "eth_getBalance") return { result: `0x${balanceOf().toString(16)}` };
    if (method === "eth_call") return { result: call((params?.[0] ?? {}) as { to?: string }) };
    if (method === "eth_estimateGas") return { result: `0x${ESTIMATED_GAS.toString(16)}` };
    if (method === "eth_gasPrice") return { result: `0x${GAS_PRICE.toString(16)}` };
    return { error: { code: -32601, message: `${method} is not stubbed` } };
  },
);

/** The testnet RPC failing every call with an error viem does not retry. */
export const FLUENT_RPC_FAILING_STUBS: NetworkStub[] = rpcStubs(
  TESTNET.rpcUrls.default.http,
  () => ({
    error: { code: -32000, message: "header not found" },
  }),
);

/** The testnet RPC leaving every call unanswered, as a node that has stalled. */
export const FLUENT_RPC_STALLED_STUBS: NetworkStub[] = rpcStubs(
  TESTNET.rpcUrls.default.http,
  () => new Promise<RpcAnswer>(() => {}),
);

const COINGECKO_SYMBOL: Readonly<Record<string, string>> = {
  ethereum: "ETH",
  "fluent-network": "BLEND",
};

/**
 * The price feeds `useFluentTokenUsdPrices` reads, answering from `USD_PRICES`: Coinbase's spot
 * price, CoinGecko's chart for the price a day ago (3% lower), and DefiLlama with no coin.
 */
export const PRICE_STUBS: NetworkStub[] = [
  {
    url: "https://api.coinbase.com/v2/prices/",
    body: ({ url }: NetworkStubRequest) => {
      const symbol = /\/prices\/([^-/]+)-USD/.exec(url)?.[1] ?? "";
      const amount = USD_PRICES[symbol];
      return { data: { amount: amount === undefined ? undefined : String(amount) } };
    },
  },
  {
    url: "https://api.coingecko.com/api/v3/coins/",
    body: ({ url }: NetworkStubRequest) => {
      const coin = decodeURIComponent(/\/coins\/([^/]+)\//.exec(url)?.[1] ?? "");
      const price = USD_PRICES[COINGECKO_SYMBOL[coin] ?? ""] ?? 0;
      return { prices: [[Date.now() - 24 * 60 * 60 * 1000, price * 0.97]] };
    },
  },
  { url: "https://coins.llama.fi/", body: { coins: {} } },
];

/**
 * The service's reputation families for the signed-in Fluent ID, one family per tier, in the
 * shape `apps/widget-preview` serves them.
 */
export const FAMILIES_STUBS: NetworkStub[] = [
  {
    url: `${FLUENT_CONNECT_TESTNET_PUBLIC_API_URL}/profile/families/`,
    body: {
      x_handle: "@fluent_builder",
      families: {
        identity: { tier: "A" },
        tester: { tier: "B" },
        builder: { tier: "C" },
        influential: { tier: "D" },
        predictor: { tier: "B" },
      },
    },
  },
];

/** The testnet explorer's API listing no transaction, transfer or user operation for anyone. */
export const EXPLORER_STUBS: NetworkStub[] = [
  {
    url: `${getFluentExplorerBaseUrl("testnet")}/api/`,
    body: { items: [], next_page_params: null },
  },
];

/**
 * The testnet explorer listing one transfer for the fixture Fluent ID, 25 USDnr received from the
 * counterparty, and otherwise answering as `EXPLORER_STUBS` does.
 */
export const EXPLORER_ACTIVITY_STUBS: NetworkStub[] = [
  {
    url: `${getFluentExplorerBaseUrl("testnet")}/api/v2/addresses/${FLUENT_ID}/token-transfers`,
    body: {
      items: [
        {
          transaction_hash: hash("a1"),
          log_index: 0,
          timestamp: "2026-09-24T14:05:00Z",
          from: { hash: COUNTERPARTY },
          to: { hash: FLUENT_ID },
          token: { symbol: "USDnr", address_hash: token("USDnr").address },
          total: { value: "25000000", decimals: "6" },
        },
      ],
      next_page_params: null,
    },
  },
  ...EXPLORER_STUBS,
];

/** The testnet bridge route: Ethereum's test chain to Fluent testnet. */
export const BRIDGE_ROUTE = (() => {
  const route = getFluentBridgeRoute("testnet");
  if (!route) throw new Error("the Storybook's stubs: no testnet bridge route");
  return route;
})();

const ALLOWANCE = "0xdd62ed3e";

/**
 * Returns the bridge route's source chain RPC, as the External wallet's chain answers the
 * Bridge page's reads: the fixture External wallet as its account, 1.5 ETH and 250 of each
 * bridge token held, no allowance given yet, a 0.0001 ETH fee for the bridge's message, and
 * `walletCode` as the code at the wallet's address: none, for an account a key controls.
 */
export function sourceRpcStubs(walletCode: `0x${string}` = "0x"): NetworkStub[] {
  return rpcStubs(BRIDGE_ROUTE.source.rpcUrls.default.http, ({ method, params }) => {
    const source = BRIDGE_ROUTE.source;
    if (method === "eth_chainId") return { result: `0x${source.id.toString(16)}` };
    if (method === "eth_blockNumber") return { result: "0x100" };
    // wagmi's mock connector asks the node for its accounts, as a test node with unlocked ones.
    if (method === "eth_accounts") return { result: [EXTERNAL_WALLET] };
    if (method === "eth_getBalance") return { result: `0x${(15n * 10n ** 17n).toString(16)}` };
    if (method === "eth_getCode") return { result: walletCode };
    if (method === "eth_call") {
      const { to, data } = (params?.[0] ?? {}) as { to?: string; data?: string };
      const token = getBridgeTokens("testnet").find(
        (entry) => entry.l1Address?.toLowerCase() === to?.toLowerCase(),
      );
      if (token && data?.startsWith(BALANCE_OF)) {
        return { result: word(250n * 10n ** BigInt(token.decimals)) };
      }
      if (token && data?.startsWith(ALLOWANCE)) return { result: word(0n) };
      if (to?.toLowerCase() === BRIDGE_ROUTE.bridge.toLowerCase())
        return { result: word(10n ** 14n) };
      return { result: word(0n) };
    }
    return { error: { code: -32601, message: `${method} is not stubbed` } };
  });
}

/** The source chain RPC for an External wallet that is an account a key controls. */
export const SOURCE_RPC_STUBS: NetworkStub[] = sourceRpcStubs();

/** An indexer item of a Deposit from the fixture External wallet to the fixture Fluent ID. */
function deposit(
  seed: string,
  status: BridgeTxItem["status"],
  symbol: string,
  amount: bigint,
  decimals: number,
): BridgeTxItem {
  return {
    amount: String(amount),
    asset_type: symbol === "ETH" ? "native" : "token",
    chain_id: String(BRIDGE_ROUTE.source.id),
    direction: "l1_to_l2",
    fee: "0",
    message_hash: hash(`${seed}f`),
    nonce: seed,
    received_at: status === "relayed" ? "2026-09-25T11:31:00Z" : "",
    received_tx_hash: status === "relayed" ? hash(`${seed}e`) : "",
    recipient: FLUENT_ID,
    sender: EXTERNAL_WALLET,
    sent_at: "2026-09-25T11:28:00Z",
    sent_tx_hash: hash(seed),
    status,
    successful_call: status === "relayed",
    token_decimals: decimals,
    token_symbol: symbol,
    transfer_type: "deposit",
    value: symbol === "ETH" ? String(amount) : "0",
  };
}

/**
 * The bridge's history sources for the fixture External wallet: the indexer listing a completed
 * ETH Deposit and a failed BLEND one, and the Hyperlane explorer listing no fast-path transfer.
 */
export const BRIDGE_HISTORY_STUBS: NetworkStub[] = [
  {
    url: `${BRIDGE_ROUTE.indexerUrl}/indexer/v1/transactions`,
    body: {
      has_more: false,
      limit: 10,
      offset: 0,
      l1_required_confirmations: 12,
      l2_required_confirmations: 1,
      items: [
        deposit("d674", "relayed", "ETH", 10n ** 17n, 18),
        deposit("4cd0", "failed", "BLEND", 125n * 10n ** 17n, 18),
      ],
    },
  },
  { url: "https://api.hyperlane.xyz/v1/graphql", body: { data: { message_view: [] } } },
];

/** The bridge's history sources with the indexer, the primary one, answering 503. */
export const BRIDGE_HISTORY_FAILING_STUBS: NetworkStub[] = [
  { url: `${BRIDGE_ROUTE.indexerUrl}/indexer/v1/transactions`, status: 503, body: "Unavailable" },
  { url: "https://api.hyperlane.xyz/v1/graphql", body: { data: { message_view: [] } } },
];
