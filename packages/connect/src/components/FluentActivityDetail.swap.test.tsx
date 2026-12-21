/**
 * @vitest-environment jsdom
 *
 * The Transfer page of a swap: what the account paid and what it received. Gas charged in the
 * token the swap sold is part of the Paid row and has no row of its own; every other outgoing
 * movement keeps its own row and amount.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type {
  FluentTransactionMovementEntry,
  FluentTransactionOperationEntry,
} from "../core/transactionHistory";
import { FluentActivityDetail } from "./FluentActivityDetail";
import type { ActivityPriceLookup } from "./WalletMenuActivity";

const ACCOUNT = "0x98A5c47aFCdAF6118BAad0Dd201FEA2c17B99255" as const;
const POOL = "0x09663e0Cf88C786C874fD05D996FB0E5e12e4dAE" as const;
const OTHER_POOL = "0x61ffc3DaF0534ad6e06411478C880e5249e0cA06" as const;
/** Who the ERC-20 paymaster has an account pay its gas to on Fluent mainnet. */
const GAS_FEE_RECIPIENT = "0x766362585c175D0f2983D8D193252E4a05Cd8077" as const;
const OP_HASH = "0x439f4bc601d340561eb89900a78468b4b6ef7efd27415659dd90e8c7eeb1f6d5" as const;
const TX = "0xa5d047d0c0be38645045af057b5efd2b1653e630228b6360dee93091b74fbf1f" as const;
const AT = Date.UTC(2026, 11, 16, 11, 46, 52);

function movement(
  id: string,
  direction: FluentTransactionMovementEntry["direction"],
  symbol: string,
  amount: string,
  counterparty: `0x${string}` = POOL,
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

function operation(movements: FluentTransactionMovementEntry[]): FluentTransactionOperationEntry {
  return {
    kind: "operation",
    id: `operation:${OP_HASH}`,
    hash: OP_HASH,
    transactionHash: TX,
    status: "confirmed",
    timestamp: AT,
    movements,
  };
}

// The token transfers of the mainnet transaction `TX`, as FluentScan lists them for `ACCOUNT`:
// 100 BLEND to the pool, the paymaster's charge in BLEND, and the USDnr the pool paid.
const SWAP_PAID_FOR_IN_BLEND = operation([
  movement("received", "received", "USDnr", "3.520419"),
  movement("sold", "sent", "BLEND", "100"),
  movement("gas", "sent", "BLEND", "0.012553564544674322", GAS_FEE_RECIPIENT),
]);

const SWAP_WITHOUT_A_FEE = operation([
  movement("received", "received", "USDnr", "3.520419"),
  movement("sold", "sent", "BLEND", "100"),
]);

// Gas charged in the token the swap bought: a different asset from the one it sold.
const SWAP_PAID_FOR_IN_USDNR = operation([
  movement("received", "received", "USDnr", "3.520419"),
  movement("sold", "sent", "BLEND", "100"),
  movement("gas", "sent", "USDnr", "0.000527", GAS_FEE_RECIPIENT),
]);

// Two amounts of BLEND sold to two pools: both are the swap's own.
const SWAP_OF_TWO_LEGS = operation([
  movement("received", "received", "USDnr", "5.25"),
  movement("first", "sent", "BLEND", "100"),
  movement("second", "sent", "BLEND", "50", OTHER_POOL),
]);

const priceOf: ActivityPriceLookup = ({ symbol }) =>
  symbol === "USDnr" ? 1 : symbol === "BLEND" ? 0.035 : undefined;

function renderDetail(entry: FluentTransactionOperationEntry) {
  render(
    <FluentActivityDetail
      selection={{ entry, account: ACCOUNT }}
      network="mainnet"
      priceOf={priceOf}
      track={() => {}}
    />,
  );
}

/** The values beside every row labelled `label`, as a person reads them. */
function rows(label: string) {
  return screen
    .queryAllByText(label)
    .map((term) => within(term.parentElement!).getByTitle(/ /).textContent);
}

afterEach(cleanup);

describe("FluentActivityDetail of a swap", () => {
  it("adds gas charged in the token it sold to the one Paid row", () => {
    renderDetail(SWAP_PAID_FOR_IN_BLEND);

    // The heading and the Received row both carry the exact amount; the heading comes first.
    expect(screen.getAllByTitle("3.520419 USDnr")[0]?.textContent).toBe("+3.52 USDnr");
    expect(rows("Paid")).toEqual(["100.012554 BLEND · $3.5"]);
    expect(screen.getByTitle("100.012553564544674322 BLEND")).toBeTruthy();
    expect(rows("Received")).toEqual(["3.52 USDnr · $3.52"]);
    expect(rows("Fee")).toEqual([]);
    // The rate is the pool's: 3.520419 USDnr for the 100 BLEND it took.
    expect(screen.getByText("1 BLEND = 0.035204 USDnr")).toBeTruthy();
    expect(screen.getByText(/Swapped BLEND → USDnr/)).toBeTruthy();
  });

  it("shows what was sold and bought when no gas was charged in a token", () => {
    renderDetail(SWAP_WITHOUT_A_FEE);

    expect(rows("Paid")).toEqual(["100 BLEND · $3.5"]);
    expect(rows("Received")).toEqual(["3.52 USDnr · $3.52"]);
    expect(rows("Fee")).toEqual([]);
    expect(screen.getByText("1 BLEND = 0.035204 USDnr")).toBeTruthy();
  });

  it("keeps gas charged in another token on its own row, out of the pair", () => {
    renderDetail(SWAP_PAID_FOR_IN_USDNR);

    expect(rows("Paid")).toEqual(["100 BLEND · $3.5"]);
    expect(rows("Fee")).toEqual(["<0.01 USDnr · $0.0005"]);
    expect(rows("Received")).toEqual(["3.52 USDnr · $3.52"]);
    expect(screen.getByText(/Swapped BLEND → USDnr/)).toBeTruthy();
  });

  it("lists each leg of a swap that sold twice, neither one as a fee", () => {
    renderDetail(SWAP_OF_TWO_LEGS);

    expect(rows("Paid")).toEqual(["100 BLEND · $3.5", "50 BLEND · $1.75"]);
    expect(rows("Received")).toEqual(["5.25 USDnr · $5.25"]);
    expect(rows("Fee")).toEqual([]);
    expect(screen.queryByText("Rate")).toBeNull();
  });
});
