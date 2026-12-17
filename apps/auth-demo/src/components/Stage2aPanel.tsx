import { useCallback, useState } from "react";
import type { FluentBatchApi, FluentWidgetRenderContext } from "@fluent.xyz/connect";
import { erc20Abi, type Address } from "viem";

// The Stage 2a testnet procedure panel (FLU-1635); the App mounts it only on a preview build.
const BLEND: Address = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const OTHER: Address = "0x000000000000000000000000000000000000dEaD";

/** One action of the procedure, as the log keeps it. */
export type Stage2aEntry = {
  n: number;
  action: "consent" | "execute";
  label: string;
  startedAt: string;
  endedAt?: string;
  /**
   * `granted`: the session's consent is kept, and nothing was sent. `executed`: the operation was
   * included. `unknown_inclusion`: it was sent, and whether the chain included it is not known.
   * `error`: it ended with the `code` it names, and nothing more is known to be sent.
   */
  outcome: "pending" | "granted" | "executed" | "unknown_inclusion" | "error";
  code?: string;
  userOpHash?: string;
  hash?: string;
  status?: string;
  gasUsed?: string;
  blockNumber?: string;
};

declare global {
  interface Window {
    __stage2a?: Stage2aEntry[];
  }
}

type Record = (entry: Stage2aEntry) => void;

const now = () => new Date().toISOString();

/** How a failed action is logged: only the error's code is kept, since a message may repeat request details. */
export function failureOf(error: unknown): Pick<Stage2aEntry, "outcome" | "code"> {
  const { name, code, message } = (error ?? {}) as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (name !== "FluentAuthError" || typeof code !== "string") {
    return { outcome: "error", code: "non_fluent_error" };
  }
  // The SDK's own wording for an operation it sent whose inclusion it could not learn.
  if (code === "request_failed" && typeof message === "string" && /not known/.test(message)) {
    return { outcome: "unknown_inclusion", code };
  }
  return { outcome: "error", code };
}

/** Asks for the session's consent alone: no operation is created or sent. */
export async function grantSessionAccess(widget: FluentBatchApi, record: Record, n: number) {
  const entry: Stage2aEntry = {
    n,
    action: "consent",
    label: "grant",
    startedAt: now(),
    outcome: "pending",
  };
  record(entry);
  try {
    await widget.requestConsent();
    record({ ...entry, endedAt: now(), outcome: "granted" });
  } catch (error) {
    record({ ...entry, endedAt: now(), ...failureOf(error) });
  }
}

/** Executes one BLEND transfer, asking for consent in the same click when no grant is kept. */
export async function executeTransfer(
  widget: FluentBatchApi,
  record: Record,
  n: number,
  label: string,
  call: { to: Address; recipient: Address; amount: bigint },
) {
  const entry: Stage2aEntry = { n, action: "execute", label, startedAt: now(), outcome: "pending" };
  record(entry);
  try {
    const result = await widget
      .createBatchOp({
        id: `stage2a-${n}`,
        calls: [
          { to: call.to, abi: erc20Abi, method: "transfer", args: [call.recipient, call.amount] },
        ],
      })
      .execute();
    record({
      ...entry,
      endedAt: now(),
      outcome: "executed",
      userOpHash: result.userOpHash,
      hash: result.hash,
      status: result.receipt?.status,
      gasUsed: result.receipt?.gasUsed.toString(),
      blockNumber: result.receipt?.blockNumber.toString(),
    });
  } catch (error) {
    record({ ...entry, endedAt: now(), ...failureOf(error) });
  }
}

/** Consent and the covered call as separate actions, two calls at once and the refused changes. */
export function Stage2aPanel({ ctx }: { ctx: FluentWidgetRenderContext }) {
  const { widget } = ctx;
  const [entries, setEntries] = useState<Stage2aEntry[]>([]);

  const record = useCallback((entry: Stage2aEntry) => {
    window.__stage2a ??= [];
    const log = window.__stage2a;
    const i = log.findIndex((e) => e.n === entry.n);
    if (i < 0) log.push(entry);
    else log[i] = entry;
    setEntries([...log]);
  }, []);
  const next = () => (window.__stage2a?.length ?? 0) + 1;
  // Each action starts inside its click, before any await: the consent window needs the click.
  const transfer = (label: string, to: Address, recipient: Address, amount: bigint) =>
    executeTransfer(widget, record, next(), label, { to, recipient, amount });

  const self = widget.account.address as Address | undefined;
  const disabled = !self;

  return (
    <section className="panel">
      <h2>Stage 2a procedure</h2>
      <p className="muted">Covered call: BLEND transfer(account, 0) on chain 20994.</p>
      <div className="actions">
        <button
          type="button"
          disabled={disabled}
          onClick={() => grantSessionAccess(widget, record, next())}
        >
          Grant session access
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => self && transfer("covered", BLEND, self, 0n)}
        >
          Execute covered call
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            self &&
            Promise.all([
              transfer("concurrent-a", BLEND, self, 0n),
              transfer("concurrent-b", BLEND, self, 0n),
            ])
          }
        >
          Two covered calls at once
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => self && transfer("refuse-recipient", BLEND, OTHER, 0n)}
        >
          Changed recipient
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => self && transfer("refuse-amount", BLEND, self, 1n)}
        >
          Changed amount
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => self && transfer("refuse-target", OTHER, self, 0n)}
        >
          Changed target
        </button>
      </div>
      <pre data-testid="stage2a-log">{JSON.stringify(entries, null, 2)}</pre>
    </section>
  );
}
