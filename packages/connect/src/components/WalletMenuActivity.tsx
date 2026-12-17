import type { FluentDisplayToken } from "@fluent.xyz/connect-sdk";
import { Layers } from "lucide-react";
import { Fragment, useContext, useEffect, useMemo, type ReactNode } from "react";
import { formatUnits } from "viem";
import { WagmiContext } from "wagmi";

import { ActivityTokenTile } from "../bridge/ActivityTokenTile";
import { activityTimeFormat, HistoryRow } from "../bridge/BridgeHistory";
import type {
  BridgeActivitySelection,
  BridgeHistoryRow,
  SentBridgeDeposit,
} from "../bridge/historyRows";
import { getFluentBridgeRoute } from "../bridge/route";
import { useBridgeHistoryRows, type BridgeHistoryState } from "../bridge/useBridgeHistoryRows";
import type { FluentWidgetNetwork } from "../core/network";
import {
  describeFluentTransaction,
  FLUENT_TRANSACTION_STATUS_LABELS,
  formatFluentTransactionAmount,
  summarizeFluentSwap,
  type FluentTransactionHistoryEntry,
  type FluentTransactionMovementEntry,
} from "../core/transactionHistory";
import { cn } from "../lib/utils";
import { formatAddress } from "../utils";
import type { FluentDepositSwapState } from "../widget/hooks/useFluentDepositSwap";
import { attachFluentPendingTransfers, type FluentPendingTransfer } from "../widget/tokenTransfer";
import { formatUsd } from "./AmountForm";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

/** The account's on-chain transactions, as `useFluentTransactionHistory` hands them over. */
export type FluentActivityState = {
  /** The account the entries belong to; unset before one resolves. */
  address?: `0x${string}`;
  entries: readonly FluentTransactionHistoryEntry[];
  /**
   * Transfers the widget has sent and is still waiting on. Listed above the
   * mined rows and replaced by the real one once the history catches up.
   */
  pending?: readonly FluentPendingTransfer[];
  busy: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  error: string | null;
};

const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/**
 * USD per token for the rows. Looked up by identity where a row carries one
 * — a Fluent movement does — and by symbol for the rows that know only
 * that: a transfer still in flight, and a bridge deposit, whose token is the
 * same asset under the same name on either chain.
 */
export type ActivityPriceLookup = (token: {
  identity?: string;
  symbol?: string;
}) => number | undefined;

export function useActivityPrices(
  usdPrices: Readonly<Record<string, number>> | undefined,
  tokens: readonly FluentDisplayToken[] | undefined,
): ActivityPriceLookup {
  return useMemo(() => {
    const bySymbol = new Map<string, number>();
    for (const token of tokens ?? []) {
      const price = usdPrices?.[token.identity];
      if (price !== undefined && !bySymbol.has(token.symbol)) bySymbol.set(token.symbol, price);
    }
    return ({ identity, symbol }) => {
      const byIdentity = identity ? usdPrices?.[identity] : undefined;
      if (byIdentity !== undefined) return byIdentity;
      return symbol ? bySymbol.get(symbol) : undefined;
    };
  }, [usdPrices, tokens]);
}

/** Formats an amount in USD, or returns `undefined`: an unpriced token gets no line, not "$0". */
export function formatActivityUsd(
  amount: string | number,
  usdPrice: number | undefined,
): string | undefined {
  if (usdPrice === undefined) return undefined;
  const usd = Number(amount) * usdPrice;
  return Number.isFinite(usd) && usd > 0 ? formatUsd(usd) : undefined;
}

/**
 * Formats what a bridge row's amount was worth, for the line under it; `undefined` without an
 * amount or a price, and for an unverified row.
 */
export function formatBridgeRowUsd(
  row: BridgeHistoryRow,
  priceOf: ActivityPriceLookup,
): string | undefined {
  if (row.amount === undefined || row.decimals === undefined) return undefined;
  // The price is looked up by symbol, and an unverified row's symbol names no Default token.
  if (row.unverified) return undefined;
  return formatActivityUsd(
    formatUnits(row.amount, row.decimals),
    priceOf({ symbol: row.tokenSymbol }),
  );
}

/** Formats what some movements were worth, one figure each; `undefined` where none has a price. */
export function formatFluentMovementsUsd(
  movements: readonly Pick<FluentTransactionMovementEntry, "amount" | "symbol">[],
  priceOf: ActivityPriceLookup,
): string | undefined {
  const figures = movements.map((movement) =>
    formatActivityUsd(movement.amount, priceOf(movement)),
  );
  if (figures.every((figure) => figure === undefined)) return undefined;
  return figures.map((figure) => figure ?? "—").join(", ");
}

/**
 * Returns the one movement a row prints: the one worth the most, so a send that also paid its
 * fee in tokens shows what was sent rather than the fee beside it. Unpriced movements count as
 * nothing, and with no price at all the first listed stands.
 */
export function pickFluentHeadlineMovement<
  T extends Pick<FluentTransactionMovementEntry, "amount" | "symbol">,
>(movements: readonly T[], priceOf: ActivityPriceLookup): T | undefined {
  let headline: T | undefined;
  let headlineUsd = -1;
  for (const movement of movements) {
    const price = priceOf(movement);
    const usd = price === undefined ? 0 : Number(movement.amount) * price;
    const worth = Number.isFinite(usd) ? usd : 0;
    if (worth > headlineUsd) {
      headline = movement;
      headlineUsd = worth;
    }
  }
  return headline;
}

/** The line under an amount: what it was worth, muted, struck through with a failed amount. */
function ActivityUsd({ usd, failed }: { usd: string | undefined; failed?: boolean }) {
  if (!usd) return null;
  return (
    <span
      className={cn(
        "text-sm leading-4 tabular-nums text-muted-foreground",
        failed && "line-through opacity-50",
      )}
    >
      {usd}
    </span>
  );
}

type Item = { id: string; at: number; node: ReactNode };

/** Returns the local calendar day `at` falls on, at midnight. */
function dayOf(at: number): Date {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Splits a sorted list into runs of consecutive items on the same local calendar day. */
function groupByDay(items: Item[]): { day: Date; items: Item[] }[] {
  const groups: { day: Date; items: Item[] }[] = [];
  for (const item of items) {
    const day = dayOf(item.at);
    const last = groups[groups.length - 1];
    if (last && last.day.getTime() === day.getTime()) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

/**
 * The ids of the items the widget holds itself: a send, a Deposit or a Two-step deposit in
 * flight.
 */
const LIVE_ITEM = /^(pending:|bridge:widget:|deposit-swap$)/;

/** A sorted list's items under one heading per local day. */
function DayGroups({ items }: { items: Item[] }) {
  return (
    <>
      {groupByDay(items).map((group) => (
        <div key={group.day.getTime()} className="flex flex-col gap-2.5">
          <span className="text-sm text-muted-foreground">{dayFormat.format(group.day)}</span>
          <ul className="flex flex-col gap-1 bg-white/5 rounded-2xl p-1">
            {group.items.map((item) => (
              <Fragment key={item.id}>{item.node}</Fragment>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

/** The ghost's shape before any list has been drawn: one day of this many rows. */
const GHOST_ROWS = 4;

/** What a loaded list looked like: rows per day heading, and whether Load more followed. */
type ListShape = { groups: number[]; hasMore: boolean };

/**
 * The last loaded list's shape per account, which the next load's ghost is drawn in. Kept
 * outside the component: a Review takes the drawer's page and unmounts this list, and the reload
 * that follows the transaction is the one that most needs the shape.
 */
const lastShapes = new Map<string, ListShape>();

/** One Activity row's ghost, sized as a row is: a 40px tile and two 16px lines a side. */
function GhostRow() {
  return (
    <div className="flex w-full items-center gap-3 p-2.5">
      <span className="size-10 shrink-0 animate-pulse rounded-full bg-foreground/10" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="h-4 w-20 animate-pulse rounded-md bg-foreground/10" />
        <span className="h-4 w-32 animate-pulse rounded-md bg-foreground/[0.06]" />
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <span className="h-4 w-16 animate-pulse rounded-md bg-foreground/10" />
        <span className="h-4 w-10 animate-pulse rounded-md bg-foreground/[0.06]" />
      </span>
    </div>
  );
}

/**
 * The list while its sources load, drawn in the shape of the last list it showed — the same
 * day headings, rows and Load more, each the height of the real one — so a reload swaps
 * ghosts for rows in place rather than resizing the page. The widget's own rows in flight
 * (`live`) take the first day's first places, where the loaded list puts them too.
 */
function ActivityGhost({ shape, live }: { shape: ListShape | null; live: Item[] }) {
  const groups = shape?.groups.length ? shape.groups : [GHOST_ROWS];
  const firstLiveDay = live[0] ? dayOf(live[0].at) : undefined;
  return (
    <>
      {groups.map((count, index) => {
        const liveHere = index === 0 ? live : [];
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: a ghost day group is a row count with no identity, drawn in the last list's order
            key={index}
            className="flex flex-col gap-2.5"
            role="status"
            aria-label={index === 0 ? "Loading activity" : undefined}
          >
            {index === 0 && firstLiveDay ? (
              <span className="text-sm text-muted-foreground">
                {dayFormat.format(firstLiveDay)}
              </span>
            ) : (
              // The heading's own line height (`text-sm` is 20px), with the bar inside it.
              <span className="flex h-5 items-center">
                <span className="h-3.5 w-20 animate-pulse rounded-md bg-foreground/10" />
              </span>
            )}
            <ul className="flex flex-col gap-1 bg-white/5 rounded-2xl p-1">
              {liveHere.map((item) => (
                <Fragment key={item.id}>{item.node}</Fragment>
              ))}
              {Array.from({ length: Math.max(count - liveHere.length, 0) }, (_, row) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: ghost rows are identical placeholders that never reorder
                <li key={row} aria-hidden>
                  <GhostRow />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {shape?.hasMore ? (
        <span aria-hidden className="h-10 w-full animate-pulse rounded-xl bg-foreground/[0.06]" />
      ) : null}
    </>
  );
}

function Notice({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-xl bg-foreground/5 px-4 py-8 text-center">
      <span className="text-sm font-medium">{title}</span>
      <span className="text-xs opacity-50">{description}</span>
    </div>
  );
}

/**
 * A transfer still in flight. Not a button: there is nothing to open yet, and
 * no hash to open it with — the explorer has never heard of this transfer.
 */
function PendingActivityRow({ transfer, usd }: { transfer: FluentPendingTransfer; usd?: string }) {
  return (
    <li>
      <div className="flex w-full items-center gap-3 rounded-xl p-2.5 text-left">
        <ActivityTokenTile tokenSymbol={transfer.symbol} badge="l2_to_l1" surface="row" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-sm font-medium leading-4">
            Sending
            <Spinner className="size-3 text-muted-foreground" />
          </span>
          <span className="truncate leading-4 text-muted-foreground">
            To {formatAddress(transfer.to)}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span
            className="text-sm font-medium leading-4 tabular-nums opacity-70"
            title={`${transfer.amount} ${transfer.symbol}`}
          >
            {formatFluentTransactionAmount({ ...transfer, direction: "sent" })}
          </span>
          <ActivityUsd usd={usd} />
        </span>
      </div>
    </li>
  );
}

type DepositSwapInFlight = Exclude<FluentDepositSwapState, { phase: "idle" }>;

/** What a Two-step deposit's row is called at each step, and whether it is still running. */
function depositSwapRowTitle(state: DepositSwapInFlight): { title: string; busy: boolean } {
  switch (state.phase) {
    case "bridging":
      return { title: "Depositing", busy: true };
    case "bridge_failed":
      return { title: "Deposit failed", busy: false };
    case "ready":
      return state.leg.from.amount === 0n
        ? { title: "Deposited", busy: false }
        : { title: "Swapping", busy: true };
    case "swapping":
      return { title: "Swapping", busy: true };
    case "settled":
      return { title: "Swapped", busy: false };
    case "declined":
      return { title: "Swap waiting", busy: false };
    case "error":
      return { title: "Swap failed", busy: false };
    case "unconfirmed":
      return { title: "Swap not confirmed", busy: false };
  }
}

/**
 * A Two-step deposit the history does not list yet, from its signature until its swap is
 * indexed. Opens the deposit's Transfer page, which follows both legs.
 */
function DepositSwapActivityRow({
  state,
  priceOf,
  onOpen,
}: {
  state: DepositSwapInFlight;
  priceOf: ActivityPriceLookup;
  onOpen: () => void;
}) {
  const leg = "leg" in state ? state.leg : undefined;
  const deposit = "deposit" in state ? state.deposit : undefined;
  // Every phase past `idle` carries the swap leg or, before it, the deposit.
  const { from, to } = "leg" in state ? state.leg : state.deposit;
  const startedAt = deposit?.startedAt ?? leg?.deposit?.startedAt;
  const { title, busy } = depositSwapRowTitle(state);
  const failed = state.phase === "bridge_failed" || state.phase === "error";
  const status = failed ? "failed" : "confirmed";
  // What it is expected to receive once the swap is priced; before that, what it put in.
  const received =
    leg?.to.amount === undefined ? undefined : formatUnits(leg.to.amount, leg.to.decimals);
  const paid = formatUnits(
    "leg" in state ? state.leg.from.amount : state.deposit.expected,
    from.decimals,
  );
  const usd = received
    ? formatActivityUsd(received, priceOf({ symbol: to.symbol }))
    : formatActivityUsd(paid, priceOf({ symbol: from.symbol }));

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center gap-3 p-2.5 rounded-xl text-left hover:bg-white/10"
      >
        <ActivityTokenTile tokenSymbol={to.symbol} badge="l2_to_l1" surface="row" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-sm font-medium leading-4">
            {title}
            {busy ? <Spinner className="size-3 text-muted-foreground" /> : null}
          </span>
          <span className="truncate text-muted-foreground leading-4">
            {startedAt ? `${activityTimeFormat.format(new Date(startedAt))} · ` : null}
            {from.symbol} → {to.symbol}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {received ? (
            <ActivityAmount
              movement={{ amount: received, direction: "received", symbol: to.symbol }}
              status={status}
            />
          ) : (
            <ActivityAmount
              movement={{ amount: paid, direction: "sent", symbol: from.symbol }}
              status={status}
              secondary
            />
          )}
          <ActivityUsd usd={usd && received ? `≈ ${usd}` : usd} failed={failed} />
        </span>
      </button>
    </li>
  );
}

/**
 * `−40 USDnr` in the row's amount column: struck through once failed, green when it came in,
 * muted when `secondary` — a swap's paid side, which sits under what it bought.
 */
function ActivityAmount({
  movement,
  status,
  secondary,
}: {
  movement: Pick<FluentTransactionMovementEntry, "amount" | "direction" | "symbol">;
  status: FluentTransactionHistoryEntry["status"];
  secondary?: boolean;
}) {
  return (
    <span
      title={`${movement.amount} ${movement.symbol}`}
      className={cn(
        "text-sm leading-4 tabular-nums",
        !secondary && "font-medium",
        status === "failed"
          ? "opacity-50 line-through"
          : secondary
            ? "text-muted-foreground"
            : movement.direction === "received"
              ? "text-green-400"
              : undefined,
      )}
    >
      {formatFluentTransactionAmount(movement)}
    </span>
  );
}

/**
 * One of the account's Fluent transactions, laid out like a bridge transfer: token tile badged
 * with the chain, what happened, when and with whom, and the amounts. An operation reads as what
 * it did: a send is "Sent" to its recipient with the amount on the right. One that moved nothing
 * names itself instead.
 *
 * A swap reads as its pair: the tile shows what it received, the detail line `ETH → BLEND`, and
 * the amount column what came in over what was paid for it, gas charged in the token it sold
 * included (`summarizeFluentSwap`); its USD lines are left to the detail screen. Any other row prints one amount and its USD, the movement worth the most (so a send
 * whose gas was paid in a Gas token shows what was sent); the detail screen lists the rest.
 */
function FluentActivityRow({
  entry,
  priceOf,
  onOpen,
}: {
  entry: FluentTransactionHistoryEntry;
  priceOf: ActivityPriceLookup;
  onOpen: () => void;
}) {
  const movements = entry.kind === "movement" ? [entry] : entry.movements;
  const summary = describeFluentTransaction(entry);
  const swap = summarizeFluentSwap(movements);
  const movement = swap ? swap.received[0] : pickFluentHeadlineMovement(movements, priceOf);
  const statusLabel = FLUENT_TRANSACTION_STATUS_LABELS[entry.status];
  const detail = swap
    ? formatFluentSwapPair(swap)
    : summary.counterparty
      ? `${summary.direction === "sent" ? "To" : "From"} ${formatAddress(summary.counterparty)}`
      : `Op ${formatAddress(entry.hash)}`;

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center gap-3 p-2.5 rounded-xl text-left hover:bg-white/10"
      >
        {movement ? (
          // `l2_to_l1` is the Fluent badge: this row lives on Fluent.
          <ActivityTokenTile tokenSymbol={movement.symbol} badge="l2_to_l1" surface="row" />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground/10">
            <Layers className="size-4" />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-sm font-medium leading-4">
            {summary.title}
            {statusLabel ? (
              <span className="rounded-md bg-destructive/20 px-1.5 leading-[18px] text-[10px] font-normal text-destructive -my-px">
                {statusLabel}
              </span>
            ) : null}
          </span>
          <span className="truncate text-muted-foreground leading-4">
            {activityTimeFormat.format(new Date(entry.timestamp))} · {detail}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {swap ? (
            [...swap.received, ...swap.paid, ...swap.fees].map((item) => (
              <ActivityAmount
                key={item.id}
                movement={item}
                status={entry.status}
                secondary={item.direction === "sent"}
              />
            ))
          ) : movement ? (
            <>
              <ActivityAmount movement={movement} status={entry.status} />
              <ActivityUsd
                usd={formatActivityUsd(movement.amount, priceOf(movement))}
                failed={entry.status === "failed"}
              />
            </>
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** `ETH` or `ETH + USDC`: each token once, in the order the movements name them. */
function symbols(movements: readonly { symbol: string }[]): string {
  return [...new Set(movements.map((item) => item.symbol))].join(" + ");
}

/** Formats a swap as `ETH → BLEND`: what it paid, then what it received. */
export function formatFluentSwapPair(swap: {
  received: readonly { symbol: string }[];
  paid: readonly { symbol: string }[];
}): string {
  return `${symbols(swap.paid)} → ${symbols(swap.received)}`;
}

export type WalletMenuActivityProps = {
  fluent: FluentActivityState;
  /** The External wallet, when the card knows one even before wagmi reports it. */
  externalWalletAddress?: string;
  /** USD per token, keyed by identity, for the line under each amount. */
  usdPrices?: Readonly<Record<string, number>>;
  /** The Display tokens the prices are for, so a row that knows only a symbol finds its price. */
  tokens?: readonly FluentDisplayToken[];
  /**
   * The Two-step deposit in flight, listed as one row until the history lists its swap. Its
   * bridge leg's own row is left out meanwhile, so the deposit is not listed twice.
   */
  depositSwap?: FluentDepositSwapState;
  /** Opens the Two-step deposit's Transfer page. */
  onOpenDepositSwap?: () => void;
  /** Deposits signed on the Bridge page, listed as pending until the indexer lists them. */
  sentDeposits?: readonly SentBridgeDeposit[];
  onOpenBridgeRow: (selection: BridgeActivitySelection) => void;
  onOpenFluentEntry: (entry: FluentTransactionHistoryEntry) => void;
};

/**
 * The list itself, given both sources. Exported for the preview harness, which
 * fabricates rows rather than reaching an indexer; the widget renders it
 * through `WalletMenuActivity`, which reads the bridge rows for real.
 */
export function WalletMenuActivityList({
  fluent,
  bridge,
  externalWalletAddress,
  usdPrices,
  tokens,
  depositSwap,
  onOpenDepositSwap,
  onOpenBridgeRow,
  onOpenFluentEntry,
}: WalletMenuActivityProps & { bridge: BridgeHistoryState | null }) {
  const walletAddress = bridge?.address ?? externalWalletAddress;
  const priceOf = useActivityPrices(usdPrices, tokens);

  // Every hash the history already accounts for, so a settled transfer's
  // stand-in disappears exactly as its real row arrives — not before, which
  // would drop it off the list for as long as the indexer lags the receipt.
  const listedHashes = useMemo(() => {
    const hashes = new Set<string>();
    for (const entry of fluent.entries) {
      hashes.add(entry.hash.toLowerCase());
      if (entry.kind === "operation") hashes.add(entry.transactionHash.toLowerCase());
    }
    return hashes;
  }, [fluent.entries]);

  // A send the history lists as a bare operation — before the transfer it
  // carried is indexed — is filled in from the widget's own record of it.
  const entries = useMemo(
    () => attachFluentPendingTransfers(fluent.entries, fluent.pending ?? []),
    [fluent.entries, fluent.pending],
  );

  const items = useMemo(() => {
    const list: Item[] = (fluent.pending ?? [])
      .filter(
        (transfer) =>
          !transfer.expired && (!transfer.hash || !listedHashes.has(transfer.hash.toLowerCase())),
      )
      .map((transfer) => ({
        id: `pending:${transfer.id}`,
        at: transfer.startedAt,
        node: (
          <PendingActivityRow
            key={transfer.id}
            transfer={transfer}
            usd={formatActivityUsd(transfer.amount, priceOf(transfer))}
          />
        ),
      }));
    list.push(
      ...entries.map((entry) => ({
        id: `fluent:${entry.id}`,
        at: entry.timestamp,
        node: (
          <FluentActivityRow
            entry={entry}
            priceOf={priceOf}
            onOpen={() => onOpenFluentEntry(entry)}
          />
        ),
      })),
    );
    // Listed until the history lists the swap it ended in: a settled one goes once its
    // hash is there, and any other stays, since it is still the person's to look at.
    const swapInFlight =
      depositSwap &&
      depositSwap.phase !== "idle" &&
      !(depositSwap.phase === "settled" && listedHashes.has(depositSwap.hash.toLowerCase()))
        ? depositSwap
        : undefined;
    const swapDeposit = swapInFlight
      ? "deposit" in swapInFlight
        ? swapInFlight.deposit
        : swapInFlight.leg.deposit
      : undefined;
    if (swapInFlight) {
      list.push({
        id: "deposit-swap",
        // Without its start, it is listed as the newest: it is in flight now.
        at: swapDeposit?.startedAt ?? Date.now(),
        node: (
          <DepositSwapActivityRow
            state={swapInFlight}
            priceOf={priceOf}
            onOpen={() => onOpenDepositSwap?.()}
          />
        ),
      });
    }
    const account = bridge?.address;
    if (account) {
      for (const row of bridge.rows) {
        if (swapDeposit && row.sentTxHash.toLowerCase() === swapDeposit.sentHash.toLowerCase()) {
          continue;
        }
        list.push({
          id: `bridge:${row.id}`,
          at: new Date(row.sentAt).getTime(),
          node: (
            <HistoryRow
              row={row}
              usd={formatBridgeRowUsd(row, priceOf)}
              onOpen={() => onOpenBridgeRow({ row, account })}
            />
          ),
        });
      }
    }
    return list.sort((a, b) => b.at - a.at);
  }, [
    bridge?.address,
    bridge?.rows,
    depositSwap,
    entries,
    fluent.pending,
    listedHashes,
    onOpenBridgeRow,
    onOpenDepositSwap,
    onOpenFluentEntry,
    priceOf,
  ]);

  const loading = fluent.busy || Boolean(bridge?.pending);
  const hasMore = fluent.hasMore || Boolean(bridge?.hasNextPage);
  const shapeKey = (fluent.address ?? walletAddress)?.toLowerCase();
  useEffect(() => {
    if (!shapeKey || loading || items.length === 0) return;
    lastShapes.set(shapeKey, {
      groups: groupByDay(items).map((group) => group.items.length),
      hasMore,
    });
  }, [hasMore, items, loading, shapeKey]);

  if (!fluent.address && !walletAddress) {
    return <Notice title="Not connected" description="Connect an account to see its activity." />;
  }

  // Every source's first page is awaited, on a reload too, or rows would shuffle in as the
  // slower source lands; ghost rows hold the place. What the widget has in flight stays above
  // them: it is what the person just did, and no source is needed to show it.
  if (loading) {
    return (
      <div className="flex w-full flex-1 flex-col gap-4" aria-busy="true">
        <ActivityGhost
          shape={(shapeKey && lastShapes.get(shapeKey)) || null}
          live={items.filter((item) => LIVE_ITEM.test(item.id))}
        />
      </div>
    );
  }

  const errors = [
    fluent.error,
    bridge?.error ? `Bridge transfers could not be loaded: ${bridge.error}` : null,
    bridge?.hyperlaneError ? "Fast-path transfers could not be loaded right now." : null,
  ].filter((message): message is string => Boolean(message));
  const loadingMore = fluent.loadingMore || Boolean(bridge?.isFetchingNextPage);

  return (
    <div className="flex w-full flex-1 flex-col gap-4">
      {items.length === 0 ? (
        errors.length > 0 ? (
          <Notice title="Could not load activity" description={errors.join(" ")} />
        ) : (
          <Notice
            title="No activity yet"
            description="Transfers, operations and bridge deposits will show up here."
          />
        )
      ) : (
        <DayGroups items={items} />
      )}
      {items.length > 0 && errors.length > 0 ? (
        <p className="text-center text-xs text-destructive" role="status">
          {errors.join(" ")}
        </p>
      ) : null}
      {hasMore ? (
        <Button
          variant="secondary"
          className="w-full"
          disabled={loadingMore}
          onClick={() => {
            if (fluent.hasMore) fluent.loadMore();
            if (bridge?.hasNextPage) bridge.fetchNextPage();
          }}
        >
          {loadingMore ? (
            <>
              <Spinner className="size-4" />
              Loading…
            </>
          ) : (
            "Load more"
          )}
        </Button>
      ) : null}
    </div>
  );
}

function ActivityWithBridge({
  route,
  network,
  ...props
}: WalletMenuActivityProps & {
  route: NonNullable<ReturnType<typeof getFluentBridgeRoute>>;
  network: FluentWidgetNetwork;
}) {
  const bridge = useBridgeHistoryRows({ route, network, sent: props.sentDeposits });
  return <WalletMenuActivityList {...props} bridge={bridge} />;
}

/**
 * The wallet menu's Activity panel: one list, newest first, of everything the person's accounts
 * did: the account's Fluent transactions from FluentScan and the External wallet's bridge
 * transfers.
 *
 * The bridge rows read that wallet through wagmi, so they only join the list
 * where wagmi exists. `ReownProvider` renders its children bare without a
 * Reown project id, and the preview harnesses mount the card on its own;
 * neither should crash the panel, they just lose the bridge rows.
 */
export function WalletMenuActivity({
  network,
  orderDepositUrl,
  ...props
}: WalletMenuActivityProps & {
  network: FluentWidgetNetwork;
  /** The widget's resolved `orderDepositUrl`; the network default without it. */
  orderDepositUrl?: string;
}) {
  const route = useMemo(
    () => getFluentBridgeRoute(network, orderDepositUrl),
    [network, orderDepositUrl],
  );
  const hasWagmi = useContext(WagmiContext) !== undefined;
  if (route && hasWagmi) return <ActivityWithBridge route={route} network={network} {...props} />;
  return <WalletMenuActivityList {...props} bridge={null} />;
}
