/**
 * The Stage 2a panel's actions against the Widget API they call, and what each logs.
 *
 * Fakes: the `widget` of `@fluent.xyz/connect`'s render context, as a plain object whose
 * `requestConsent()` and `createBatchOp().execute()` resolve or reject as each case says, with the
 * `FluentAuthError` shape (`name`, `code`, `message`) the SDK rejects with.
 */
import type { FluentBatchApi } from "@fluent.xyz/connect";
import { describe, expect, it, vi } from "vitest";

import { executeTransfer, grantSessionAccess, type Stage2aEntry } from "./Stage2aPanel";

const SELF = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838" as const;
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E" as const;
const HASH = `0x${"cc".repeat(32)}` as const;

const authError = (code: string, message = "refused") =>
  Object.assign(new Error(message), { name: "FluentAuthError", code });

function widgetWith(answers: { consent?: Promise<void>; execute?: () => Promise<unknown> }) {
  const execute = vi.fn(answers.execute ?? (async () => ({ hash: HASH, userOpHash: HASH })));
  const createBatchOp = vi.fn(() => ({ execute }));
  const requestConsent = vi.fn(() => answers.consent ?? Promise.resolve());
  const widget = { requestConsent, createBatchOp } as unknown as FluentBatchApi;
  return { widget, createBatchOp, execute, requestConsent };
}

/** The last entry each action logged, by its number. */
function log() {
  const entries = new Map<number, Stage2aEntry>();
  return { record: (entry: Stage2aEntry) => entries.set(entry.n, entry), entries };
}

const covered = { to: BLEND, recipient: SELF, amount: 0n };

describe("Grant session access", () => {
  it("asks for consent alone and creates no operation", async () => {
    const { widget, createBatchOp, requestConsent } = widgetWith({});
    const { record, entries } = log();
    await grantSessionAccess(widget, record, 1);
    expect(requestConsent).toHaveBeenCalledOnce();
    expect(createBatchOp).not.toHaveBeenCalled();
    expect(entries.get(1)).toMatchObject({ action: "consent", outcome: "granted" });
  });

  it("logs a refused consent with its code", async () => {
    const { widget } = widgetWith({ consent: Promise.reject(authError("user_rejected")) });
    const { record, entries } = log();
    await grantSessionAccess(widget, record, 1);
    expect(entries.get(1)).toMatchObject({
      action: "consent",
      outcome: "error",
      code: "user_rejected",
    });
  });
});

describe("Execute covered call", () => {
  it("logs the included operation as executed", async () => {
    const { widget, requestConsent } = widgetWith({});
    const { record, entries } = log();
    await executeTransfer(widget, record, 1, "covered", covered);
    expect(requestConsent).not.toHaveBeenCalled();
    expect(entries.get(1)).toMatchObject({
      action: "execute",
      outcome: "executed",
      userOpHash: HASH,
    });
  });

  it("logs an operation the SDK refused as an error with its code", async () => {
    const { widget } = widgetWith({ execute: () => Promise.reject(authError("out_of_policy")) });
    const { record, entries } = log();
    await executeTransfer(widget, record, 1, "refuse-amount", { ...covered, amount: 1n });
    expect(entries.get(1)).toMatchObject({ outcome: "error", code: "out_of_policy" });
  });

  it("logs a sent operation of unknown inclusion apart from an error", async () => {
    const unknown = authError(
      "request_failed",
      `User operation ${HASH} was sent, and whether the chain included it is not known.`,
    );
    const { widget } = widgetWith({ execute: () => Promise.reject(unknown) });
    const { record, entries } = log();
    await executeTransfer(widget, record, 1, "covered", covered);
    expect(entries.get(1)).toMatchObject({ outcome: "unknown_inclusion", code: "request_failed" });
  });

  it("logs an error that is not the SDK's without its message", async () => {
    const { widget } = widgetWith({ execute: () => Promise.reject(new Error("secret detail")) });
    const { record, entries } = log();
    await executeTransfer(widget, record, 1, "covered", covered);
    expect(entries.get(1)).toEqual(
      expect.objectContaining({ outcome: "error", code: "non_fluent_error" }),
    );
    expect(JSON.stringify(entries.get(1))).not.toContain("secret");
  });
});
