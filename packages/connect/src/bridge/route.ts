import { l1DefinitionToViemChain } from "@fluent.xyz/connect-sdk";
import { getFluentChain, getL1ForFluentChain } from "@fluent.xyz/registry";
import type { Address, Chain } from "viem";

import { getFluentWidgetNetworkEndpoints } from "../core/config";
import { getFluentChainForNetwork, type FluentWidgetNetwork } from "../core/network";
import { getBridgeIndexerUrl } from "./txHistory";

/**
 * The Fluent-side contracts a Withdrawal calls. They mirror the Ethereum-side ones a Deposit
 * calls, and its fee is paid in Fluent's ETH.
 */
export type FluentWithdrawalContracts = {
  /** `sendNativeTokens(recipient)`: what an ETH Withdrawal calls. */
  nativeGateway: Address;
  /** `sendTokens(token, to, amount)`: what a canonical ERC-20 Withdrawal calls. */
  erc20Gateway?: Address;
  /** `sendToken(...)` for tokens that live natively on both chains (USDnr). */
  fastPathPortal?: Address;
  /** Prices the cross-chain message; the Withdrawal sends it as extra `value`. */
  bridge: Address;
  /**
   * The order book an Order withdrawal opens its order on. The order's calls are written by a
   * service, and the widget signs none that goes anywhere else; absent, no Order withdrawal is
   * signed.
   */
  orderBook?: Address;
};

/** The order book on Fluent, per Network that has one. */
const FLUENT_ORDER_BOOK: Partial<Record<FluentWidgetNetwork, Address>> = {
  mainnet: "0xe39B012AB3b20E94a9beEa557eB0DE4171D4D3E4",
};

/**
 * The Fluent bridge between Ethereum (Sepolia for testnet) and Fluent, named by the direction a
 * Deposit takes: `source` is Ethereum and `destination` is Fluent, and a Withdrawal crosses the
 * other way. A Deposit's fees are paid in the source chain's ETH.
 *
 * Every non-Ethereum chain goes to the Portal: those ride Hyperlane warp routes. Which assets
 * cross, and how, is `./tokens.ts`.
 */
export type FluentBridgeRoute = {
  /** Ethereum: where a Deposit is signed and a Withdrawal is paid out. */
  source: Chain;
  /** Fluent: where a Deposit lands and a Withdrawal is sent from. */
  destination: Chain;
  /** The bridge indexer's base URL: where a Deposit's history and relay outcome are read. */
  indexerUrl: string;
  /** `sendNativeTokens(recipient)` — what an ETH deposit calls. */
  nativeGateway: Address;
  /** `sendTokens(token, to, amount)` — what a canonical ERC-20 deposit calls. */
  erc20Gateway?: Address;
  /** `sendToken(...)` for tokens that live natively on both chains (USDnr). */
  fastPathPortal?: Address;
  /** M^0 facility that turns USDC into USDnr on Ethereum before it is bridged. */
  swapFacility?: Address;
  /** Prices the cross-chain message; the deposit sends it as extra `value`. */
  bridge: Address;
  /**
   * Base URL of the service that quotes and follows an Order deposit. Absent where the network
   * has none, and USDC then crosses through the swap facility and the bridge.
   */
  orderApiUrl?: string;
  /** Absent where the registry lacks Fluent's gateway or bridge, and no Withdrawal is offered. */
  withdrawal?: FluentWithdrawalContracts;
};

/**
 * Returns the bridge route of `network`, or `null` where the registry lacks its L1 pairing or
 * gateway.
 *
 * @param orderDepositUrl The widget's resolved `orderDepositUrl`. A caller that only needs the
 * chains leaves it out and gets the network default.
 */
export function getFluentBridgeRoute(
  network: FluentWidgetNetwork,
  orderDepositUrl: string = getFluentWidgetNetworkEndpoints(network).orderDepositUrl,
): FluentBridgeRoute | null {
  const destination = getFluentChainForNetwork(network);
  const definition = getFluentChain(network === "mainnet" ? "mainnet" : "testnet");
  const l1 = getL1ForFluentChain(definition);
  const nativeGateway = l1?.contracts?.nativeGateway?.address;
  const bridge = l1?.contracts?.fluentBridge?.address;
  const erc20Gateway = l1?.contracts?.erc20Gateway?.address as Address | undefined;
  const fastPathPortal = l1?.contracts?.fastPathPortal?.address as Address | undefined;
  const swapFacility = l1?.contracts?.swapFacility?.address as Address | undefined;

  // A network whose L1 pairing or gateway the registry does not carry has no
  // route to offer — the page says so rather than rendering a form that cannot
  // submit.
  if (!l1 || !nativeGateway || !bridge) return null;

  const l2NativeGateway = definition.contracts?.nativeGateway?.address as Address | undefined;
  const l2Bridge = definition.contracts?.fluentBridge?.address as Address | undefined;

  return {
    source: l1DefinitionToViemChain(l1),
    destination,
    indexerUrl: getBridgeIndexerUrl(network),
    nativeGateway: nativeGateway as Address,
    erc20Gateway,
    fastPathPortal,
    swapFacility,
    bridge: bridge as Address,
    orderApiUrl: orderDepositUrl || undefined,
    withdrawal:
      l2NativeGateway && l2Bridge
        ? {
            nativeGateway: l2NativeGateway,
            erc20Gateway: definition.contracts?.erc20Gateway?.address as Address | undefined,
            // One portal at one address on both chains, which the registry lists under the L1.
            fastPathPortal,
            bridge: l2Bridge,
            orderBook: FLUENT_ORDER_BOOK[network],
          }
        : undefined,
  };
}
