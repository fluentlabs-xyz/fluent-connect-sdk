import { formatUnits } from "viem";

import { Spinner } from "../components/ui/spinner";
import { fluentAmountFractionDigits, formatAddress } from "../utils";
import { ActivityTokenTile } from "./ActivityTokenTile";
import {
  rowInFlight,
  rowTitle,
  type BridgeHistoryRow,
  type BridgeHistoryStatus,
} from "./historyRows";

export const STATUS_LABELS: Record<BridgeHistoryStatus, { label: string; className: string }> = {
  completed: { label: "Completed", className: "text-green-400" },
  pending: { label: "Pending", className: "text-foreground/70" },
  confirming: { label: "Confirming", className: "text-foreground/70" },
  failed: { label: "Failed", className: "text-destructive" },
};

// Rows sit under a heading per day, so the row itself shows only the time.
export const activityTimeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

/**
 * Formats a row's amount with up to four fraction digits, or cents for a dollar-pegged token,
 * cut rather than rounded.
 */
export function formatRowAmount(row: BridgeHistoryRow): string | undefined {
  if (row.amount === undefined || row.decimals === undefined || !row.tokenSymbol) return undefined;
  const digits = Math.min(4, fluentAmountFractionDigits(row.tokenSymbol));
  const [whole = "0", fraction = ""] = formatUnits(row.amount, row.decimals).split(".");
  const trimmed = fraction.slice(0, digits).replace(/0+$/, "");
  return `${trimmed ? `${whole}.${trimmed}` : whole} ${row.tokenSymbol}`;
}

/** Returns the full amount `formatRowAmount` may cut short, for the row's hover. */
export function formatRowExactAmount(row: BridgeHistoryRow): string | undefined {
  if (row.amount === undefined || row.decimals === undefined || !row.tokenSymbol) return undefined;
  return `${formatUnits(row.amount, row.decimals)} ${row.tokenSymbol}`;
}

/**
 * One transfer as a button that opens its details, where its explorer links are: a row says
 * only what, when, how much and how it ended. A row that has not ended spins and names its
 * status, a failed one names its status, and a completed one says nothing more.
 */
export function HistoryRow({
  row,
  usd,
  onOpen,
}: {
  row: BridgeHistoryRow;
  /** What the amount was worth, already formatted; printed under it. */
  usd?: string;
  onOpen: () => void;
}) {
  const status = STATUS_LABELS[row.status];
  const amount = formatRowAmount(row);
  const inFlight = rowInFlight(row);

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center gap-3 p-2.5 rounded-xl text-left hover:bg-white/10"
      >
        <ActivityTokenTile
          tokenSymbol={row.tokenSymbol}
          unverified={row.unverified}
          badge={row.direction}
          surface="row"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-sm font-medium leading-4">
            {rowTitle(row)}
            {inFlight ? <Spinner className="size-3 text-muted-foreground" /> : null}
          </span>
          <span className="truncate text-muted-foreground leading-4">
            {row.status !== "completed" ? (
              <>
                <span className={status.className}>{status.label}</span> ·{" "}
              </>
            ) : null}
            {activityTimeFormat.format(new Date(row.sentAt))} ·{" "}
            <span className="leading-4">{formatAddress(row.sentTxHash)}</span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {amount ? (
            <span
              className={`text-sm font-medium leading-4 ${inFlight ? "opacity-70" : ""}`}
              title={formatRowExactAmount(row)}
            >
              {amount}
            </span>
          ) : null}
          {amount && usd ? (
            <span
              className={`text-sm leading-4 tabular-nums text-muted-foreground ${
                row.status === "failed" ? "line-through opacity-50" : ""
              }`}
            >
              {usd}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}
