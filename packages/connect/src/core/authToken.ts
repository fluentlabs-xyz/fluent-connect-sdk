import { fluentMainnet, fluentTestnet } from "@fluent.xyz/connect-sdk";
import { BaseError, type WalletClient } from "viem";

import { HttpError, postJson, requestJson } from "../utils/postJson";

/**
 * The reason `getAuthToken()`, `linkX()`, `widget.signMessage()` or `widget.signTypedData()`
 * was refused; the two signing calls throw only `not_connected` and `root_signer_required`, and
 * with the experimental `sessionKeys` on, the codes of the wallet's Review they sign in and
 * `unsupported_host`. With it on, a Batch operation of the App account also rejects with
 * `user_rejected` when the person refuses or closes the wallet's consent window or Review,
 * `window_blocked` when the browser blocks that window, `opener_lost` when the browser cuts the
 * window's link back to the App page, `out_of_policy` when the App's Sponsorship does not allow
 * the operation, `budget_exhausted` when
 * what they may spend is used up, and with the codes of a refused Sponsorship request.
 * The codes are the SDK's own, named for the product rather than for a vendor or a mechanism:
 * the SDK maps a service's code to one of them before it reaches the App, and a service code
 * the SDK does not name reaches `getAuthToken()` as `service_refused` and `linkX()` as
 * `link_failed`. Keep a `default` branch in a `switch` over them: a later release may add one.
 */
export type FluentAuthErrorCode =
  // the service's codes, as the SDK names them
  | "unknown_app"
  | "app_not_auth_enabled"
  | "origin_not_allowed"
  | "origin_missing"
  | "bad_request"
  | "challenge_unknown"
  | "challenge_used"
  | "challenge_expired"
  | "app_mismatch"
  | "invalid_signature"
  | "signature_prefix_rejected"
  | "address_already_linked"
  | "invalid_login_credential"
  | "no_signer"
  | "invalid_refresh_token"
  | "refresh_token_reused"
  | "rate_limited"
  | "internal"
  // client-side
  | "not_connected"
  | "root_signer_required"
  | "login_credential_missing"
  | "origin_mismatch"
  | "request_failed"
  // client-side, the session key opt-in (`FluentWidgetConfig.sessionKeys`)
  | "consent_required"
  | "unsupported_host"
  | "window_blocked"
  | "opener_lost"
  | "out_of_policy"
  | "budget_exhausted"
  // the service refused with a code this SDK does not name; the message carries that code
  | "service_refused"
  // client-side, linking an X account (`linkX()`)
  | "not_authenticated"
  | "user_rejected"
  | "linked_to_another_user"
  | "link_failed";

/**
 * A refused Auth token request, X link or signature. `code` is a `FluentAuthErrorCode`;
 * `status` is the service's HTTP status when the service refused it.
 */
export class FluentAuthError extends Error {
  constructor(
    readonly code: FluentAuthErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "FluentAuthError";
  }
}

/**
 * Every code the service answers an Auth token request with (`internal/auth/errors.go`), and
 * the name the SDK gives it. Most keep theirs; five that name a vendor or a mechanism there
 * take a glossary term here: Direct login's credential, the Signer, the Sign-in challenge. A
 * `Map`, not an object literal, so a code such as `constructor` finds no `Object.prototype`
 * member.
 */
const SERVICE_CODES: ReadonlyMap<string, FluentAuthErrorCode> = new Map([
  ["unknown_app", "unknown_app"],
  ["app_not_auth_enabled", "app_not_auth_enabled"],
  ["origin_not_allowed", "origin_not_allowed"],
  ["origin_missing", "origin_missing"],
  ["bad_request", "bad_request"],
  ["nonce_unknown", "challenge_unknown"],
  ["nonce_used", "challenge_used"],
  ["nonce_expired", "challenge_expired"],
  ["app_mismatch", "app_mismatch"],
  ["invalid_signature", "invalid_signature"],
  ["signature_prefix_rejected", "signature_prefix_rejected"],
  ["address_already_linked", "address_already_linked"],
  ["invalid_privy_token", "invalid_login_credential"],
  ["no_embedded_wallet", "no_signer"],
  ["invalid_refresh_token", "invalid_refresh_token"],
  ["refresh_token_reused", "refresh_token_reused"],
  ["rate_limited", "rate_limited"],
  ["internal", "internal"],
]);

/**
 * The refusals retried once with a fresh challenge: the service burns a challenge before it
 * checks the signature, so a second attempt needs a new one.
 */
const RETRY_ONCE = new Set<FluentAuthErrorCode>([
  "signature_prefix_rejected",
  "challenge_expired",
  "challenge_used",
]);

function toAuthError(err: unknown): FluentAuthError {
  if (err instanceof FluentAuthError) return err;
  if (err instanceof HttpError) {
    const serviceCode: unknown = err.body?.code;
    // No code at all stays `request_failed`: with its status, it is how a deployment that lacks
    // a route is told apart from a service that refused (`useAuthToken`'s refresh fallback).
    if (serviceCode === undefined || serviceCode === null) {
      return new FluentAuthError("request_failed", err.message, err.status);
    }
    const code = typeof serviceCode === "string" ? SERVICE_CODES.get(serviceCode) : undefined;
    if (code) return new FluentAuthError(code, err.message, err.status);
    // An unnamed code goes into the message, not into `code`, so a host's `switch` sees only the
    // union. Only a string is quoted: converting another JSON value can throw
    // (`{"toString":null}`), and the refusal must still reach the host as this error.
    const quoted = typeof serviceCode === "string" ? serviceCode : "not a string";
    return new FluentAuthError(
      "service_refused",
      `${err.message} (service code: ${quoted})`,
      err.status,
    );
  }
  return new FluentAuthError("request_failed", err instanceof Error ? err.message : String(err));
}

/**
 * The refresh credential of a Service session: an opaque secret, and the moment that Service
 * session ends.
 *
 * `refreshExpiresAt` is Unix seconds, the clock of the Auth token's `exp`. The service fixes it
 * at the exchange that opens the Service session and keeps it through every rotation, so the
 * SDK stores what the service answered and does not extend it.
 */
export type FluentRefreshCredential = {
  refreshToken: string;
  refreshExpiresAt: number;
};

/**
 * What an exchange and a renewal both answer: the Auth token, and the refresh credential that
 * renews it without asking the user again.
 *
 * `refresh` is `null` when the answer carries no usable refresh credential: a deployment that
 * issues none, or fields not in the contract's shape. The Auth token is still returned; with
 * nothing to renew with, the next token costs another exchange.
 */
export type FluentAuthTokenPair = {
  token: string;
  refresh: FluentRefreshCredential | null;
};

/**
 * Reads the refresh credential out of a service answer or a stored record, which carry the same
 * two fields and are trusted with neither. Returns `null` unless `refreshToken` is a non-empty
 * string and `refreshExpiresAt` a finite number.
 */
export function readRefreshCredential(raw: unknown): FluentRefreshCredential | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { refreshToken, refreshExpiresAt } = raw as {
    refreshToken?: unknown;
    refreshExpiresAt?: unknown;
  };
  if (typeof refreshToken !== "string" || refreshToken.length === 0) return null;
  if (typeof refreshExpiresAt !== "number" || !Number.isFinite(refreshExpiresAt)) return null;
  return { refreshToken, refreshExpiresAt };
}

function readTokenPair(raw: unknown): FluentAuthTokenPair {
  const token = (raw as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || token.length === 0) {
    throw new FluentAuthError("request_failed", "The auth response carried no Fluent token.");
  }
  return { token, refresh: readRefreshCredential(raw) };
}

export async function exchangePrivyAuthToken(params: {
  publicApiUrl: string;
  appId: string;
  accessToken: string;
  identityToken: string;
}): Promise<FluentAuthTokenPair> {
  try {
    return readTokenPair(
      await postJson<unknown>(`${params.publicApiUrl}/auth/exchange/privy`, {
        appId: params.appId,
        accessToken: params.accessToken,
        identityToken: params.identityToken,
      }),
    );
  } catch (err) {
    throw toAuthError(err);
  }
}

type Challenge = {
  nonce: string;
  typedData: {
    domain: { name: string; version: string; chainId: number };
    primaryType: "FluentLogin";
    types: Record<string, Array<{ name: string; type: string }>>;
    message: Record<string, string | number> & { origin: string };
  };
};

async function prepareChallengeWallet(
  walletClient: WalletClient,
  address: `0x${string}`,
  chainId: number,
): Promise<void> {
  const chain = [fluentMainnet, fluentTestnet].find((candidate) => candidate.id === chainId);
  if (!chain) {
    throw new FluentAuthError("request_failed", "The Sign-in challenge names an unknown chain.");
  }

  if ((await walletClient.getChainId()) !== chainId) {
    try {
      await walletClient.switchChain({ id: chainId });
    } catch (error) {
      const cause =
        error instanceof BaseError
          ? error.walk(
              (nested) =>
                typeof nested === "object" &&
                nested !== null &&
                "code" in nested &&
                nested.code === 4902,
            )
          : error;
      if (
        typeof cause !== "object" ||
        cause === null ||
        !("code" in cause) ||
        cause.code !== 4902
      ) {
        throw error;
      }
      await walletClient.addChain({ chain });
      // Adding a chain does not require the wallet to select it (EIP-3085).
      await walletClient.switchChain({ id: chainId });
    }
  }

  // A switch can resolve without moving the wallet, or the person can change accounts in it.
  const accounts = await walletClient.getAddresses();
  if (!accounts.some((account) => account.toLowerCase() === address.toLowerCase())) {
    throw new FluentAuthError(
      "not_connected",
      "The External wallet account changed. Connect again.",
    );
  }
  if ((await walletClient.getChainId()) !== chainId) {
    throw new FluentAuthError(
      "request_failed",
      `Switch your External wallet to ${chain.name} to sign in.`,
    );
  }
}

export async function exchangeWalletAuthToken(params: {
  publicApiUrl: string;
  appId: string;
  address: `0x${string}`;
  walletClient: WalletClient;
  /** `window.location.origin`; the challenge must have been minted for this page. */
  origin: string;
}): Promise<FluentAuthTokenPair> {
  const attempt = async (): Promise<FluentAuthTokenPair> => {
    const challenge = await postJson<Challenge>(`${params.publicApiUrl}/auth/challenge`, {
      appId: params.appId,
      address: params.address,
    });
    // Checked before the wallet opens: a mismatch is a proxied or spoofed challenge, and the
    // user must not be asked to sign it.
    if (challenge.typedData.message.origin !== params.origin) {
      throw new FluentAuthError(
        "origin_mismatch",
        `Challenge origin ${challenge.typedData.message.origin} does not match ${params.origin}`,
      );
    }
    // MetaMask rejects typed data for a chain other than the provider's active chain.
    await prepareChallengeWallet(
      params.walletClient,
      params.address,
      challenge.typedData.domain.chainId,
    );
    // Signed verbatim — the service hashes what it stored, so any client-side edit fails.
    const signature = await params.walletClient.signTypedData({
      account: params.address,
      ...challenge.typedData,
    });
    return readTokenPair(
      await postJson<unknown>(`${params.publicApiUrl}/auth/exchange/wallet`, {
        appId: params.appId,
        nonce: challenge.nonce,
        signature,
      }),
    );
  };

  try {
    return await attempt();
  } catch (first) {
    const err = toAuthError(first);
    if (!RETRY_ONCE.has(err.code)) throw err;
    try {
      return await attempt();
    } catch (second) {
      throw toAuthError(second);
    }
  }
}

/**
 * Spends one refresh token for a new pair, with no user interaction: no Privy round trip, no
 * wallet prompt.
 *
 * The presented token is consumed: presenting it twice is `401 refresh_token_reused` and ends
 * the Service session, so only one renewal per Service session may be in flight. The service's
 * `403 origin_not_allowed`, `429 rate_limited` and `500` leave the credential unspent. A
 * transport failure is ambiguous, since the rotation may have committed before the answer was
 * lost: a caller keeps the stored credential and passes the error on, with no retry.
 *
 * `Origin` is not passed: a browser sets that header itself.
 */
export async function refreshAuthToken(params: {
  publicApiUrl: string;
  refreshToken: string;
}): Promise<FluentAuthTokenPair> {
  try {
    return readTokenPair(
      await postJson<unknown>(`${params.publicApiUrl}/auth/refresh`, {
        refreshToken: params.refreshToken,
      }),
    );
  } catch (err) {
    throw toAuthError(err);
  }
}

/**
 * Ends the Service session the given refresh token belongs to, so nothing renews it again.
 *
 * Idempotent by contract (RFC 7009 §2.2): an unknown, spent or revoked credential answers `200`
 * like a live one, so the route reveals nothing about which credentials exist. Auth tokens
 * already minted are not revoked: they keep verifying until their `exp`, within five minutes.
 */
export async function revokeAuthToken(params: {
  publicApiUrl: string;
  refreshToken: string;
}): Promise<void> {
  try {
    await postJson<unknown>(`${params.publicApiUrl}/auth/revoke`, {
      refreshToken: params.refreshToken,
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

/** What `POST /auth/token` answers for a redeemed Wallet login code. */
export type FluentLoginCodeRedemption = {
  /** The App account the wallet signed the person in to. */
  account: `0x${string}`;
  /** The first Auth token of the new Service session. */
  token: string;
  /** The refresh credential of that Service session; the answer carries no expiry for it. */
  refreshToken: string;
};

/**
 * Redeems the one-time code a Wallet login returned to the App for the Service session it opens,
 * with the PKCE verifier its challenge was made from. The browser sends the App's origin, which
 * the service compares with the origin the code was issued for; no bearer credential is sent.
 *
 * @throws `FluentAuthError` with `code` `request_failed` when the request does not reach the
 * service or its answer lacks the account, the token or the refresh credential, a code the
 * service answered with for a refusal it names, or `service_refused` for one it does not.
 */
export async function redeemLoginCode(params: {
  publicApiUrl: string;
  code: string;
  codeVerifier: string;
}): Promise<FluentLoginCodeRedemption> {
  let raw: unknown;
  try {
    raw = await postJson<unknown>(`${params.publicApiUrl}/auth/token`, {
      code: params.code,
      code_verifier: params.codeVerifier,
    });
  } catch (err) {
    throw toAuthError(err);
  }
  const { account, token, refresh } = (typeof raw === "object" && raw !== null ? raw : {}) as {
    account?: unknown;
    token?: unknown;
    refresh?: unknown;
  };
  if (
    typeof account !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(account) ||
    typeof token !== "string" ||
    token.length === 0 ||
    typeof refresh !== "string" ||
    refresh.length === 0
  ) {
    throw new FluentAuthError(
      "request_failed",
      "The login code answer carried no account, Auth token or refresh credential.",
    );
  }
  return { account: account as `0x${string}`, token, refreshToken: refresh };
}

/**
 * Asks the service to delete the session grant of one session key on one chain, with the Auth
 * token of the Service session that holds it.
 *
 * @throws `FluentAuthError` with `code` `request_failed` when the request does not reach the
 * service, a code the service answered with for a refusal it names, or `service_refused` for one
 * it does not.
 */
export async function deleteSessionGrant(params: {
  publicApiUrl: string;
  authToken: string;
  chainId: number;
  pubkey: string;
}): Promise<void> {
  const query = new URLSearchParams({ chain_id: String(params.chainId), pubkey: params.pubkey });
  try {
    await requestJson<unknown>(`${params.publicApiUrl}/me/grant?${query}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${params.authToken}` },
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

/**
 * Reads the service's record of the Session grant of one session key on one chain, with the Auth
 * token of the Service session that holds it, and returns the answer as the service sent it.
 *
 * @throws `FluentAuthError` with `code` `request_failed` when the request does not reach the
 * service, a code the service answered with for a refusal it names, or `service_refused` for one
 * it does not.
 */
export async function requestSessionGrant(params: {
  publicApiUrl: string;
  authToken: string;
  chainId: number;
  pubkey: string;
}): Promise<unknown> {
  const query = new URLSearchParams({ chain_id: String(params.chainId), pubkey: params.pubkey });
  try {
    return await requestJson<unknown>(`${params.publicApiUrl}/me/grant?${query}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${params.authToken}` },
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

/**
 * Returns the token's `exp` in milliseconds, or `undefined` when the token does not parse. The
 * signature is not verified: the SDK only schedules renewals by it.
 */
export function readAuthTokenExpiry(token: string): number | undefined {
  try {
    const [, body = ""] = token.split(".");
    const payload = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** How close to its `exp` an identity token already counts as expired. */
const IDENTITY_TOKEN_EXPIRY_MARGIN_MS = 30_000;

/**
 * Reports whether a Direct login's identity token is expired: its `exp` is in the past or at
 * most 30 seconds ahead on this device's clock. A token whose `exp` cannot be read is reported
 * as not expired, which leaves the verdict to the service.
 */
export function isIdentityTokenExpired(token: string): boolean {
  const expiresAt = readAuthTokenExpiry(token);
  return expiresAt !== undefined && expiresAt - IDENTITY_TOKEN_EXPIRY_MARGIN_MS <= Date.now();
}

/**
 * What the sponsorship service answers a session key operation in `error.message`, by name, and
 * the public code it maps to. A `Map` for the reason `SERVICE_CODES` is one.
 */
const SESSION_REFUSALS: ReadonlyMap<string, FluentAuthErrorCode> = new Map([
  ["grant_absent", "consent_required"],
  ["grant_not_started", "consent_required"],
  ["grant_ended", "consent_required"],
  ["revision_invalid", "consent_required"],
  ["session_keys_disabled", "consent_required"],
  ["session_not_ready", "consent_required"],
  ["out_of_policy", "out_of_policy"],
  ["paymaster_mismatch", "out_of_policy"],
  ["session_gas_limit_exceeded", "out_of_policy"],
  ["unsupported_operation", "out_of_policy"],
  ["not_session_operation", "out_of_policy"],
  ["session_spend_cap_exceeded", "budget_exhausted"],
  ["call gas estimate unavailable", "request_failed"],
  ["session_nonce_conflict", "request_failed"],
]);

/**
 * What the App's Sponsorship rules and limits answer in `error.data.code`, beside a sentence, and
 * the public code it maps to.
 */
const SPONSORSHIP_REFUSALS: ReadonlyMap<string, FluentAuthErrorCode> = new Map([
  ["target_denied", "out_of_policy"],
  ["target_not_registered", "out_of_policy"],
  ["no_policy_for_chain", "out_of_policy"],
  ["max_gas_per_op", "out_of_policy"],
  ["gas_price_above_policy", "out_of_policy"],
  ["wallet_denied", "out_of_policy"],
  ["insufficient_budget", "budget_exhausted"],
  ["app_limit", "budget_exhausted"],
  ["gas_rate_limit", "budget_exhausted"],
  ["ops_rate_limit", "rate_limited"],
  ["internal_error", "internal"],
]);

/** The JSON-RPC code of every refusal the two tables name: under another one it is none of them. */
const REFUSAL_RPC_CODE = -32000;

/** The JSON-RPC code of a busy service and of an estimate that timed out, under HTTP 503. */
const BUSY_RPC_CODE = -32603;

/**
 * Whether the service answered that it could not estimate the operation in time, or was busy:
 * `call gas estimate unavailable` under HTTP 200 and `-32000` with no data, or `-32603` under
 * HTTP 503. The service keeps nothing of such a request, so the same one may be sent again.
 */
const isSlowEstimate = ({
  status,
  rpcCode,
  message,
  dataCode,
}: Partial<SessionSponsorshipCause>) =>
  status === 503
    ? rpcCode === BUSY_RPC_CODE
    : status === 200 &&
      rpcCode === REFUSAL_RPC_CODE &&
      dataCode === undefined &&
      message === "call gas estimate unavailable";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A refusal's name, the only form of a service code worth repeating to the App. */
const isRefusalName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value);

/**
 * Whether a service sentence holds only words: no URL, hex data, bearer token or other long run of
 * characters, any of which a relayed provider error may carry.
 */
const isPlainSentence = (text: string) =>
  /^[\w ,.:;'()-]{1,200}$/.test(text) && !/0x|bearer|[\w.-]{41}/i.test(text);

/**
 * Where a refused Sponsorship request of a session key operation came from, as `error.cause`:
 * `status` the HTTP status, absent when nothing answered; `requestId` the JSON-RPC id the request
 * was sent under; `rpcCode`, `message` and `dataCode` the answer's `error.code`, `error.message`
 * and `error.data.code`, `null` when the data names no code; `retryAfter` the `Retry-After` header of a busy service. `message` is left
 * out unless it is plain words, so no token, URL or payload of the request is in it.
 */
export type SessionSponsorshipCause = {
  status?: number;
  requestId: number;
  rpcCode?: number;
  message?: string;
  dataCode?: string | null;
  retryAfter?: string;
};

/**
 * Maps a refused or unreadable answer of the sponsorship service to a session key operation onto
 * one public error. `consent_required` needs another Session grant, `out_of_policy` another
 * operation, `budget_exhausted` a later period or a larger budget, `rate_limited` a pause; a
 * refusal this SDK does not name is `service_refused`, and an answer whose fields contradict each
 * other or do not read is `request_failed`. `body` is the parsed JSON, or `null`.
 */
export function toSessionSponsorshipError(answer: {
  status: number;
  body: unknown;
  requestId: number;
  retryAfter?: string | null;
}): FluentAuthError {
  const { status, body, requestId, retryAfter } = answer;
  const refused = (
    code: FluentAuthErrorCode,
    told: Pick<SessionSponsorshipCause, "rpcCode" | "message" | "dataCode"> = {},
  ) => {
    const reason = told.dataCode ?? told.message;
    const error = new FluentAuthError(
      code,
      isSlowEstimate({ status, ...told })
        ? "The network was slow to estimate the operation, so it was not sent. Try again."
        : `The App's Sponsorship did not approve the operation${reason ? `: ${reason}` : ` (HTTP ${status})`}`,
      status,
    );
    error.cause = {
      status,
      requestId,
      ...told,
      ...(retryAfter && /^\d{1,6}$/.test(retryAfter) ? { retryAfter } : {}),
    } satisfies SessionSponsorshipCause;
    return error;
  };

  if (status === 429) return refused("rate_limited");
  if (status === 500) return refused("internal");
  if (
    status === 503 &&
    isObject(body) &&
    body.jsonrpc === "2.0" &&
    body.id === requestId &&
    isObject(body.error) &&
    body.error.code === BUSY_RPC_CODE &&
    typeof body.error.message === "string"
  ) {
    const { message } = body.error;
    return refused("request_failed", {
      rpcCode: BUSY_RPC_CODE,
      ...(isPlainSentence(message) ? { message } : {}),
    });
  }
  if (status > 500 || !isObject(body)) return refused("request_failed");
  if (status !== 200) {
    if (!isRefusalName(body.code)) return refused("request_failed");
    return refused(SERVICE_CODES.get(body.code) ?? "service_refused", { message: body.code });
  }
  const { error } = body;
  if ("result" in body || !isObject(error)) return refused("request_failed");
  const { code: rpcCode, message, data } = error;
  if (!Number.isInteger(rpcCode) || typeof message !== "string") return refused("request_failed");
  const dataCode = isObject(data) && isRefusalName(data.code) ? data.code : null;
  const told = {
    rpcCode: rpcCode as number,
    ...(isPlainSentence(message) ? { message } : {}),
    ...(data === undefined ? {} : { dataCode }),
  };
  const named = SESSION_REFUSALS.has(message) || isRefusalName(message);
  // A rule's refusal says its reason in the data, beside a sentence; any other has no data.
  if (data !== undefined && (named || dataCode === null)) return refused("request_failed", told);
  const reasoned = named || dataCode !== null;
  // JSON-RPC's own codes: the request as it was sent, a reverted simulation included.
  if (rpcCode === -32602 || rpcCode === -32601) {
    return refused(reasoned ? "request_failed" : "bad_request", told);
  }
  if (rpcCode !== REFUSAL_RPC_CODE || !reasoned) return refused("request_failed", told);
  const known =
    dataCode === null ? SESSION_REFUSALS.get(message) : SPONSORSHIP_REFUSALS.get(dataCode);
  return refused(known ?? "service_refused", told);
}

/**
 * The reason a session key operation was refused with, when the service named one the SDK may act
 * on: not one that came with another code or with data, which contradict it.
 */
export function readSessionRefusal(error: unknown): string | undefined {
  if (!(error instanceof FluentAuthError)) return undefined;
  const { rpcCode, message, dataCode } = (error.cause ?? {}) as Partial<SessionSponsorshipCause>;
  return rpcCode === REFUSAL_RPC_CODE && dataCode === undefined ? message : undefined;
}

/**
 * Reports whether a session key operation's Sponsorship request failed only because the service
 * could not estimate the operation in time or was busy, so that the same request may be sent again.
 */
export function isSlowEstimateRefusal(error: unknown): boolean {
  return (
    error instanceof FluentAuthError &&
    error.code === "request_failed" &&
    isSlowEstimate((error.cause ?? {}) as Partial<SessionSponsorshipCause>)
  );
}
