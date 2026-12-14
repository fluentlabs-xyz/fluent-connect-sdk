import {
  BaseError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
  HttpRequestError,
  RpcError,
  SocketClosedError,
  TimeoutError,
  WebSocketRequestError,
  erc20Abi,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";

import { readStoredValue, resolveLocalStorage, writeStoredValue } from "../core/browserStorage";
import type { FluentWidgetNetwork } from "../core/network";
import { erc20GatewayAbi } from "./abi";
import type { FluentBridgeRoute } from "./route";
import { getBridgeTokens, type BridgeToken, type BridgeTokenSymbol } from "./tokens";

type Storage = ReturnType<typeof resolveLocalStorage>;

/** An Unverified token: an ERC-20 the canonical bridge carries, named by its address on Ethereum. */
export type UnverifiedBridgeToken = BridgeToken & {
  route: "canonical";
  l1Address: Address;
  l2Address: Address;
  unverified: true;
};

/** The longest symbol and name an Unverified token is shown with; a contract may return any text. */
const MAX_SYMBOL_LENGTH = 16;
const MAX_NAME_LENGTH = 48;
/** The most decimals an amount field parses (`BRIDGE_AMOUNT_MAX_DECIMALS`). */
const MAX_DECIMALS = 18;
/** How many Unverified tokens a browser keeps per Network, the latest first. */
const MAX_STORED = 12;

const KEY_PREFIX = "fluent-connect:bridge-unverified-tokens:v1";

/**
 * The ERC-20s on Ethereum that cross through a gateway of their own and not through the ERC-20
 * gateway an Unverified token is sent to. WETH is unwrapped by its gateway and lands as Fluent's
 * WETH9; sent through the ERC-20 gateway it would land as another, pegged token that nothing on
 * Fluent trades. The addresses are the Portal's.
 */
const TOKENS_WITH_THEIR_OWN_GATEWAY: Record<FluentWidgetNetwork, readonly Address[]> = {
  mainnet: ["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
  testnet: ["0xf45833a668625dF12A2a9b03Ca4a52F22EBd6C6C"],
};

/**
 * Text a contract returned, cut to what a row can show. Control and format characters are
 * dropped: a contract's name could otherwise turn the text around it right to left, or hide in
 * it, and the row's "unverified" with it. Cut by code point, so no character is cut in half.
 */
function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const printable = Array.from(value).filter((char) => !/[\p{Cc}\p{Cf}]/u.test(char));
  return Array.from(printable.join("").trim()).slice(0, maxLength).join("");
}

/**
 * Answers `undefined` for a read the contract itself refused or answered in another shape, and
 * throws where the node did not answer the read at all: an endpoint that is down, slow, failing
 * inside, or limiting its callers says nothing about whether the address is a token.
 *
 * A revert is told by what the node says of it, and before anything else: viem also reports a
 * node's internal error as a reverted call, which it is not.
 */
function absentUnlessUnanswered(error: unknown): undefined {
  if (!(error instanceof BaseError)) throw error;
  const refused = error.walk(
    (cause) =>
      cause instanceof ExecutionRevertedError || cause instanceof ContractFunctionZeroDataError,
  );
  if (refused) return undefined;
  const unanswered = error.walk(
    (cause) =>
      cause instanceof RpcError ||
      cause instanceof HttpRequestError ||
      cause instanceof WebSocketRequestError ||
      cause instanceof SocketClosedError ||
      cause instanceof TimeoutError,
  );
  if (unanswered) throw error;
  // What is left is an answer that does not decode as the ERC-20 function's.
  return undefined;
}

/** What a lookup of an address typed into the Bridge page's token search found. */
export type UnverifiedTokenLookup =
  /** The address is a token the page lists already, which is picked by its symbol. */
  | { kind: "listed"; symbol: BridgeTokenSymbol }
  | { kind: "unverified"; token: UnverifiedBridgeToken }
  /** A token that crosses through a gateway of its own, which this page does not send to. */
  | { kind: "unsupported" }
  /** No ERC-20 the bridge can carry answers at the address on Ethereum. */
  | { kind: "none" };

/**
 * Looks `address` up as an ERC-20 on Ethereum that a Deposit can carry over the canonical
 * bridge, and where it arrives on Fluent: the token the gateway maps it to when it was bridged
 * from Fluent, and otherwise the pegged token the gateway deploys for it there.
 *
 * Answers `none` for an address with no `symbol` or `decimals`, for a token of more than 18
 * decimals, and on a route without an ERC-20 gateway, and `unsupported` for a token that has a
 * gateway of its own. A read the node did not answer, and any failed read of the gateway,
 * throws the client's own error: neither what the address is nor where a token arrives is
 * guessed.
 */
export async function lookUpUnverifiedToken({
  client,
  route,
  network,
  address: typed,
}: {
  /** A client of Ethereum, the chain the address is on. */
  client: PublicClient;
  route: FluentBridgeRoute;
  network: FluentWidgetNetwork;
  /** In any casing: an address typed all in capitals is the same address. */
  address: string;
}): Promise<UnverifiedTokenLookup> {
  if (!isAddress(typed, { strict: false })) return { kind: "none" };
  // Checksummed here, since viem's reads refuse an address whose casing is not a checksum.
  const address = getAddress(typed.toLowerCase());
  const listed = getBridgeTokens(network).find(
    (token) => token.l1Address?.toLowerCase() === address.toLowerCase(),
  );
  if (listed) return { kind: "listed", symbol: listed.symbol };
  const lower = address.toLowerCase();
  if (TOKENS_WITH_THEIR_OWN_GATEWAY[network].some((token) => token.toLowerCase() === lower)) {
    return { kind: "unsupported" };
  }

  const gateway = route.erc20Gateway;
  if (!gateway) return { kind: "none" };

  const read = { address, abi: erc20Abi } as const;
  const [symbol, decimals, name] = await Promise.all([
    client.readContract({ ...read, functionName: "symbol" }).catch(absentUnlessUnanswered),
    client.readContract({ ...read, functionName: "decimals" }).catch(absentUnlessUnanswered),
    client.readContract({ ...read, functionName: "name" }).catch(absentUnlessUnanswered),
  ]);
  const shownSymbol = cleanText(symbol, MAX_SYMBOL_LENGTH);
  if (!shownSymbol || typeof decimals !== "number" || decimals > MAX_DECIMALS) {
    return { kind: "none" };
  }

  const [origin, pegged] = await Promise.all([
    client.readContract({
      address: gateway,
      abi: erc20GatewayAbi,
      functionName: "getTokenMapping",
      args: [address],
    }),
    // The gateway sits at one address on both chains, and names itself as the other side's.
    client.readContract({
      address: gateway,
      abi: erc20GatewayAbi,
      functionName: "computeOtherSidePeggedTokenAddress",
      args: [gateway, address],
    }),
  ]);
  const l2Address = origin !== zeroAddress ? origin : pegged;
  if (l2Address === zeroAddress) return { kind: "none" };

  return {
    kind: "unverified",
    token: {
      symbol: shownSymbol,
      name: cleanText(name, MAX_NAME_LENGTH) || shownSymbol,
      decimals,
      route: "canonical",
      l1Address: address,
      l2Address: getAddress(l2Address),
      unverified: true,
    },
  };
}

function storageKey(network: FluentWidgetNetwork): string {
  return `${KEY_PREFIX}:${network}`;
}

/** Narrows one stored entry, which any script of the App's origin may have written. */
function parseStored(value: unknown): UnverifiedBridgeToken | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { symbol, name, decimals, l1Address, l2Address } = value as Record<string, unknown>;
  const shownSymbol = cleanText(symbol, MAX_SYMBOL_LENGTH);
  if (
    !shownSymbol ||
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_DECIMALS ||
    typeof l1Address !== "string" ||
    typeof l2Address !== "string" ||
    !isAddress(l1Address) ||
    !isAddress(l2Address)
  ) {
    return undefined;
  }
  return {
    symbol: shownSymbol,
    name: cleanText(name, MAX_NAME_LENGTH) || shownSymbol,
    decimals,
    route: "canonical",
    l1Address: getAddress(l1Address),
    l2Address: getAddress(l2Address),
    unverified: true,
  };
}

/**
 * Returns the Unverified tokens this browser picked on `network`, the latest first, without any
 * the page lists by now. An unreadable or malformed store is an empty list.
 */
export function readStoredUnverifiedTokens(
  network: FluentWidgetNetwork,
  storage: Storage = resolveLocalStorage(),
): UnverifiedBridgeToken[] {
  const raw = readStoredValue(storage, storageKey(network));
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const listed = new Set(
    getBridgeTokens(network).flatMap((token) => token.l1Address?.toLowerCase() ?? []),
  );
  const seen = new Set<string>();
  const tokens: UnverifiedBridgeToken[] = [];
  for (const entry of parsed) {
    const token = parseStored(entry);
    const key = token?.l1Address.toLowerCase();
    if (!token || !key || listed.has(key) || seen.has(key)) continue;
    seen.add(key);
    tokens.push(token);
  }
  return tokens.slice(0, MAX_STORED);
}

function writeStored(
  network: FluentWidgetNetwork,
  tokens: readonly UnverifiedBridgeToken[],
  storage: Storage,
) {
  writeStoredValue(
    storage,
    storageKey(network),
    JSON.stringify(
      tokens.map(({ symbol, name, decimals, l1Address, l2Address }) => ({
        symbol,
        name,
        decimals,
        l1Address,
        l2Address,
      })),
    ),
  );
}

/**
 * Drops the token at `l1Address` from the Unverified tokens kept for `network` and returns the
 * list as it now stands: Ethereum no longer answers for it as a token the bridge can carry.
 */
export function forgetUnverifiedToken(
  network: FluentWidgetNetwork,
  l1Address: Address,
  storage: Storage = resolveLocalStorage(),
): UnverifiedBridgeToken[] {
  const next = readStoredUnverifiedTokens(network, storage).filter(
    (stored) => stored.l1Address.toLowerCase() !== l1Address.toLowerCase(),
  );
  writeStored(network, next, storage);
  return next;
}

/** Reports whether two Unverified tokens are the same token with the same fields. */
export function sameUnverifiedToken(a: UnverifiedBridgeToken, b: UnverifiedBridgeToken): boolean {
  return (
    a.l1Address === b.l1Address &&
    a.l2Address === b.l2Address &&
    a.symbol === b.symbol &&
    a.name === b.name &&
    a.decimals === b.decimals
  );
}

/**
 * Keeps `token` as the latest Unverified token picked on `network` and returns the list as it
 * now stands, whether or not the browser accepted the write.
 */
export function storeUnverifiedToken(
  network: FluentWidgetNetwork,
  token: UnverifiedBridgeToken,
  storage: Storage = resolveLocalStorage(),
): UnverifiedBridgeToken[] {
  const others = readStoredUnverifiedTokens(network, storage).filter(
    (stored) => stored.l1Address.toLowerCase() !== token.l1Address.toLowerCase(),
  );
  const next = [token, ...others].slice(0, MAX_STORED);
  writeStored(network, next, storage);
  return next;
}
