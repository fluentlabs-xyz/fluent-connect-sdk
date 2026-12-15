import type { Address, Hash } from "viem";

import type { HyperlaneTransfer } from "./hyperlaneHistory";
import type { OrderDeposit, OrderDepositStatus } from "./orderDepositApi";
import type { FluentBridgeRoute } from "./route";
import type { BridgeToken } from "./tokens";
import type { BridgeTxItem } from "./txHistory";

export type BridgeHistoryStatus = "completed" | "pending" | "confirming" | "failed";

/**
 * One transfer as the history list shows it, whichever system recorded it: the
 * canonical bridge indexer (ETH, BLEND) or the Hyperlane explorer (USDnr over
 * the fast path). The two agree on what a row needs — when it left, the hash
 * that delivered it, how it ended — and on nothing else, so they meet here.
 * A Deposit the widget saw signed is a third source, until the indexer lists it, and the
 * order API, which lists the wallet's Order deposits, is a fourth.
 */
export type BridgeHistoryRow = {
  id: string;
  source: "indexer" | "hyperlane" | "widget" | "order";
  sentAt: string;
  status: BridgeHistoryStatus;
  direction: "l1_to_l2" | "l2_to_l1";
  sentTxHash: string;
  /** Present once the transfer has landed on the target chain. */
  receivedTxHash?: string;
  tokenSymbol?: string;
  /**
   * The symbol is a stranger contract's own claim: an Unverified token, or a token the indexer
   * names that the Bridge page does not list. Such a row is lent no glyph and no USD price that
   * a Default token of the same symbol has.
   */
  unverified?: true;
  amount?: bigint;
  decimals?: number;
};

/** A row the user opened from the list, with the wallet it was listed for. */
export type BridgeActivitySelection = { row: BridgeHistoryRow; account: string };

const INDEXER_STATUS: Record<BridgeTxItem["status"], BridgeHistoryStatus> = {
  relayed: "completed",
  pending: "pending",
  // The indexer's own spelling — a fresh transfer still waiting for confirmations.
  unconrirmed: "confirming",
  failed: "failed",
};

/**
 * Reports whether the indexer's symbol names a token the Bridge page lists on the canonical
 * bridge: the chain's own coin, which no contract can pose as in a `native` transfer, and a
 * token whose contract on Ethereum is a listed `canonical` token's. Told by the address and
 * never by the symbol, which any contract may call itself; a row without the address is not
 * trusted. USDnr and USDC never cross this bridge, so a row calling itself either is another
 * token's.
 */
function indexerSymbolIsListed(item: BridgeTxItem, tokens: readonly BridgeToken[]): boolean {
  if (item.asset_type === "native") return true;
  const l1Address = item.token_l1_address?.toLowerCase();
  if (!l1Address) return false;
  return tokens.some(
    (token) =>
      token.route === "canonical" &&
      !token.unverified &&
      token.symbol === item.token_symbol &&
      token.l1Address?.toLowerCase() === l1Address,
  );
}

/**
 * Returns an indexer transfer as a history row. The row is `unverified` where its symbol is
 * not a listed token's by `indexerSymbolIsListed`, so that it is lent no glyph and no price.
 *
 * @param tokens The tokens the Bridge page lists on the row's Network.
 */
export function rowFromIndexer(
  item: BridgeTxItem,
  tokens: readonly BridgeToken[],
): BridgeHistoryRow {
  return {
    id: `indexer:${item.sent_tx_hash}:${item.nonce ?? ""}`,
    source: "indexer",
    sentAt: item.sent_at,
    status: INDEXER_STATUS[item.status] ?? "pending",
    direction: item.direction,
    sentTxHash: item.sent_tx_hash,
    receivedTxHash: item.received_tx_hash || undefined,
    tokenSymbol: item.token_symbol,
    ...(item.token_symbol && !indexerSymbolIsListed(item, tokens) ? { unverified: true } : {}),
    amount: item.amount ? BigInt(item.amount) : undefined,
    decimals: item.token_decimals,
  };
}

/**
 * A Deposit signed on the Bridge page, as the widget recorded it at the signature. The indexer
 * lists a deposit only once it has seen the transaction, and the Bridge page that follows it
 * may be gone by then, so the widget keeps this until the indexer's row for the same hash
 * takes over.
 */
export type SentBridgeDeposit = {
  sentTxHash: Hash;
  /** The External wallet that signed it: the indexer lists deposits by sender. */
  sender: Address;
  tokenSymbol: string;
  /** Set where the Deposit carries an Unverified token, whose symbol names nothing listed. */
  unverified?: true;
  /**
   * Set with `unverified`: the Token identity the Deposit arrives as on Fluent and the address
   * it is credited to, for whoever keeps the arrived token as a User token.
   */
  arrivesAs?: { chainId: number; address: Address; holder: Address };
  /** In the Delivered token's smallest unit. */
  amount: bigint;
  decimals: number;
  /** ISO 8601, like the indexer's `sent_at`. */
  sentAt: string;
};

export function rowFromSentDeposit(deposit: SentBridgeDeposit): BridgeHistoryRow {
  return {
    id: `widget:${deposit.sentTxHash}`,
    source: "widget",
    sentAt: deposit.sentAt,
    status: "pending",
    direction: "l1_to_l2",
    sentTxHash: deposit.sentTxHash,
    tokenSymbol: deposit.tokenSymbol,
    ...(deposit.unverified ? { unverified: true } : {}),
    amount: deposit.amount,
    decimals: deposit.decimals,
  };
}

/** Reports whether a row still has an outcome to wait for. */
export function rowInFlight(row: BridgeHistoryRow): boolean {
  return row.status === "pending" || row.status === "confirming";
}

export function rowFromHyperlane(
  transfer: HyperlaneTransfer,
  route: FluentBridgeRoute,
  token?: BridgeToken,
): BridgeHistoryRow {
  return {
    id: `hyperlane:${transfer.msgId}`,
    source: "hyperlane",
    sentAt: transfer.sentAt,
    status: transfer.isDelivered ? "completed" : "pending",
    direction: transfer.originChainId === route.source.id ? "l1_to_l2" : "l2_to_l1",
    sentTxHash: transfer.originTxHash ?? transfer.msgId,
    receivedTxHash: transfer.isDelivered ? transfer.destinationTxHash : undefined,
    tokenSymbol: token?.symbol,
    amount: transfer.amount,
    decimals: token?.decimals,
  };
}

const ORDER_STATUS: Record<OrderDepositStatus, BridgeHistoryStatus> = {
  filled: "completed",
  open: "pending",
  cancelled: "failed",
};

/**
 * Returns an Order deposit as a history row, or `undefined` for an order whose opening
 * transaction the order API does not name: the row would have nothing to link to, and nothing
 * to be matched by against a Deposit the widget saw signed.
 *
 * @param deliveredToken The Delivered token the solver pays, when the widget knows it.
 */
export function rowFromOrder(
  order: OrderDeposit,
  deliveredToken?: BridgeToken,
): BridgeHistoryRow | undefined {
  if (!order.openTxHash) return undefined;
  return {
    id: `order:${order.orderId}`,
    source: "order",
    sentAt: new Date(order.createdAt * 1000).toISOString(),
    status: ORDER_STATUS[order.status],
    direction: "l1_to_l2",
    sentTxHash: order.openTxHash,
    receivedTxHash: order.fillTxHash,
    tokenSymbol: deliveredToken?.symbol,
    amount: order.amountOut,
    decimals: deliveredToken?.decimals,
  };
}

/** Returns the explorer link of the row's arrival on the target chain, once it has one. */
export function rowTargetUrl(row: BridgeHistoryRow, route: FluentBridgeRoute): string | undefined {
  if (!row.receivedTxHash) return undefined;
  // A deposit lands on Fluent, a withdrawal lands back on L1.
  const chain = row.direction === "l1_to_l2" ? route.destination : route.source;
  const base = chain.blockExplorers?.default.url;
  return base ? `${base}/tx/${row.receivedTxHash}` : undefined;
}

/** Returns the explorer link of the transaction the user signed, on the chain it left from. */
export function rowSentUrl(row: BridgeHistoryRow, route: FluentBridgeRoute): string | undefined {
  const chain = row.direction === "l1_to_l2" ? route.source : route.destination;
  const base = chain.blockExplorers?.default.url;
  return base ? `${base}/tx/${row.sentTxHash}` : undefined;
}

/** Returns what the list calls a transfer: deposits land on Fluent, withdrawals leave it. */
export function rowTitle(row: BridgeHistoryRow): string {
  return row.direction === "l1_to_l2" ? "Bridge deposit" : "Bridge withdrawal";
}

/** Returns the rows newest first, whichever system each came from. */
export function sortRows(rows: BridgeHistoryRow[]): BridgeHistoryRow[] {
  return [...rows].sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime());
}

/**
 * Groups consecutive rows that left on the same local calendar day, in the order given: meant
 * for `sortRows` output, where that puts each day together once. `day` is local midnight, for
 * a heading to format; rows keep their times.
 */
export function groupRowsByDay(
  rows: BridgeHistoryRow[],
): { day: Date; rows: BridgeHistoryRow[] }[] {
  const groups: { day: Date; rows: BridgeHistoryRow[] }[] = [];
  for (const row of rows) {
    const sent = new Date(row.sentAt);
    const day = new Date(sent.getFullYear(), sent.getMonth(), sent.getDate());
    const last = groups[groups.length - 1];
    if (last && last.day.getTime() === day.getTime()) last.rows.push(row);
    else groups.push({ day, rows: [row] });
  }
  return groups;
}
