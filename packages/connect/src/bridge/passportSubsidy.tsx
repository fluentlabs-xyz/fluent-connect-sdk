import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Hash } from "viem";
import type { PassportWithdrawalSigner } from "./passportExecution";
import type { OrderDepositQuote } from "./orderDepositApi";
import { getOrderSolverFee } from "./orderDeposit";

export type Session = {
  signer?: PassportWithdrawalSigner;
  subject: string;
  api: string;
  getAuthToken: () => Promise<string>;
};
export const PassportSession = createContext<Session | undefined>(undefined);

type Terms = { remaining: number; resets_at: string } & (
  | { eligible: false; reason: string }
  | {
      eligible: true;
      quote_id: string;
      expires_at: string;
      original_fee_usd_cents: number;
      covered_usd_cents: number;
      user_fee_usd_cents: number;
    }
);
type Report = (hash: Hash) => void;
export type ConfirmSubsidy = (fee: bigint) => Promise<Report | undefined>;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function current(value: unknown): value is string {
  return typeof value === "string" && Date.parse(value) > Date.now();
}
function valid(value: unknown): value is Terms {
  if (!record(value) || !count(value.remaining) || !current(value.resets_at)) return false;
  if (value.eligible === false) return typeof value.reason === "string";
  return (
    value.eligible === true &&
    value.remaining > 0 &&
    value.mode === "reimbursement" &&
    count(value.policy_version) &&
    typeof value.quote_id === "string" &&
    !!value.quote_id.trim() &&
    current(value.expires_at) &&
    count(value.original_fee_usd_cents) &&
    count(value.covered_usd_cents) &&
    value.covered_usd_cents > 0 &&
    count(value.user_fee_usd_cents) &&
    value.original_fee_usd_cents - value.covered_usd_cents === value.user_fee_usd_cents
  );
}

export class RequoteRequired extends Error {}
export class CapabilityMissing extends Error {}

export async function passportRequest(
  api: string,
  token: string,
  path: string,
  body?: object,
  status = 200,
) {
  if (!token) throw new Error("Passport unavailable");
  const response = await fetch(`${api}/passport/subsidies/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify(body),
  });
  if ([404, 405, 501].includes(response.status)) throw new CapabilityMissing();
  if (response.status === 409) {
    // At submit, only an explicit refusal rules out a transfer already in flight.
    if (path === "execution/submit") {
      const conflict: unknown = await response.json();
      if (!record(conflict) || conflict.reason !== "requote_required")
        throw new Error("Uncertain submission");
    }
    throw new RequoteRequired();
  }
  if (response.status !== status) throw new Error("Passport subsidy request failed");
  const result: unknown = await response.json();
  return result;
}

// A broadcast can outlive the form. Retry only its receipt, with the original session.
async function report(api: string, token: string, body: object) {
  for (const delay of [0, 1000, 4000, 16000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const result = await passportRequest(api, token, "submissions", body, 202);
      if (record(result) && result.status === "pending") return;
    } catch {
      /* The service deduplicates by operation. */
    }
  }
}

type Input = {
  direction: "inbound" | "withdrawal";
  source: number;
  destination: number;
  sender?: string;
  recipient?: string;
  asset?: string;
  amount?: bigint;
  fee?: bigint;
  fast: boolean;
  order?: OrderDepositQuote;
  compatible: boolean;
  refreshFee: () => Promise<unknown>;
};

export function usePassportSubsidy(input: Input) {
  const session = useContext(PassportSession);
  const {
    direction,
    source,
    destination,
    sender,
    recipient,
    asset,
    amount,
    order,
    fast,
    compatible,
  } = input;
  const fee = order
    ? compatible && order.providerQuoteId && order.amountIn === amount
      ? getOrderSolverFee(order)
      : undefined
    : input.fee;
  const providerId = order?.providerQuoteId;
  const route = order ? "m0" : fast ? "fast_path" : "canonical";
  const api = session?.api;
  const subject = session?.subject;
  const getToken = session?.getAuthToken;
  const operation = useMemo(() => {
    if (!subject || !api || !getToken || !sender || !recipient || !asset || !amount || !fee) return;
    return {
      subject,
      api,
      getToken,
      body: {
        direction,
        route,
        source_chain_id: source,
        destination_chain_id: destination,
        sender,
        recipient,
        asset,
        amount_atomic: amount.toString(),
        fee_asset: route === "m0" ? asset : "native",
        fee_atomic: fee.toString(),
        provider_quote_id: providerId,
      },
    };
  }, [
    subject,
    api,
    getToken,
    sender,
    recipient,
    asset,
    amount,
    fee,
    direction,
    route,
    source,
    destination,
    providerId,
  ]);

  type Preview = {
    operation: NonNullable<typeof operation>;
    terms?: Terms;
    id: string;
    changed: boolean;
  };
  const [preview, setPreview] = useState<Preview>();
  const shown = preview?.operation === operation ? preview : undefined;
  const active = useRef(shown);
  useEffect(() => {
    active.current = shown;
    return () => {
      active.current = undefined;
    };
  }, [shown]);
  const feeChanged = useRef(false);
  const [reload, setReload] = useState<{ operation: Preview["operation"]; id?: string }>();
  useEffect(() => {
    setPreview(undefined);
    if (!operation) return;
    const { api, getToken, body } = operation;
    const retryId = reload?.operation === operation ? reload.id : undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const token = await getToken();
        if (!token || cancelled) return;
        const value = await passportRequest(api, token, "quote", body);
        if (valid(value)) return value;
      } catch {
        return;
      }
    };
    void load().then((terms) => {
      if (cancelled) return;
      setPreview({
        operation,
        terms,
        id: retryId ?? crypto.randomUUID(),
        changed: !!retryId || feeChanged.current,
      });
      feeChanged.current = false;
    });
    return () => {
      cancelled = true;
    };
  }, [operation, reload]);

  const terms = shown?.terms;
  const confirm: ConfirmSubsidy = async (finalFee) => {
    if (!shown || active.current !== shown) return;
    // The form can keep the same amount after broadcast. Only a retry before broadcast
    // belongs to the same operation, even when the next transfer has identical terms.
    const nextTransfer = () => {
      if (active.current !== shown) return;
      active.current = undefined;
      setPreview(undefined);
      setReload({ operation: shown.operation });
    };
    if (!terms?.eligible) return nextTransfer;
    const { operation: quoted, id } = shown;
    if (finalFee !== fee) {
      feeChanged.current = true;
      await input.refreshFee();
      return;
    }
    if (current(terms.expires_at)) {
      try {
        const token = await quoted.getToken();
        if (active.current !== shown) return;
        if (!token) throw new Error("Passport unavailable");
        const result = await passportRequest(quoted.api, token, "confirm", {
          ...quoted.body,
          quote_id: terms.quote_id,
          operation_id: id,
        });
        if (active.current !== shown) return;
        if (
          !record(result) ||
          typeof result.authorization_id !== "string" ||
          !result.authorization_id.trim() ||
          !count(result.remaining) ||
          !current(result.expires_at)
        )
          throw new Error("Invalid authorization");
        return (tx_hash) => {
          void report(quoted.api, token, {
            authorization_id: result.authorization_id,
            operation_id: id,
            tx_hash,
          });
          nextTransfer();
        };
      } catch (error) {
        if (active.current !== shown) return;
        if (!(error instanceof RequoteRequired)) {
          setPreview({ ...shown, terms: undefined, changed: true });
          return;
        }
      }
    }
    if (active.current === shown) setReload({ operation: quoted, id });
  };
  return {
    confirm: operation ? confirm : undefined,
    fee,
    discounted: terms?.eligible === true,
    loading: !!operation && !shown,
    details: operation ? (
      <SubsidyDetails terms={terms} loading={!shown} changed={shown?.changed} />
    ) : null,
  };
}

function usd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}
function SubsidyDetails({
  terms,
  loading,
  changed,
}: {
  terms?: Terms;
  loading: boolean;
  changed?: boolean;
}) {
  return (
    <div role="status" className="flex flex-col gap-1 rounded-xl bg-foreground/5 p-3 text-xs">
      <strong>Passport subsidy</strong>
      {changed && <span>Terms updated. Review the fee and submit again to accept.</span>}
      {loading ? (
        "Checking coverage…"
      ) : terms?.eligible ? (
        <>
          <span>Upfront fee {usd(terms.original_fee_usd_cents)}</span>
          <span>Projected reimbursement {usd(terms.covered_usd_cents)}</span>
          <strong>Estimated net fee {usd(terms.user_fee_usd_cents)} · Gas separate</strong>
        </>
      ) : (
        <span>
          {terms?.reason === "quota_exhausted"
            ? "Monthly allowance used."
            : "Coverage unavailable."}{" "}
          Standard fee applies.
        </span>
      )}
      {terms && (
        <span>
          {terms.remaining} monthly {terms.remaining === 1 ? "use" : "uses"} left · Resets{" "}
          {new Date(terms.resets_at).toLocaleString()}
        </span>
      )}
    </div>
  );
}
