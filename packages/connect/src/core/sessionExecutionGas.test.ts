/** The gas limits of a session key operation: how an answer is read, and the ceiling of their sum. */
import { numberToHex } from "viem";
import { describe, expect, it } from "vitest";

import {
  exceedsSessionGasCeiling,
  readSessionGasLimits,
  SESSION_GAS_FIELDS,
  type SessionGasLimits,
} from "./sessionExecutionGas";

const ANSWER = {
  callGasLimit: "0x1",
  verificationGasLimit: "0x2",
  preVerificationGas: "0x3",
  paymasterVerificationGasLimit: "0x4",
  paymasterPostOpGasLimit: "0x0",
};

describe("readSessionGasLimits", () => {
  const read = (answer: unknown) => readSessionGasLimits(answer, SESSION_GAS_FIELDS);

  it("reads the five limits, zero and leading zeros included", () => {
    expect(read({ ...ANSWER, callGasLimit: `0x${"0".repeat(60)}ff` })).toEqual({
      callGasLimit: 255n,
      verificationGasLimit: 2n,
      preVerificationGas: 3n,
      paymasterVerificationGasLimit: 4n,
      paymasterPostOpGasLimit: 0n,
    });
  });

  it("takes each limit up to the width of its field and no further", () => {
    for (const field of Object.keys(ANSWER)) {
      const width = field === "preVerificationGas" ? 256n : 128n;
      const stating = (value: bigint) => read({ ...ANSWER, [field]: numberToHex(value) });
      expect(stating(2n ** width - 1n), field).not.toBeNull();
      expect(stating(2n ** width), field).toBeNull();
    }
  });

  it.each([undefined, null, 1, "1", "0x", "0xzz", "-0x1", ["0x1"]])(
    "refuses an answer with the limit %j",
    (value) => {
      expect(read({ ...ANSWER, verificationGasLimit: value })).toBeNull();
    },
  );

  it("reads only the limits asked for", () => {
    const { callGasLimit } = ANSWER;
    expect(readSessionGasLimits({ callGasLimit }, ["callGasLimit"])).toEqual({ callGasLimit: 1n });
    expect(read({ callGasLimit })).toBeNull();
  });

  it.each([undefined, null, "0x1", []])("refuses the answer %j", (answer) => {
    expect(read(answer)).toBeNull();
  });
});

describe("exceedsSessionGasCeiling", () => {
  it.each([
    [{ deploys: true, enables: true }, 1_500_000n],
    [{ deploys: false, enables: true }, 1_200_000n],
    [{ deploys: false, enables: false }, 600_000n],
  ])("lets an operation that %j reach its ceiling and not pass it", (operation, ceiling) => {
    const limits: SessionGasLimits = {
      callGasLimit: ceiling - 4n,
      verificationGasLimit: 1n,
      preVerificationGas: 1n,
      paymasterVerificationGasLimit: 1n,
      paymasterPostOpGasLimit: 1n,
    };
    expect(exceedsSessionGasCeiling(limits, operation)).toBe(false);
    expect(exceedsSessionGasCeiling({ ...limits, callGasLimit: ceiling - 3n }, operation)).toBe(
      true,
    );
  });
});
