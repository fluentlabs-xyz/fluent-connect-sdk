import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { parseUnits, type Address } from "viem";

import { debugWarn } from "../core/debugLogger";
import { findOrderDepositQuoteFault, findOrderWithdrawalQuoteFault } from "./orderDeposit";
import { getOrderDepositQuote, type OrderDepositQuote } from "./orderDepositApi";
import type { FluentBridgeRoute } from "./route";
import type { BridgeToken } from "./tokens";

/**
 * Who a quote is asked for while there is no wallet, or no Fluent ID, to ask for: a price can
 * be shown before either exists. Such a quote is never signed, since the form cannot submit
 * without both and asks again once it has them.
 */
const ORDER_DEPOSIT_PREVIEW_ACCOUNT: Address = "0x000000000000000000000000000000000000dEaD";
/** Large enough that the solver's flat fee never makes the probe a miss. */
const ORDER_DEPOSIT_PROBE_TOKENS = "100";
const ORDER_DEPOSIT_PROBE_STALE_MS = 5 * 60_000;
/** A quote is asked for again this often while the form shows it. */
const ORDER_DEPOSIT_QUOTE_REFRESH_MS = 15_000;
/** How long the amount has to stand still before a quote is asked for it. */
const ORDER_DEPOSIT_QUOTE_SETTLE_MS = 350;

/**
 * Which way an order crosses. A Deposit opens it on Ethereum for the `swap` token and is paid
 * that token's counterpart on Fluent; a Withdrawal opens it on Fluent for the counterpart and is
 * paid the `swap` token on Ethereum.
 */
export type OrderDirection = "deposit" | "withdrawal";

/** What an order for `token` needs to be known before it can be quoted at all. */
type OrderDepositPair = {
  baseUrl: string;
  sourceChainId: number;
  destinationChainId: number;
  tokenIn: Address;
  tokenOut: Address;
  /** Set for a Withdrawal, whose order is held to the order book on Fluent, where there is one. */
  withdrawal?: { orderBook?: Address };
};

function readOrderDepositPair(
  route: FluentBridgeRoute,
  token: BridgeToken,
  deliveredToken: BridgeToken,
  direction: OrderDirection,
): OrderDepositPair | undefined {
  if (token.route !== "swap" || !route.orderApiUrl) return undefined;
  if (!token.l1Address || !deliveredToken.l2Address) return undefined;
  const onEthereum = { chainId: route.source.id, token: token.l1Address };
  const onFluent = { chainId: route.destination.id, token: deliveredToken.l2Address };
  const [from, to] = direction === "deposit" ? [onEthereum, onFluent] : [onFluent, onEthereum];
  return {
    baseUrl: route.orderApiUrl,
    sourceChainId: from.chainId,
    destinationChainId: to.chainId,
    tokenIn: from.token,
    tokenOut: to.token,
    withdrawal: direction === "withdrawal" ? { orderBook: route.withdrawal?.orderBook } : undefined,
  };
}

/** Returns a quote the widget would sign, or `null`: the API had none, or this one is refused. */
async function readSignableQuote(
  pair: OrderDepositPair,
  request: { amountIn: bigint; sender: Address; recipient: Address },
  signal: AbortSignal,
): Promise<OrderDepositQuote | null> {
  const { withdrawal, ...asked } = pair;
  const quote = await getOrderDepositQuote({ ...asked, ...request, signal });
  if (!quote) return null;
  const expected = { quote, ...asked, ...request };
  const fault = withdrawal
    ? findOrderWithdrawalQuoteFault({ ...expected, orderBook: withdrawal.orderBook })
    : findOrderDepositQuoteFault(expected);
  if (fault) {
    debugWarn(`[FluentBridge] refused an Order deposit quote: ${fault}`, quote);
    return null;
  }
  return quote;
}

/**
 * Reports whether `token` crosses as an Order deposit right now, asked once per form with a
 * quote for a round amount that is never shown and never signed. While the answer is out the form waits
 * (`checking`); a miss, a refused quote and a request that failed all leave the token on the
 * route it had before, through the swap facility and the bridge.
 *
 * With `direction` `"withdrawal"` the question is the other way round: whether `deliveredToken`
 * leaves Fluent as an order paid out in `token` on Ethereum.
 */
export function useOrderDepositRoute({
  route,
  token,
  deliveredToken,
  direction = "deposit",
}: {
  route: FluentBridgeRoute;
  /** The `swap` token, held on Ethereum. */
  token: BridgeToken;
  /** Its counterpart on Fluent. */
  deliveredToken: BridgeToken;
  direction?: OrderDirection;
}): {
  available: boolean;
  checking: boolean;
  /** The probe's quote, for a round amount nobody typed: a second reading of the solver's fee. */
  probe?: OrderDepositQuote;
} {
  const pair = readOrderDepositPair(route, token, deliveredToken, direction);
  const probe = useQuery({
    queryKey: [
      "fluent-order-deposit-route",
      pair?.baseUrl,
      pair?.sourceChainId,
      pair?.destinationChainId,
      pair?.tokenIn,
      pair?.tokenOut,
    ],
    queryFn: async ({ signal }) => {
      if (!pair) throw new Error("useOrderDepositRoute: pair is missing");
      return readSignableQuote(
        pair,
        {
          amountIn: parseUnits(
            ORDER_DEPOSIT_PROBE_TOKENS,
            (direction === "deposit" ? token : deliveredToken).decimals,
          ),
          sender: ORDER_DEPOSIT_PREVIEW_ACCOUNT,
          recipient: ORDER_DEPOSIT_PREVIEW_ACCOUNT,
        },
        signal,
      );
    },
    enabled: Boolean(pair),
    staleTime: ORDER_DEPOSIT_PROBE_STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return {
    available: Boolean(pair) && Boolean(probe.data),
    checking: Boolean(pair) && probe.isPending,
    probe: pair ? (probe.data ?? undefined) : undefined,
  };
}

/** Returns `value` once it has stopped changing for `delayMs`. */
function useSettledValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, value]);
  return settled;
}

export type OrderDepositQuoteState = {
  /** The quote for exactly the amount passed in; never one for an amount typed before it. */
  quote?: OrderDepositQuote;
  /** A quote for the amount is on its way. */
  loading: boolean;
  /** The API has no quote for this amount, or gave one the widget refuses to sign. */
  missing: boolean;
  /** The request itself failed; the next refresh asks again. */
  failed: boolean;
};

/**
 * Returns the quote for an Order deposit of `amountIn`, asked for once the amount has stood
 * still and again every `ORDER_DEPOSIT_QUOTE_REFRESH_MS`, because a quote ages. `paused` stops
 * the refresh: a quote must not change under a deposit that is being signed.
 *
 * With `direction` `"withdrawal"` it is the quote for `amountIn` of `deliveredToken` leaving
 * Fluent, paid out in `token` on Ethereum.
 */
export function useOrderDepositQuote({
  route,
  token,
  deliveredToken,
  amountIn,
  sender,
  recipient,
  enabled,
  paused,
  direction = "deposit",
}: {
  route: FluentBridgeRoute;
  /** The `swap` token, held on Ethereum. */
  token: BridgeToken;
  /** Its counterpart on Fluent. */
  deliveredToken: BridgeToken;
  amountIn?: bigint;
  /** Who opens the order, once known: a Deposit's External wallet, a Withdrawal's Widget account. */
  sender?: Address;
  /** Who the solver pays, once known: a Deposit's credited account, a Withdrawal's recipient. */
  recipient?: Address;
  enabled: boolean;
  paused: boolean;
  direction?: OrderDirection;
}): OrderDepositQuoteState {
  const pair = readOrderDepositPair(route, token, deliveredToken, direction);
  const settledAmount = useSettledValue(amountIn, ORDER_DEPOSIT_QUOTE_SETTLE_MS);
  const wanted = enabled && Boolean(pair) && amountIn !== undefined && amountIn > 0n;
  const settled = wanted && settledAmount === amountIn;
  const from = sender ?? ORDER_DEPOSIT_PREVIEW_ACCOUNT;
  const to = recipient ?? ORDER_DEPOSIT_PREVIEW_ACCOUNT;

  const query = useQuery({
    queryKey: [
      "fluent-order-deposit-quote",
      pair?.baseUrl,
      pair?.sourceChainId,
      pair?.destinationChainId,
      pair?.tokenIn,
      pair?.tokenOut,
      settledAmount?.toString(),
      from,
      to,
    ],
    queryFn: ({ signal }) => {
      if (!pair || settledAmount === undefined) {
        const missing = !pair ? "pair" : "settledAmount";
        throw new Error(`useOrderDepositQuote: ${missing} is missing`);
      }
      return readSignableQuote(
        pair,
        { amountIn: settledAmount, sender: from, recipient: to },
        signal,
      );
    },
    enabled: settled,
    staleTime: ORDER_DEPOSIT_QUOTE_REFRESH_MS,
    refetchInterval: paused ? false : ORDER_DEPOSIT_QUOTE_REFRESH_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (!wanted) return { loading: false, missing: false, failed: false };
  if (!settled || query.isPending) return { loading: true, missing: false, failed: false };
  // A refresh that failed keeps the quote it could not replace, so `data` is read first.
  if (query.data) return { quote: query.data, loading: false, missing: false, failed: false };
  return { loading: false, missing: query.data === null, failed: query.isError };
}
