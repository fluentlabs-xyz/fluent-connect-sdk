import { describe, expect, it } from "vitest";

import { formatDollars, totalCents } from "./total";

describe("totalCents", () => {
  it("sums each line's price times its quantity", () => {
    expect(
      totalCents([
        { name: "Tea", cents: 350, quantity: 2 },
        { name: "Cake", cents: 525, quantity: 1 },
      ]),
    ).toBe(1225);
  });

  it("is zero for an empty cart", () => {
    expect(totalCents([])).toBe(0);
  });
});

describe("formatDollars", () => {
  it("writes two decimals", () => {
    expect(formatDollars(1250)).toBe("$12.50");
  });
});
