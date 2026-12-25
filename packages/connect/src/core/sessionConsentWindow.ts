/**
 * The consent window: the wallet's `/consent` page, opened by the App page from a person's click
 * to ask the wallet for a Session grant. Messages follow the wallet's version-1 window protocol:
 * the wallet sends `ready`, the App answers with one `consent_request`, and the wallet sends
 * `granted` with the grant or `refused` with `4001`.
 */

/** How long a consent window may stay open before the request settles as `timed_out`. */
export const SESSION_CONSENT_TIMEOUT_MS = 10 * 60_000;

/** How often the window is checked for being closed. */
const CLOSE_POLL_MS = 250;

// Platform heuristic: a cut opener reads closed at once, a person closes a window later.
const OPENER_LOST_WITHIN_MS = 1_000;

/** What the App asks the wallet to grant: its App, chain, App account and session public key. */
export type SessionConsentRequest = {
  app_id: string;
  chain_id: number;
  account: string;
  session_pubkey: { x: string; y: string };
};

/** How a consent request settled; it settles exactly once. */
export type SessionConsentOutcome =
  | { kind: "granted"; grant: Record<string, unknown> }
  | { kind: "refused"; code: 4001 }
  | {
      kind: "failed";
      reason: "window_blocked" | "opener_lost" | "timed_out" | "invalidated";
    };

/** A consent request in flight. */
export type SessionConsent = {
  /** Resolves once with how the request settled; never rejects. */
  outcome: Promise<SessionConsentOutcome>;
  /** Settles the request as `invalidated`, closes its window and drops any later result. */
  invalidate: () => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Opens the wallet's `/consent` with `window.open` before it returns, so the click that calls it
 * still carries the person's activation, and follows the window: a version-1 `ready` from that
 * window and `walletOrigin` is answered with one `consent_request` sent to `walletOrigin` only,
 * and after it a `granted` or `refused` from the same window and origin settles the request.
 * Messages from any other window, origin or version are ignored. A `request` still being prepared,
 * a promise, is sent once it resolves, so the window can open in the click before it exists; one
 * that rejects sends nothing, and the caller ends the request with `invalidate`. A `granted` grant
 * settles the request only when `accept` resolves `true` for it; a refused one leaves the window
 * open for the next. A window closed after its `ready`, or closed by hand before it, settles as the refusal
 * `4001`; a blocked window as `window_blocked`; a window whose opener was cut as `opener_lost`.
 * Settling removes the listener and every timer.
 */
export function openSessionConsent(params: {
  walletOrigin: string;
  request: SessionConsentRequest | Promise<SessionConsentRequest>;
  timeoutMs?: number;
  accept?: (grant: Record<string, unknown>) => boolean | Promise<boolean>;
}): SessionConsent {
  const { walletOrigin, request, accept } = params;
  // Window features make it a popup; no `noopener`, which would leave no handle to message.
  const popup = window.open(`${walletOrigin}/consent`, "_blank", "popup,width=440,height=720");
  if (!popup) {
    return {
      outcome: Promise.resolve({ kind: "failed", reason: "window_blocked" }),
      invalidate: () => {},
    };
  }
  const openedAt = Date.now();
  let settled = false;
  let ready = false;
  let requested = false;
  let verifying = 0;
  let closedSeenAt: number | null = null;
  let resolve: (outcome: SessionConsentOutcome) => void = () => {};
  const outcome = new Promise<SessionConsentOutcome>((done) => {
    resolve = done;
  });

  const finish = (result: SessionConsentOutcome) => {
    if (settled) return;
    settled = true;
    window.removeEventListener("message", onMessage);
    clearInterval(poll);
    clearTimeout(timeout);
    resolve(result);
  };

  const onGranted = (grant: Record<string, unknown>) => {
    const verdict = accept ? accept(grant) : true;
    if (verdict === true) return finish({ kind: "granted", grant });
    if (verdict === false) return;
    verifying += 1;
    void verdict.then(
      (ok) => {
        verifying -= 1;
        if (ok) finish({ kind: "granted", grant });
      },
      () => {
        verifying -= 1;
      },
    );
  };

  function onMessage(event: MessageEvent) {
    if (settled || event.source !== popup || event.origin !== walletOrigin) return;
    const data: unknown = event.data;
    if (!isRecord(data) || data.v !== 1) return;
    if (data.type === "ready") {
      if (ready) return;
      ready = true;
      const send = (value: SessionConsentRequest) => {
        if (settled) return;
        requested = true;
        popup?.postMessage({ v: 1, type: "consent_request", ...value }, walletOrigin);
      };
      if (request instanceof Promise) request.then(send, () => {});
      else send(request);
      return;
    }
    // A result before the request it answers is not this request's.
    if (!requested) return;
    if (data.type === "granted" && isRecord(data.grant)) onGranted(data.grant);
    else if (data.type === "refused" && data.code === 4001) finish({ kind: "refused", code: 4001 });
  }

  window.addEventListener("message", onMessage);
  const poll = setInterval(() => {
    if (!popup.closed || verifying > 0) return;
    // A result the wallet posted just before closing arrives after the handle reads closed, so
    // a close settles one check later, once such a message has had its turn.
    if (closedSeenAt === null) {
      closedSeenAt = Date.now();
      return;
    }
    finish(
      !ready && closedSeenAt - openedAt <= OPENER_LOST_WITHIN_MS + CLOSE_POLL_MS
        ? { kind: "failed", reason: "opener_lost" }
        : { kind: "refused", code: 4001 },
    );
  }, CLOSE_POLL_MS);
  const timeout = setTimeout(() => {
    popup.close();
    finish({ kind: "failed", reason: "timed_out" });
  }, params.timeoutMs ?? SESSION_CONSENT_TIMEOUT_MS);

  return {
    outcome,
    invalidate: () => {
      if (settled) return;
      popup.close();
      finish({ kind: "failed", reason: "invalidated" });
    },
  };
}
