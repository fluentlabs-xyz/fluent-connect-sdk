import { useCallback, useState } from "react";
import { FluentAuthError, type FluentWidgetRenderContext } from "@fluent.xyz/connect";
import { erc20Abi, type Address } from "viem";

// Test-only: the Stage 2a testnet procedure panel (FLU-1635), on the sk-walk preview branch.
const BLEND: Address = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const OTHER: Address = "0x000000000000000000000000000000000000dEaD";

type Attempt = {
  n: number;
  label: string;
  startedAt: string;
  endedAt?: string;
  outcome: "pending" | "ok" | "refused";
  code?: string;
  userOpHash?: string;
  hash?: string;
  status?: string;
  gasUsed?: string;
  blockNumber?: string;
};

declare global {
  interface Window {
    __stage2a?: Attempt[];
  }
}

/** Buttons for the covered call, two calls at once and the refused changes of step 6. */
export function Stage2aPanel({ ctx }: { ctx: FluentWidgetRenderContext }) {
  const { widget } = ctx;
  const [attempts, setAttempts] = useState<Attempt[]>([]);

  const record = useCallback((attempt: Attempt) => {
    const log = (window.__stage2a ??= []);
    const i = log.findIndex((a) => a.n === attempt.n);
    if (i < 0) log.push(attempt);
    else log[i] = attempt;
    setAttempts([...log]);
  }, []);

  const run = useCallback(
    async (label: string, to: Address, recipient: Address, amount: bigint) => {
      const n = (window.__stage2a?.length ?? 0) + 1;
      const attempt: Attempt = { n, label, startedAt: new Date().toISOString(), outcome: "pending" };
      record(attempt);
      try {
        const result = await widget
          .createBatchOp({
            id: `stage2a-${n}`,
            calls: [{ to, abi: erc20Abi, method: "transfer", args: [recipient, amount] }],
          })
          .execute();
        record({
          ...attempt,
          endedAt: new Date().toISOString(),
          outcome: "ok",
          userOpHash: result.userOpHash,
          hash: result.hash,
          status: result.receipt?.status,
          gasUsed: result.receipt?.gasUsed.toString(),
          blockNumber: result.receipt?.blockNumber.toString(),
        });
      } catch (err) {
        // Only the error code is kept: messages may repeat request details.
        const code = err instanceof FluentAuthError ? err.code : "non_fluent_error";
        record({ ...attempt, endedAt: new Date().toISOString(), outcome: "refused", code });
      }
    },
    [record, widget],
  );

  const self = widget.account.address as Address | undefined;
  const disabled = !self;

  return (
    <section className="panel">
      <h2>Stage 2a procedure</h2>
      <p className="muted">Covered call: BLEND transfer(account, 0) on chain 20994.</p>
      <div className="actions">
        <button disabled={disabled} onClick={() => self && run("covered", BLEND, self, 0n)}>
          Covered call
        </button>
        <button
          disabled={disabled}
          onClick={() =>
            self && Promise.all([run("concurrent-a", BLEND, self, 0n), run("concurrent-b", BLEND, self, 0n)])
          }
        >
          Two covered calls at once
        </button>
        <button disabled={disabled} onClick={() => self && run("refuse-recipient", BLEND, OTHER, 0n)}>
          Changed recipient
        </button>
        <button disabled={disabled} onClick={() => self && run("refuse-amount", BLEND, self, 1n)}>
          Changed amount
        </button>
        <button disabled={disabled} onClick={() => self && run("refuse-target", OTHER, self, 0n)}>
          Changed target
        </button>
      </div>
      <pre data-testid="stage2a-log">{JSON.stringify(attempts, null, 2)}</pre>
    </section>
  );
}
