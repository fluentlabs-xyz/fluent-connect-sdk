import type { Address } from "viem";

import type { FluentWidgetNetwork } from "../core/network";

export type BridgeTokenSymbol = "ETH" | "BLEND" | "USDnr" | "USDC";

/**
 * How a token crosses the bridge. Addresses and routing mirror the Portal's:
 *
 * - `native`     — ETH through `nativeGateway.sendNativeTokens`.
 * - `canonical`  — an ERC-20 the L1 gateway pegs onto Fluent:
 *                  `approve` → `erc20Gateway.sendTokens`. BLEND is one; its L2
 *                  address is what `computeOtherSidePeggedTokenAddress` returns.
 * - `fast-path`  — an ERC-20 that exists natively on both chains at the same
 *                  address, so the gateway cannot mint it on the other side:
 *                  `approve` → `fastPathPortal.sendToken`. USDnr is one.
 * - `swap`       — a stablecoin Fluent does not settle. It is converted to
 *                  `swapTo` on Ethereum first, at par, through the M^0 swap
 *                  facility, and *that* token is then bridged by its own route.
 *                  USDC → USDnr is the one case; it is what arrives on Fluent.
 *                  Where the route has an order API that quotes the pair, the
 *                  token crosses as an Order deposit instead: one order on
 *                  Ethereum, and a solver pays `swapTo` on Fluent.
 *
 * A Withdrawal takes the first three routes the other way, calling Fluent's own gateway or the
 * portal; `./withdrawal.ts` builds its calls. The facility converts into `swapTo` only, so a
 * `swap` token has no way back but an order: where the order API quotes the pair, `swapTo` leaves
 * Fluent as an Order withdrawal and the solver pays the `swap` token on Ethereum.
 */
export type BridgeTokenRoute = "native" | "canonical" | "fast-path" | "swap";

export type BridgeToken = {
  /**
   * One of `BridgeTokenSymbol` for a token the Bridge page lists. An Unverified token carries
   * whatever its contract calls itself, which may be a listed token's symbol.
   */
  symbol: string;
  name: string;
  decimals: number;
  route: BridgeTokenRoute;
  /** Token on the source chain; absent for the native asset. */
  l1Address?: Address;
  /** Token on Fluent; absent for the native asset. For `swap`, the token that arrives. */
  l2Address?: Address;
  /** `swap` only: what the token is converted into before it is bridged. */
  swapTo?: BridgeTokenSymbol;
  /** Why it cannot be bridged on this network — shown, and the option disabled. */
  unavailableReason?: string;
  /**
   * Set on an Unverified token (`./unverifiedToken.ts`). Whatever reads a glyph, a price or a
   * Fluent swap by `symbol` checks this first: the symbol is the contract's own claim.
   */
  unverified?: true;
};

/** A token the Bridge page lists: its `symbol` is one of the page's own. */
export type ListedBridgeToken = BridgeToken & { symbol: BridgeTokenSymbol; unverified?: undefined };

const ETH: ListedBridgeToken = { symbol: "ETH", name: "Ether", decimals: 18, route: "native" };

const MAINNET_ONLY = "Ethereum mainnet only";

const USDNR_MAINNET: Address = "0xD48e565561416dE59DA1050ED70b8d75e8eF28f9";

const TOKENS_BY_NETWORK: Record<FluentWidgetNetwork, readonly ListedBridgeToken[]> = {
  mainnet: [
    ETH,
    {
      symbol: "BLEND",
      name: "Fluent",
      decimals: 18,
      route: "canonical",
      l1Address: "0xd8a271974e8edae9d7b58e3370dc1669427503f4",
      l2Address: "0x1385B8f55A84f2BdA13EeD4099d29Eae03d553b2",
    },
    {
      symbol: "USDnr",
      name: "USDnr",
      decimals: 6,
      route: "fast-path",
      l1Address: USDNR_MAINNET,
      l2Address: USDNR_MAINNET,
    },
    {
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      route: "swap",
      l1Address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      l2Address: USDNR_MAINNET,
      swapTo: "USDnr",
    },
  ],
  // The Portal lists no Sepolia origin for any of these: the testnet BLEND and
  // USDnr the widget shows are L2-only mocks with nothing to bridge them from.
  testnet: [
    ETH,
    {
      symbol: "BLEND",
      name: "Fluent",
      decimals: 18,
      route: "canonical",
      unavailableReason: MAINNET_ONLY,
    },
    {
      symbol: "USDnr",
      name: "USDnr",
      decimals: 18,
      route: "fast-path",
      unavailableReason: MAINNET_ONLY,
    },
    {
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      route: "swap",
      swapTo: "USDnr",
      unavailableReason: MAINNET_ONLY,
    },
  ],
};

export function getBridgeTokens(network: FluentWidgetNetwork): readonly ListedBridgeToken[] {
  return TOKENS_BY_NETWORK[network];
}

/**
 * Returns the tokens a Withdrawal can carry on `network`: every bridge token but the `swap`
 * ones, which are held on Ethereum only. One the network cannot bridge stays listed, with its
 * `unavailableReason`.
 */
export function getWithdrawalTokens(network: FluentWidgetNetwork): readonly ListedBridgeToken[] {
  return TOKENS_BY_NETWORK[network].filter((token) => token.route !== "swap");
}

/**
 * Returns the token an Order withdrawal of `token` is paid out in on Ethereum: the `swap` token
 * that arrives on Fluent as `token`. `undefined` for a token no order carries, and on a network
 * that does not bridge the pair.
 */
export function getOrderWithdrawalToken(
  network: FluentWidgetNetwork,
  token: BridgeToken,
): ListedBridgeToken | undefined {
  if (!isBridgeTokenAvailable(token)) return undefined;
  return TOKENS_BY_NETWORK[network].find(
    (candidate) =>
      candidate.route === "swap" &&
      candidate.swapTo === token.symbol &&
      isBridgeTokenAvailable(candidate),
  );
}

/**
 * Returns the token the Withdrawal form opens with: USDnr where an Order withdrawal pays it out
 * as USDC, the way back for the Deposit most deposits are, and ETH on a network without it.
 */
export function getDefaultWithdrawalToken(network: FluentWidgetNetwork): ListedBridgeToken {
  const usdnr = getBridgeToken(network, "USDnr");
  return getOrderWithdrawalToken(network, usdnr) ? usdnr : getBridgeToken(network, "ETH");
}

/**
 * Returns the token the Bridge page opens with: USDC where it can be bridged, so the page starts
 * on the Order deposit to USDnr that most deposits are, and ETH on a network without it.
 */
export function getDefaultBridgeToken(network: FluentWidgetNetwork): ListedBridgeToken {
  const usdc = getBridgeToken(network, "USDC");
  return isBridgeTokenAvailable(usdc) ? usdc : getBridgeToken(network, "ETH");
}

export function getBridgeToken(
  network: FluentWidgetNetwork,
  symbol: BridgeTokenSymbol,
): ListedBridgeToken {
  const token = TOKENS_BY_NETWORK[network].find((t) => t.symbol === symbol);
  if (!token) throw new Error(`Unknown bridge token ${symbol}`);
  return token;
}

/**
 * Returns the Delivered token of `token`: its `swapTo` on a `swap` route, the token itself
 * otherwise. An Unverified token is delivered as itself, whatever its fields say.
 */
export function getDeliveredToken(network: FluentWidgetNetwork, token: BridgeToken): BridgeToken {
  return !token.unverified && token.route === "swap" && token.swapTo
    ? getBridgeToken(network, token.swapTo)
    : token;
}

export function isBridgeTokenAvailable(token: BridgeToken): boolean {
  if (token.unavailableReason) return false;
  if (token.route === "native") return true;
  if (token.route === "swap") return Boolean(token.l1Address && token.l2Address && token.swapTo);
  return Boolean(token.l1Address && token.l2Address);
}
