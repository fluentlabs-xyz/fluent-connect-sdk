/**
 * The USD line under a bridge row in Activity: a row is priced by its symbol, so a row whose
 * symbol is a stranger contract's own claim is given no price.
 *
 * Fakes: the price lookup, a function answering one dollar for USDnr.
 */
import { describe, expect, it } from "vitest";

import type { BridgeHistoryRow } from "../bridge/historyRows";
import { formatBridgeRowUsd } from "./WalletMenuActivity";

const row: BridgeHistoryRow = {
  id: "widget:0xaaaa",
  source: "widget",
  sentAt: "2026-09-10T10:00:00Z",
  status: "pending",
  direction: "l1_to_l2",
  sentTxHash: "0xaaaa",
  tokenSymbol: "USDnr",
  amount: 25_000_000n,
  decimals: 6,
};

const priceOf = ({ symbol }: { symbol?: string }) => (symbol === "USDnr" ? 1 : undefined);

describe("formatBridgeRowUsd", () => {
  it("prices a row of a listed token by its symbol", () => {
    expect(formatBridgeRowUsd(row, priceOf)).toContain("25");
  });

  it("gives no price to an unverified row that calls itself USDnr", () => {
    expect(formatBridgeRowUsd({ ...row, unverified: true }, priceOf)).toBeUndefined();
  });
});
