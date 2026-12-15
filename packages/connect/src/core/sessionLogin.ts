import { FluentAuthError } from "./authToken";
import {
  readStoredValue,
  removeStoredValue,
  resolveSessionStorage,
  writeStoredValue,
} from "./browserStorage";

/** The Auth methods a Wallet login offers, as the wallet's `method` query value names them. */
export type FluentWalletLoginMethod = "x" | "google" | "email";

/**
 * Where the login attempt this tab started waits for its callback: `sessionStorage`, so it
 * survives the redirect to the wallet and back and ends with the tab.
 */
export const FLUENT_WALLET_LOGIN_ATTEMPT_KEY = "fluent:session-login:v1";

/** How long a login attempt waits for its callback before the callback is refused. */
export const FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS = 600_000;

/**
 * One login attempt: what its callback has to match, the PKCE verifier it redeems with, and the
 * end mark of the App's session it started under (`readSessionEnd`).
 */
type LoginAttempt = {
  v: 1;
  appId: string;
  redirectUri: string;
  state: string;
  verifier: string;
  startedAt: number;
  sessionEnd: string | null;
};

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** 32 random bytes, base64url: 256 bits, a valid RFC 7636 verifier and an unguessable state. */
function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** `BASE64URL(SHA256(verifier))`, the S256 challenge of RFC 7636. */
async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/**
 * Starts a Wallet login: stores a fresh state and PKCE verifier for this tab, then returns the
 * wallet login URL with exactly `app_id`, `method`, `redirect_uri`, `state` and `code_challenge`,
 * which the caller navigates to, and the attempt's id, which its callback returns. `sessionEnd` is
 * the end mark of the App's session as the attempt starts, returned with its callback.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when `sessionStorage` does not keep the
 * attempt, which the callback could then not be matched against, and an `Error`, storing
 * nothing, when `isCurrent` answers `false` once the challenge is computed.
 */
export async function prepareWalletLogin(params: {
  appId: string;
  method: FluentWalletLoginMethod;
  redirectUri: string;
  walletLoginUrl: string;
  sessionEnd: string | null;
  /** Answers `false` once the login was dropped; the attempt is then not stored. */
  isCurrent?: () => boolean;
}): Promise<{ url: string; attemptId: string }> {
  const attempt: LoginAttempt = {
    v: 1,
    appId: params.appId,
    redirectUri: params.redirectUri,
    state: randomToken(),
    verifier: randomToken(),
    startedAt: Date.now(),
    sessionEnd: params.sessionEnd ?? null,
  };
  const challenge = await s256(attempt.verifier);
  if (params.isCurrent?.() === false) throw new Error("The login was dropped before it started.");
  const storage = resolveSessionStorage();
  if (!writeStoredValue(storage, FLUENT_WALLET_LOGIN_ATTEMPT_KEY, JSON.stringify(attempt))) {
    throw new FluentAuthError(
      "unsupported_host",
      "This browser does not keep the login attempt in sessionStorage, so its callback could not be checked.",
    );
  }
  const url = new URL(params.walletLoginUrl);
  url.searchParams.set("app_id", params.appId);
  url.searchParams.set("method", params.method);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", attempt.state);
  url.searchParams.set("code_challenge", challenge);
  return { url: url.toString(), attemptId: attempt.state };
}

function readAttempt(raw: string | null): LoginAttempt | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { v, appId, redirectUri, state, verifier, startedAt, sessionEnd } = value as Record<
      string,
      unknown
    >;
    if (
      v !== 1 ||
      typeof appId !== "string" ||
      typeof redirectUri !== "string" ||
      typeof state !== "string" ||
      typeof verifier !== "string" ||
      typeof startedAt !== "number" ||
      (sessionEnd !== null && typeof sessionEnd !== "string")
    )
      return null;
    return { v, appId, redirectUri, state, verifier, startedAt, sessionEnd };
  } catch {
    return null;
  }
}

/**
 * A callback this tab's login attempt accepted: the code to redeem, its verifier, the id of the
 * attempt, the one `prepareWalletLogin` returned, and the session end mark it started under.
 */
export type FluentWalletLoginCallback = {
  code: string;
  verifier: string;
  attemptId: string;
  sessionEnd: string | null;
};

/**
 * Reads the Wallet login callback in the page's URL for the App, and consumes it when it answers
 * this tab's attempt: the attempt is removed before anything is redeemed, so a replayed or a
 * second reading of the same callback finds nothing, and `code` and `state` leave the URL while
 * the rest of it stays. Returns `"expired"` for a callback of this tab's attempt that came back
 * later than `FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS` after the attempt started, consumed the same way
 * and never redeemed, and `null` for anything else, which is left as it is.
 *
 * Accepted only on the exact origin and path of `redirectUri`, with `code` and `state` in the
 * query, for the App and the `redirectUri` that started the attempt. A fragment is never read:
 * the wallet returns the code in the query.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when `sessionStorage` reads the attempt
 * but does not remove it: a callback that cannot be consumed is refused, not redeemed.
 */
export function consumeWalletLoginCallback(params: {
  appId: string;
  redirectUri: string;
}): FluentWalletLoginCallback | "expired" | null {
  if (typeof window === "undefined") return null;
  const here = new URL(window.location.href);
  const expected = new URL(params.redirectUri);
  if (here.origin !== expected.origin || here.pathname !== expected.pathname) return null;
  const code = here.searchParams.get("code");
  const state = here.searchParams.get("state");
  if (!code || !state) return null;
  const storage = resolveSessionStorage();
  const attempt = readAttempt(readStoredValue(storage, FLUENT_WALLET_LOGIN_ATTEMPT_KEY));
  if (
    !attempt ||
    attempt.appId !== params.appId ||
    attempt.redirectUri !== params.redirectUri ||
    attempt.state !== state
  )
    return null;
  const consumed =
    removeStoredValue(storage, FLUENT_WALLET_LOGIN_ATTEMPT_KEY) &&
    readStoredValue(storage, FLUENT_WALLET_LOGIN_ATTEMPT_KEY) === null;
  // Overwritten where it could not be removed, so a later reading of this callback matches nothing.
  if (!consumed) writeStoredValue(storage, FLUENT_WALLET_LOGIN_ATTEMPT_KEY, "consumed");
  here.searchParams.delete("code");
  here.searchParams.delete("state");
  window.history.replaceState(window.history.state, "", here.toString());
  if (!consumed) {
    throw new FluentAuthError(
      "unsupported_host",
      "This browser does not remove the used login attempt from sessionStorage, so its callback is refused.",
    );
  }
  if (Date.now() - attempt.startedAt > FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS) return "expired";
  return {
    code,
    verifier: attempt.verifier,
    attemptId: attempt.state,
    sessionEnd: attempt.sessionEnd,
  };
}
