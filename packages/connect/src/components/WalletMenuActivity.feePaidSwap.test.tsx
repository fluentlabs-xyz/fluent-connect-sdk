/**
 * @vitest-environment jsdom
 *
 * An Activity row for a swap whose gas was charged in the token it sold: the row prints what
 * came in over one amount paid, the gas included, and names the pair once.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FluentTransactionHistoryEntry,
  FluentTransactionMovementEntry,
} from "../core/transactionHistory";
import { WalletMenuActivityList } from "./WalletMenuActivity";

const ACCOUNT = "0x98A5c47aFCdAF6118BAad0Dd201FEA2c17B99255" as const;
const POOL = "0x09663e0Cf88C786C874fD05D996FB0E5e12e4dAE" as const;
/** Who the ERC-20 paymaster has an account pay its gas to on Fluent mainnet. */
const GAS_FEE_RECIPIENT = "0x766362585c175D0f2983D8D193252E4a05Cd8077" as const;
const TX = "0xa5d047d0c0be38645045af057b5efd2b1653e630228b6360dee93091b74fbf1f" as const;
const AT = Date.UTC(2026, 11, 16, 11, 46, 52);

function movement(
  id: string,
  direction: FluentTransactionMovementEntry["direction"],
  symbol: string,
  amount: string,
  counterparty: `0x${string}`,
): FluentTransactionMovementEntry {
  return {
    kind: "movement",
    id,
    hash: TX,
    direction,
    status: "confirmed",
    tokenIdentity: `fluent:${symbol}`,
    symbol,
    amount,
    counterparty,
    timestamp: AT,
  };
}

// The token transfers of the mainnet transaction `TX`, as FluentScan lists them for `ACCOUNT`.
const SWAP_PAID_FOR_IN_BLEND: FluentTransactionHistoryEntry = {
  kind: "operation",
  id: "operation:0xop",
  hash: "0x439f4bc601d340561eb89900a78468b4b6ef7efd27415659dd90e8c7eeb1f6d5",
  transactionHash: TX,
  status: "confirmed",
  timestamp: AT,
  movements: [
    movement("received", "received", "USDnr", "3.520419", POOL),
    movement("sold", "sent", "BLEND", "100", POOL),
    movement("gas", "sent", "BLEND", "0.012553564544674322", GAS_FEE_RECIPIENT),
  ],
};

afterEach(cleanup);

describe("WalletMenuActivity row of a swap paid for in the token it sold", () => {
  it("prints one amount paid, the gas included", () => {
    render(
      <WalletMenuActivityList
        fluent={{
          address: ACCOUNT,
          entries: [SWAP_PAID_FOR_IN_BLEND],
          busy: false,
          loadingMore: false,
          hasMore: false,
          loadMore: () => {},
          error: null,
        }}
        bridge={null}
        onOpenBridgeRow={() => {}}
        onOpenFluentEntry={() => {}}
      />,
    );

    const row = within(screen.getByRole("button"));
    expect(row.getByText("+3.52 USDnr")).toBeTruthy();
    expect(row.getByText("−100.012554 BLEND")).toBeTruthy();
    expect(row.queryAllByText(/BLEND$/)).toHaveLength(1);
    expect(row.getByText(/BLEND → USDnr/)).toBeTruthy();
  });
});
