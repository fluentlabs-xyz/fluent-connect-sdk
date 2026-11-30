import type { BridgeHistoryRow } from "@fluent.xyz/connect/internal/bridge/historyRows";

import { hash } from "../fixtures";

/** Bridge history rows of each status, for the Bridging stories. */
export const ROWS = {
  "Completed deposit": {
    id: "1",
    source: "indexer",
    sentAt: "2026-09-25T11:28:00Z",
    status: "completed",
    direction: "l1_to_l2",
    sentTxHash: hash("d674a1"),
    receivedTxHash: hash("9f3c"),
    tokenSymbol: "ETH",
    amount: 1_000_000_000_000_000n,
    decimals: 18,
  },
  "Pending deposit": {
    id: "2",
    source: "hyperlane",
    sentAt: "2026-09-24T15:02:00Z",
    status: "pending",
    direction: "l1_to_l2",
    sentTxHash: hash("8976c2"),
    tokenSymbol: "USDnr",
    amount: 250_000_000n,
    decimals: 6,
  },
  "Confirming deposit": {
    id: "3",
    source: "widget",
    sentAt: "2026-09-24T14:40:00Z",
    status: "confirming",
    direction: "l1_to_l2",
    sentTxHash: hash("71e0"),
    tokenSymbol: "ETH",
    amount: 50_000_000_000_000_000n,
    decimals: 18,
  },
  "Failed withdrawal": {
    id: "4",
    source: "indexer",
    sentAt: "2026-09-24T09:10:00Z",
    status: "failed",
    direction: "l2_to_l1",
    sentTxHash: hash("4cd0"),
    tokenSymbol: "BLEND",
    amount: 12_500_000_000_000_000_000n,
    decimals: 18,
  },
} satisfies Record<string, BridgeHistoryRow>;

/** What each row's amount was worth, formatted as the list prints it. */
export const ROW_USD: Record<keyof typeof ROWS, string> = {
  "Completed deposit": "$4.18",
  "Pending deposit": "$250.00",
  "Confirming deposit": "$209.01",
  "Failed withdrawal": "$0.90",
};
