import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatEther, zeroAddress, type Address } from "viem";

import { Button } from "../components/ui/button";
import { usePassportAttempt } from "./passportAttempt";
import {
  executionBody,
  InsufficientBalance,
  readExecutionQuote,
  type ExecutionQuote,
} from "./passportExecution";
import {
  CapabilityMissing,
  passportRequest,
  PassportSession,
  RequoteRequired,
  type ConfirmSubsidy,
} from "./passportSubsidy";

type Input = {
  native: boolean;
  sender?: Address;
  recipient?: Address;
  amount?: bigint;
  fee?: bigint;
  refreshFee: () => Promise<unknown>;
};

export function usePassportExecution({
  native,
  sender,
  recipient,
  amount,
  fee,
  refreshFee,
}: Input) {
  const session = useContext(PassportSession);
  const {
    attempt,
    balanceChangeId,
    canLock,
    checking,
    checkStatus,
    localBusy,
    exclusive,
    pending,
    reset,
    submit,
  } = usePassportAttempt(session, native ? sender : undefined);
  const api = session?.api;
  const signer = native ? session?.signer : undefined;
  const subject = session?.subject;
  const funded = session?.funded;
  // Keep the accepted Withdrawal on execution pricing across fee changes and failed requotes.
  const draft = useMemo(
    () => (funded && native && !attempt ? { api, subject, sender, recipient, amount } : undefined),
    [funded, native, attempt, api, subject, sender, recipient, amount],
  );
  const [accepted, setAccepted] = useState<typeof draft>();
  const requiresCoverage = !!draft && draft === accepted;
  const getToken = session?.getAuthToken;
  const enabled = !!(
    api &&
    subject &&
    getToken &&
    signer &&
    sender &&
    recipient &&
    recipient !== zeroAddress &&
    fee &&
    canLock &&
    !attempt
  );
  const operation = useMemo(() => {
    if (!enabled || !amount || !globalThis.crypto?.randomUUID) return;
    const intent = { sender, recipient, fee, amount };
    return {
      api,
      funded,
      subject,
      getToken,
      signer,
      intent,
      body: executionBody(intent),
    };
  }, [enabled, signer, api, funded, subject, getToken, sender, recipient, fee, amount]);

  type Operation = NonNullable<typeof operation>;
  type Preview = { operation: Operation } & (
    | { mode: "execution"; quote: ExecutionQuote; id: string }
    | { mode: "legacy" | "standard"; fundingUnavailable?: boolean }
  );
  const [preview, setPreview] = useState<Preview>();
  const [retry, setRetry] = useState<{ operation: Operation; message: string }>();
  const [phase, setPhase] = useState<"idle" | "preparing" | "cancelling">("idle");
  const [notice, setNotice] = useState<string>();
  const active = useRef<Operation>();
  const previous = useRef<Operation>();
  const accepting = useRef<{ cancelled: boolean }>();
  const shown = preview?.operation === operation ? preview : undefined;
  const quote = shown?.mode === "execution" ? shown.quote : undefined;
  const unavailable = requiresCoverage && (!operation || shown?.mode === "standard");
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = operation;
    active.current = operation;
    setPhase("idle");
    setPreview(undefined);
    setRetry(undefined);
    setNotice(
      last &&
        operation &&
        last.subject === operation.subject &&
        last.intent.recipient === operation.intent.recipient &&
        last.intent.amount === operation.intent.amount &&
        last.intent.fee !== operation.intent.fee
        ? "Terms changed. Review the fee again."
        : undefined,
    );
    return () => {
      active.current = undefined;
      accepting.current = undefined;
    };
  }, [operation]);
  useEffect(() => {
    if (!operation) return;
    let cancelled = false;
    const load = async (): Promise<Preview> => {
      try {
        const token = await operation.getToken();
        if (!cancelled) {
          const value = await passportRequest(
            operation.api,
            token,
            "execution/quote",
            operation.body,
          );
          if (
            value &&
            typeof value === "object" &&
            "eligible" in value &&
            value.eligible === false &&
            "reason" in value &&
            value.reason === "funding_unavailable"
          )
            return { operation, mode: "standard", fundingUnavailable: true };
          return {
            operation,
            mode: "execution",
            id: crypto.randomUUID(),
            quote: readExecutionQuote(value, operation.intent),
          };
        }
      } catch (error) {
        // Services without the execution endpoints may still offer reimbursement.
        if (
          !operation.funded &&
          error instanceof CapabilityMissing &&
          retry?.operation !== operation
        )
          return { operation, mode: "legacy" };
      }
      return { operation, mode: "standard" };
    };
    void load().then((next) => {
      if (!cancelled) setPreview(next);
    });
    return () => {
      cancelled = true;
    };
  }, [operation, retry]);

  const reviewAgain = async (target: Operation, message: string) => {
    if (active.current !== target) return;
    setPreview(undefined);
    await refreshFee();
    if (active.current === target) setRetry({ operation: target, message });
  };

  const accept = async () => {
    if (
      !operation ||
      !quote ||
      shown?.mode !== "execution" ||
      localBusy ||
      accepting.current ||
      active.current !== operation ||
      pending()
    )
      return;
    const press = { cancelled: false };
    accepting.current = press;
    setAccepted(draft);
    setPhase("preparing");
    setNotice(undefined);
    const { api, getToken, body, intent, signer } = operation;
    const { id } = shown;
    const current = () =>
      !press.cancelled && active.current === operation && accepting.current === press && !pending();
    try {
      const started = await exclusive(async () => {
        if (!current()) return;
        const token = await getToken();
        if (!current()) return;
        if (Date.parse(quote.expires_at) <= Date.now() || (await signer.readFee()) !== intent.fee)
          throw new RequoteRequired();
        if (!current()) return;
        const response = await passportRequest(api, token, "execution/confirm", {
          ...body,
          quote_id: quote.quote_id,
          operation_id: id,
        });
        if (!current()) return;
        const signed = await signer.sign(intent, quote, id, response, current);
        if (!current()) return;
        if ((await signer.readFee()) !== intent.fee || Date.parse(quote.expires_at) <= Date.now())
          throw new RequoteRequired();
        if (current()) await submit(token, intent.amount, signed);
      });
      if (started === false && current())
        setNotice("A Passport withdrawal is open in another window.");
    } catch (error) {
      if (!current()) return;
      if (error instanceof RequoteRequired || Date.parse(quote.expires_at) <= Date.now()) {
        await reviewAgain(operation, "Terms changed. Review the fee again.");
      } else {
        // A lost confirmation can already have reserved a use. A retry of that quote keeps its ID.
        setNotice(
          error instanceof InsufficientBalance
            ? "Insufficient balance for this withdrawal."
            : "Withdrawal not submitted. Review the terms before trying again.",
        );
      }
    } finally {
      if (accepting.current === press) {
        accepting.current = undefined;
        setPhase("idle");
        if (press.cancelled) setNotice("Withdrawal cancelled.");
      }
    }
  };

  const confirmStandard: ConfirmSubsidy = async (finalFee) => {
    if (requiresCoverage || !operation || active.current !== operation || pending()) return;
    if (finalFee !== operation.intent.fee) {
      await reviewAgain(operation, "Terms changed. Review the fee again.");
      return;
    }
    return () => {};
  };

  const status = attempt?.status;
  const waiting = phase === "idle" && localBusy;
  return {
    enabled,
    awaitingRoute: canLock && !!signer && !!sender && (!recipient || fee === undefined),
    quote,
    fundingUnavailable: shown?.mode === "standard" && shown.fundingUnavailable,
    balanceChangeId,
    phase: waiting ? "waiting" : phase,
    loading: !!operation && !shown,
    unavailable,
    handles: !!operation && shown?.mode !== "legacy",
    confirmStandard: !requiresCoverage && shown?.mode === "standard" ? confirmStandard : undefined,
    accept,
    status: attempt && (
      <div role="status" className="flex flex-col gap-3 text-sm">
        <strong>Passport withdrawal</strong>
        {!canLock ? (
          <span>Checking this operation requires Web Locks in this browser.</span>
        ) : status === "review_required" ? (
          <span>
            Review required (review_required). Check the operation with support before trying again.
          </span>
        ) : status === "failed" || status === "expired" ? (
          <span>Withdrawal {status}. Review new terms before trying again.</span>
        ) : (
          <>
            <span>
              {status === "source_confirmed" || status === "delivered"
                ? "Source confirmed"
                : "Source pending"}
            </span>
            <span>
              {status === "delivered" ? "Delivered on Sepolia" : "Sepolia delivery pending"}
            </span>
          </>
        )}
        <span className="break-all">Operation ID {attempt.operation_id}</span>
        {checkStatus && (
          <Button onClick={checkStatus} disabled={checking}>
            {checking ? "Checking status…" : "Check status"}
          </Button>
        )}
        {canLock && (status === "delivered" || status === "failed" || status === "expired") && (
          <Button onClick={reset}>
            {status === "delivered" ? "Make another withdrawal" : "Review new terms"}
          </Button>
        )}
      </div>
    ),
    details: operation && shown?.mode !== "legacy" && (
      <div role="status" className="flex flex-col gap-1 rounded-xl bg-foreground/5 p-3 text-xs">
        {notice ? (
          <span>{notice}</span>
        ) : (
          retry?.operation === operation && <span>{retry.message}</span>
        )}
        {!shown ? (
          "Checking Passport coverage…"
        ) : quote ? (
          <>
            <strong>Passport subsidy at execution</strong>
            <span>Original fee {formatEther(quote.fee_atomic)} ETH</span>
            <span>Fluent contribution {formatEther(quote.covered_atomic)} ETH</span>
            <strong>Your fee {formatEther(quote.user_fee_atomic)} ETH</strong>
            <span>Your gas {formatEther(quote.user_gas_atomic)} ETH</span>
            <span>Estimated receipt {formatEther(quote.expected_output_atomic)} ETH</span>
            <span>The amount received can change with the bridge fee at execution.</span>
            <span className="break-all">Sepolia recipient {recipient}</span>
            <span>Quote expires {new Date(quote.expires_at).toLocaleString()}</span>
            <span>
              {quote.remaining} monthly {quote.remaining === 1 ? "use" : "uses"} left · Resets{" "}
              {new Date(quote.resets_at).toLocaleString()}
            </span>
          </>
        ) : unavailable ? (
          <span>Passport coverage unavailable. Check again before signing.</span>
        ) : (
          <span>Standard fee {formatEther(operation.intent.fee)} ETH · Gas separate</span>
        )}
      </div>
    ),
    actions:
      waiting || phase === "cancelling" ? null : phase === "preparing" ? (
        <Button
          variant="ghost"
          onClick={() => {
            // The local Web Lock is held until the outstanding request settles.
            if (!accepting.current) return;
            accepting.current.cancelled = true;
            setPhase("cancelling");
          }}
        >
          Cancel withdrawal
        </Button>
      ) : unavailable && operation ? (
        <Button variant="ghost" onClick={() => reviewAgain(operation, "Review the fee again.")}>
          Check coverage again
        </Button>
      ) : (
        quote &&
        !requiresCoverage && (
          <Button
            variant="ghost"
            onClick={() => operation && setPreview({ operation, mode: "standard" })}
          >
            Review full fee
          </Button>
        )
      ),
  };
}
