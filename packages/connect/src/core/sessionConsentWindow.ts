import { bytesToHex, type Hash, type Hex, isHex, numberToHex, type SignableMessage } from "viem";

/**
 * The wallet's windows, opened by the App page from a person's click: `/consent`, which asks for a
 * Session grant, and `/review`, the Wallet Review of an operation or a signature. Both follow the
 * wallet's version-1 window protocol: the wallet sends `ready`, the App answers with one request,
 * and the wallet sends one result, or `refused` with `4001`.
 */

/** How long a wallet window may stay open before the request settles as `timed_out`. */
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

/** How a wallet window settled without a result of its own. */
type WalletWindowEnd =
  | { kind: "refused"; code: 4001 }
  | {
      kind: "failed";
      reason: "window_blocked" | "opener_lost" | "timed_out" | "invalidated";
    };

/** How a consent request settled; it settles exactly once. */
export type SessionConsentOutcome =
  | { kind: "granted"; grant: Record<string, unknown> }
  | WalletWindowEnd;

/** A consent request in flight. */
export type SessionConsent = {
  /** Resolves once with how the request settled; never rejects. */
  outcome: Promise<SessionConsentOutcome>;
  /** Settles the request as `invalidated`, closes its window and drops any later result. */
  invalidate: () => void;
};

/** The wallet window's size, the wallet's own design frame. */
const WALLET_WINDOW_WIDTH = 440;
const WALLET_WINDOW_HEIGHT = 720;
/** How far the wallet window stands in from the opener's right and top edges. */
const WALLET_WINDOW_INSET = 16;

/**
 * Returns where the wallet window opens, in screen pixels: at the top-right of the opener's
 * window, `WALLET_WINDOW_INSET` in from its right and top edges, moved back onto the screen's
 * available area where it would leave it. On a screen smaller than the window, its left and top
 * edges are kept on the screen. A missing `availLeft` or `availTop`, which only some browsers
 * expose, counts as 0.
 */
export function walletWindowPosition(
  opener: { screenX: number; screenY: number; outerWidth: number },
  screen: { availLeft?: number; availTop?: number; availWidth: number; availHeight: number },
): { left: number; top: number } {
  const availLeft = screen.availLeft ?? 0;
  const availTop = screen.availTop ?? 0;
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
  return {
    left: clamp(
      opener.screenX + opener.outerWidth - WALLET_WINDOW_WIDTH - WALLET_WINDOW_INSET,
      availLeft,
      availLeft + screen.availWidth - WALLET_WINDOW_WIDTH,
    ),
    top: clamp(
      opener.screenY + WALLET_WINDOW_INSET,
      availTop,
      availTop + screen.availHeight - WALLET_WINDOW_HEIGHT,
    ),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Opens `${walletOrigin}${path}` with `window.open` before it returns, so the click that calls it
 * still carries the person's activation, and follows the window: a version-1 `ready` from that
 * window and `walletOrigin` is answered with one `request` sent to `walletOrigin` only, and after
 * it a result from the same window and origin settles with what `read` makes of it, and a
 * `refused` with `4001` as that refusal. Messages from any other window, origin or version are
 * ignored. A `request` still being prepared, a promise, is sent once it resolves; one that rejects
 * sends nothing, and the caller ends the request with `invalidate`. A request `wanted` no longer
 * answers `true` for when the `ready` comes is not sent: it settles as `invalidated` and closes
 * its window. `read` answers `undefined`
 * for a message that is not a result; an answer still being worked out holds a close until it is
 * known. A window closed after its `ready`, or closed by hand before it, settles as the refusal
 * `4001`; a blocked window as `window_blocked`; a window whose opener was cut as `opener_lost`.
 * Settling removes the listener and every timer.
 */
function openWalletWindow<T>(params: {
  walletOrigin: string;
  path: string;
  request: Record<string, unknown> | Promise<Record<string, unknown>>;
  read: (data: Record<string, unknown>) => T | undefined | Promise<T | undefined>;
  wanted?: () => boolean;
  timeoutMs?: number;
}): { outcome: Promise<T | WalletWindowEnd>; invalidate: () => void } {
  const { walletOrigin, request, read, wanted } = params;
  // Its rejection is the caller's to handle; it must not also surface as an unhandled one here.
  if (request instanceof Promise) request.catch(() => {});
  // Window features make it a popup; no `noopener`, which would leave no handle to message.
  const { left, top } = walletWindowPosition(
    window,
    window.screen as Screen & { availLeft?: number; availTop?: number },
  );
  const popup = window.open(
    `${walletOrigin}${params.path}`,
    "_blank",
    `popup,width=${WALLET_WINDOW_WIDTH},height=${WALLET_WINDOW_HEIGHT},left=${left},top=${top}`,
  );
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
  let reading = 0;
  let closedSeenAt: number | null = null;
  let resolve: (outcome: T | WalletWindowEnd) => void = () => {};
  const outcome = new Promise<T | WalletWindowEnd>((done) => {
    resolve = done;
  });

  const finish = (result: T | WalletWindowEnd) => {
    if (settled) return;
    settled = true;
    window.removeEventListener("message", onMessage);
    clearInterval(poll);
    clearTimeout(timeout);
    resolve(result);
  };

  const onResult = (data: Record<string, unknown>) => {
    const verdict = read(data);
    if (!(verdict instanceof Promise)) {
      if (verdict !== undefined) finish(verdict);
      return;
    }
    reading += 1;
    void verdict.then(
      (value) => {
        reading -= 1;
        if (value !== undefined) finish(value);
      },
      () => {
        reading -= 1;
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
      const send = (value: Record<string, unknown>) => {
        if (settled) return;
        if (wanted && !wanted()) {
          popup?.close();
          finish({ kind: "failed", reason: "invalidated" });
          return;
        }
        requested = true;
        popup?.postMessage({ v: 1, ...value }, walletOrigin);
      };
      if (request instanceof Promise) request.then(send, () => {});
      else send(request);
      return;
    }
    // A result before the request it answers is not this request's.
    if (!requested) return;
    if (data.type === "refused" && data.code === 4001) finish({ kind: "refused", code: 4001 });
    else onResult(data);
  }

  window.addEventListener("message", onMessage);
  const poll = setInterval(() => {
    if (!popup.closed || reading > 0) return;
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

/**
 * Opens the wallet's `/consent` before it returns, as `openWalletWindow` does, and sends one
 * `consent_request`. A `granted` grant settles the request only when `accept` resolves `true` for
 * it; a refused one leaves the window open for the next.
 */
export function openSessionConsent(params: {
  walletOrigin: string;
  request: SessionConsentRequest | Promise<SessionConsentRequest>;
  timeoutMs?: number;
  accept?: (grant: Record<string, unknown>) => boolean | Promise<boolean>;
}): SessionConsent {
  const { request, accept } = params;
  const granted = (grant: Record<string, unknown>) => ({ kind: "granted" as const, grant });
  return openWalletWindow({
    walletOrigin: params.walletOrigin,
    path: "/consent",
    request:
      request instanceof Promise
        ? request.then((value) => ({ type: "consent_request", ...value }))
        : { type: "consent_request", ...request },
    read: (data) => {
      if (data.type !== "granted" || !isRecord(data.grant)) return undefined;
      const { grant } = data;
      const verdict = accept ? accept(grant) : true;
      if (!(verdict instanceof Promise)) return verdict ? granted(grant) : undefined;
      return verdict.then((ok) => (ok ? granted(grant) : undefined));
    },
    ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
  });
}

/** A call of a Wallet Review request: `value` a hex quantity, `data` hex bytes. */
export type WalletReviewCall = { to: string; value: Hex; data: Hex };

/** What a Wallet Review is of: a Batch operation's `calls`, or one signature of a `message` or of EIP-712 `typed_data`. */
export type WalletReviewSubject =
  | { calls: WalletReviewCall[] }
  | { message: string | { raw: Hex } }
  | { typed_data: unknown };

/** What the App asks the wallet to review for its App account on one chain. */
export type WalletReviewRequest = {
  app_id: string;
  chain_id: number;
  account: string;
} & WalletReviewSubject;

/** How a Wallet Review settled; it settles exactly once. */
export type WalletReviewOutcome =
  | { kind: "reviewed"; userOpHash: Hash; transactionHash: Hash }
  | { kind: "signed"; signature: Hex }
  | { kind: "error"; code: string | null; userOpHash?: Hash; transactionHash?: Hash }
  | WalletWindowEnd;

/** A Wallet Review in flight. */
export type WalletReview = {
  /** Resolves once with how the Review settled; never rejects. */
  outcome: Promise<WalletReviewOutcome>;
  /** Settles the Review as `invalidated`, closes its window and drops any later result. */
  invalidate: () => void;
};

const isHash = (value: unknown): value is Hash =>
  typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);

/**
 * Reads a `reviewed` reply; one that does not read settles as an error without a code, keeping the
 * hashes it names.
 */
function readReviewed(
  data: Record<string, unknown>,
  operation: boolean,
): Exclude<WalletReviewOutcome, WalletWindowEnd> {
  const { error, user_op_hash: userOpHash, transaction_hash: transactionHash } = data;
  // An App reads the chain by these before it repeats an operation the wallet may have sent.
  const hashes = {
    ...(isHash(userOpHash) ? { userOpHash } : {}),
    ...(isHash(transactionHash) ? { transactionHash } : {}),
  };
  if (error !== undefined) {
    const code = isRecord(error) ? error.code : undefined;
    return {
      kind: "error",
      // The wallet's code is repeated to the App only as a name, never as free text.
      code: typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : null,
      ...hashes,
    };
  }
  if (operation && isHash(userOpHash) && isHash(transactionHash)) {
    return { kind: "reviewed", userOpHash, transactionHash };
  }
  const { signature } = data;
  if (!operation && isHex(signature, { strict: true }) && signature.length > 2) {
    return { kind: "signed", signature };
  }
  return { kind: "error", code: null, ...hashes };
}

/**
 * Opens the wallet's `/review` before it returns, as `openWalletWindow` does, and sends one
 * `review_request`. The wallet's `reviewed` settles it: with the operation's hashes for `calls`,
 * with the signature otherwise, or with the wallet's error and the hashes it names. A request no
 * longer `wanted` when the window is ready is not sent, as `openWalletWindow` says.
 */
export function openWalletReview(params: {
  walletOrigin: string;
  request: WalletReviewRequest;
  wanted?: () => boolean;
  timeoutMs?: number;
}): WalletReview {
  const { request } = params;
  const operation = "calls" in request;
  return openWalletWindow({
    walletOrigin: params.walletOrigin,
    path: "/review",
    request: { type: "review_request", ...request },
    read: (data) => (data.type === "reviewed" ? readReviewed(data, operation) : undefined),
    ...(params.wanted ? { wanted: params.wanted } : {}),
    ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
  });
}

/** Returns calls in the form a Wallet Review request carries them. */
export const walletReviewCalls = (
  calls: readonly { to: string; value: bigint; data: Hex }[],
): WalletReviewCall[] =>
  calls.map(({ to, value, data }) => ({ to, value: numberToHex(value), data }));

/** Returns an EIP-191 message in the form a Wallet Review request carries it. */
export const walletReviewMessage = (message: SignableMessage): string | { raw: Hex } =>
  typeof message === "string"
    ? message
    : { raw: typeof message.raw === "string" ? message.raw : bytesToHex(message.raw) };

/** Returns EIP-712 typed data in the form a Wallet Review request carries it: integers as decimal strings. */
export function walletReviewTypedData(value: unknown): unknown {
  if (typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value))) {
    return value.toString();
  }
  if (Array.isArray(value)) return value.map(walletReviewTypedData);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, walletReviewTypedData(item)]),
    );
  }
  return value;
}
