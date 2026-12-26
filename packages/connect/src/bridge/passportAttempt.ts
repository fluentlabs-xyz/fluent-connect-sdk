import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { keccak256, stringToHex } from "viem";
import { z } from "zod";

import {
  readStoredValue,
  removeStoredValue,
  resolveLocalStorage,
  writeStoredValue,
} from "../core/browserStorage";
import { atomic, hash } from "./passportExecution";
import { passportRequest, RequoteRequired, type Session } from "./passportSubsidy";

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
  return (
    value === "delivered" ||
    value === "expired" ||
    value === "failed" ||
    value === "review_required"
  );
}

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  window.addEventListener("passport-withdrawal", update);
  return () => {
    window.removeEventListener("storage", update);
    window.removeEventListener("passport-withdrawal", update);
  };
}

function read(key: string) {
  return readStoredValue(resolveLocalStorage(), key);
}

function save(key: string, attempt?: Attempt) {
  const storage = resolveLocalStorage();
  const written = attempt
    ? writeStoredValue(
        storage,
        key,
        JSON.stringify({ ...attempt, amount: attempt.amount.toString() }),
      )
    : removeStoredValue(storage, key);
  window.dispatchEvent(new Event("passport-withdrawal"));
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

// A late poll can race the submit response. Once an outcome needs review, even a later
// "delivered" for this operation must not erase the discrepancy.
function reconcile(key: string, response: unknown) {
  const attempt = parse(read(key));
  const parsed = result.safeParse(response);
  if (!attempt || terminal(attempt.status) || !parsed.success) return;
  const next = parsed.data;
  if (next.operation_id !== attempt.operation_id) return;
  const mismatch =
    (next.user_op_hash !== null && next.user_op_hash.toLowerCase() !== attempt.user_op_hash) ||
    (next.actual_output_atomic !== null && next.actual_output_atomic !== attempt.amount);
  const missingEvidence =
    (next.status === "source_confirmed" || next.status === "delivered") &&
    (!next.tx_hash ||
      !next.message_hash ||
      !next.user_op_hash ||
      next.actual_output_atomic === null);
  save(key, { ...attempt, status: mismatch || missingEvidence ? "review_required" : next.status });
}

export function usePassportAttempt(session: Session | undefined, sender: string | undefined) {
  const submitting = useRef<string>();
  const api = session?.api;
  const getToken = session?.getAuthToken;
  const key =
    session && sender
      ? "fluent.passport.withdrawal." +
        keccak256(stringToHex(JSON.stringify([api, session.subject, 20994, sender.toLowerCase()])))
      : undefined;
  const raw = useSyncExternalStore(
    subscribe,
    () => (key ? read(key) : null),
    () => null,
  );
  const attempt = useMemo(() => parse(raw), [raw]);
  useEffect(() => {
    if (!api || !getToken || !key || !attempt || terminal(attempt.status)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (submitting.current === attempt.operation_id) {
        timer = setTimeout(poll, 5000);
        return;
      }
      try {
        const token = await getToken();
        if (!active) return;
        const response = await passportRequest(
          api,
          token,
          `execution/status/${attempt.operation_id}`,
        );
        if (active) reconcile(key, response);
      } catch {
        // A timeout cannot rule out inclusion. Only status is safe to retry.
      }
      if (active) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, api, getToken, attempt]);

  return {
    attempt,
    pending: () => !!key && !!read(key),
    reset: () => {
      if (
        key &&
        attempt &&
        terminal(attempt.status) &&
        attempt.status !== "review_required" &&
        read(key) === raw
      )
        save(key);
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
          status: "pending",
        })
      )
        throw new Error("Cannot track withdrawal");
      submitting.current = body.operation_id;
      try {
        const response = await passportRequest(api, token, "execution/submit", body, 202);
        reconcile(key, response);
      } catch (error) {
        const stored = parse(read(key));
        if (
          error instanceof RequoteRequired &&
          stored?.operation_id === body.operation_id &&
          stored.status === "pending"
        ) {
          save(key, { ...stored, status: "expired" });
        }
        // Every other failure leaves the attempt pending for the status read.
      } finally {
        submitting.current = undefined;
      }
    },
  };
}
