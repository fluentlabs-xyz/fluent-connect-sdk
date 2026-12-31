import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { keccak256, stringToHex } from "viem";
import { z } from "zod";

import {
  readStoredValue,
  removeStoredValue,
  resolveLocalStorage,
  writeStoredValue,
} from "../core/browserStorage";
import { atomic, hash } from "./passportExecution";
import { passportRequest, type Session } from "./passportSubsidy";

const status = z.enum([
  "reserved",
  "pending",
  "source_confirmed",
  "delivered",
  "failed",
  "expired",
  "review_required",
]);
const marker = z.object({
  operation_id: z.string().uuid(),
  user_op_hash: hash,
  amount: atomic,
  status,
  hasSourceTransaction: z.boolean().optional(),
});
type Attempt = z.infer<typeof marker>;

const result = z.object({
  operation_id: z.string(),
  status,
  user_op_hash: hash.nullable(),
  tx_hash: hash.nullable(),
  message_hash: hash.nullable(),
  actual_output_atomic: atomic.nullable(),
  reason: z.string().nullable(),
});

function terminal(value: Attempt["status"]) {
  return value === "delivered" || value === "expired" || value === "failed";
}

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener("passport-withdrawal", update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener("passport-withdrawal", update);
  };
}

function notify() {
  window.dispatchEvent(new Event("passport-withdrawal"));
}

// A new preview or a remounted form can outlive the press that requested the Web Lock.
// Track this page's requests until the browser has actually released each lock.
const localRequests = new Set<string>();

// A larger status record may exceed quota after the reservation was saved. Keep the
// observed result in this page only for as long as that exact stored marker survives.
const unsaved = new Map<string, { stored: string; updated: string }>();

function read(key: string) {
  const stored = readStoredValue(resolveLocalStorage(), key);
  const update = unsaved.get(key);
  return update && update.stored === stored ? update.updated : stored;
}

function save(key: string, attempt?: Attempt) {
  const storage = resolveLocalStorage();
  let written: boolean;
  if (attempt) {
    const updated = JSON.stringify({ ...attempt, amount: attempt.amount.toString() });
    writeStoredValue(storage, key, updated);
    const stored = readStoredValue(storage, key);
    written = stored === updated;
    if (!written && stored && parse(stored)?.operation_id === attempt.operation_id)
      unsaved.set(key, { stored, updated });
  } else {
    written = removeStoredValue(storage, key);
  }
  if (written) unsaved.delete(key);
  notify();
  return written;
}

function parse(raw: string | null) {
  if (!raw) return;
  try {
    return marker.parse(JSON.parse(raw));
  } catch {
    return;
  }
}

// The service can expire only an unclaimed reservation. Neither a quote deadline nor
// a submit conflict revokes a Kernel signature that has already left the browser.
function reconcile(key: string, response: unknown, source: "submit" | "status", funded: boolean) {
  const attempt = parse(read(key));
  const parsed = result.safeParse(response);
  if (!attempt || terminal(attempt.status) || !parsed.success) return;
  const next = parsed.data;
  if (next.operation_id !== attempt.operation_id) return;
  const invalidated = next.reason === "authorization_invalidated";
  // The Kernel can spend ETH even if the gateway pays a different amount on Sepolia.
  if (next.tx_hash) attempt.hasSourceTransaction = true;
  const hasMessage = next.message_hash !== null || next.actual_output_atomic !== null;
  // The service can prove a Safe cancellation after initially requesting review. A
  // missing transaction alone cannot release a signature or undo a known source spend.
  if (invalidated || attempt.status === "review_required") {
    const cancelled =
      funded &&
      next.status === "failed" &&
      invalidated &&
      next.user_op_hash?.toLowerCase() === attempt.user_op_hash &&
      attempt.status !== "source_confirmed" &&
      !attempt.hasSourceTransaction &&
      !hasMessage;
    save(key, { ...attempt, status: cancelled ? "failed" : "review_required" });
    return;
  }
  const invalidReservation = next.status === "reserved" && (next.tx_hash !== null || hasMessage);
  const invalidExpiry =
    next.status === "expired" &&
    (attempt.status !== "reserved" || !next.user_op_hash || next.tx_hash !== null || hasMessage);
  const invalidFailure =
    next.status === "failed" &&
    (attempt.status === "source_confirmed" || !next.user_op_hash || !next.tx_hash || hasMessage);
  const mismatch =
    (next.user_op_hash !== null && next.user_op_hash.toLowerCase() !== attempt.user_op_hash) ||
    (next.actual_output_atomic !== null && next.actual_output_atomic !== attempt.amount);
  const missingEvidence =
    (next.status === "source_confirmed" || next.status === "delivered") &&
    (!next.tx_hash ||
      !next.message_hash ||
      !next.user_op_hash ||
      next.actual_output_atomic === null);
  if (mismatch || missingEvidence || invalidReservation || invalidExpiry || invalidFailure) {
    save(key, { ...attempt, status: "review_required" });
    return;
  }
  // A stale read must never move a claimed operation back to an expirable reservation.
  if (
    (next.status === "expired" && source === "submit") ||
    next.status === "reserved" ||
    (next.status === "pending" && attempt.status === "source_confirmed")
  )
    return;
  save(key, { ...attempt, status: next.status });
}

const inactive = () => () => {};

export function usePassportAttemptSnapshot(
  session: Pick<Session, "api" | "subject" | "funded"> | undefined,
  sender: string | undefined,
) {
  // Keep the simulation key stable. A funded operation survives rotation of its Safe.
  const key =
    session && sender
      ? (session.funded ? "fluent.passport.withdrawal.funded." : "fluent.passport.withdrawal.") +
        keccak256(
          stringToHex(JSON.stringify([session.api, session.subject, 20994, sender.toLowerCase()])),
        )
      : undefined;
  const raw = useSyncExternalStore(
    key ? subscribe : inactive,
    () => (key ? read(key) : null),
    () => null,
  );
  const attempt = useMemo(() => parse(raw), [raw]);
  const balanceChangeId =
    attempt?.hasSourceTransaction ||
    attempt?.status === "source_confirmed" ||
    attempt?.status === "delivered"
      ? attempt.operation_id
      : undefined;
  return { key, raw, attempt, balanceChangeId };
}

export function usePassportAttempt(session: Session | undefined, sender: string | undefined) {
  const api = session?.api;
  const getToken = session?.getAuthToken;
  const funded = session?.funded === true;
  const { key, raw, attempt, balanceChangeId } = usePassportAttemptSnapshot(session, sender);
  const locks = key ? globalThis.navigator?.locks : undefined;
  const [requested, setRequested] = useState<Attempt>();
  const checking = !!attempt && requested === attempt;
  const localBusy = useSyncExternalStore(
    key ? subscribe : inactive,
    () => !!key && localRequests.has(key),
    () => false,
  );
  useEffect(() => {
    if (!api || !getToken || !key || !locks || !attempt || terminal(attempt.status)) return;
    if (attempt.status === "review_required" && !checking) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        await locks.request(key, async () => {
          if (!active || read(key) !== raw) return;
          const token = await getToken();
          if (!active || read(key) !== raw) return;
          const response = await passportRequest(
            api,
            token,
            `execution/status/${attempt.operation_id}`,
          );
          // Closing Withdraw stops future polls. An outstanding receipt still belongs
          // to the original account's operation if its marker is unchanged.
          if (read(key) === raw) reconcile(key, response, "status", funded);
        });
      } catch {
        // A timeout cannot rule out inclusion. Only status is safe to retry.
      }
      if (!active) return;
      if (checking) setRequested(undefined);
      else timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, api, getToken, attempt, locks, raw, checking, funded]);

  return {
    attempt,
    balanceChangeId,
    checking,
    checkStatus:
      funded && locks && attempt?.status === "review_required"
        ? () => setRequested(attempt)
        : undefined,
    canLock: !!locks,
    localBusy,
    pending: () => !!key && !!read(key),
    // Take the lock before confirmation, while two tabs can still have the same empty
    // storage snapshot. A competing click must not queue a second signature request.
    exclusive: async (start: () => Promise<void>) => {
      if (!key || !locks || localRequests.has(key)) return;
      localRequests.add(key);
      try {
        notify();
        return await locks.request(key, { ifAvailable: true }, async (lock) => {
          if (!lock || read(key)) return false;
          await start();
          return true;
        });
      } finally {
        localRequests.delete(key);
        notify();
      }
    },
    reset: async () => {
      if (!key || !locks || !attempt || !terminal(attempt.status)) return;
      try {
        await locks.request(key, () => {
          if (read(key) === raw) save(key);
        });
      } catch {
        // Keep the outcome visible if the browser refuses exclusive access.
      }
    },
    submit: async (
      token: string,
      amount: bigint,
      body: {
        operation_id: string;
        user_op_hash: `0x${string}`;
        authorization_id: string;
        signature: string;
      },
    ) => {
      // Persist before handing over a signature. A reload can now recover even if POST never answers.
      if (
        !key ||
        !api ||
        read(key) ||
        !save(key, {
          operation_id: body.operation_id,
          user_op_hash: body.user_op_hash,
          amount,
          status: "reserved",
        })
      )
        throw new Error("Cannot track withdrawal");
      try {
        const response = await passportRequest(api, token, "execution/submit", body, 202);
        reconcile(key, response, "submit", funded);
      } catch {
        // Even a 409 needs an authenticated status read for this operation before retry.
      }
    },
  };
}
