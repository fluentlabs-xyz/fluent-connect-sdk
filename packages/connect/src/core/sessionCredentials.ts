import {
  deleteSessionGrant,
  FluentAuthError,
  readAuthTokenExpiry,
  redeemLoginCode,
  refreshAuthToken,
  revokeAuthToken,
} from "./authToken";
import {
  readStoredValue,
  removeStoredValue,
  resolveLocalStorage,
  writeStoredValue,
} from "./browserStorage";
import { debugWarn } from "./debugLogger";
import { storeSessionGrant } from "./sessionGrant";
import { forgetKnownSessionGrant, readKnownSessionGrant } from "./sessionGrantCleanup";
import type { SessionGrant } from "./sessionGrantPolicy";
import {
  createSessionKey,
  deleteSessionKeys,
  loadSessionKey,
  moveSessionKey,
  sessionKeySlot,
} from "./sessionKeyStore";
import type { FluentWalletLoginCallback } from "./sessionLogin";

/**
 * The App's own Service session in this browser on one chain, opened by a Wallet login: the App
 * account, its current Auth token and refresh credential, and the public key of the session key
 * it is bound to. Kept in `localStorage` under `fluent:app-session:v2:<appId>:<chainId>`, so it
 * outlives a reload and a browser restart and every tab of the origin reads the same one.
 */
export type FluentAppCredentials = {
  account: `0x${string}`;
  token: string;
  refreshToken: string;
  /** Unix seconds; absent until a renewal has answered it. */
  refreshExpiresAt?: number;
  pubkey: string;
};

const STORAGE_PREFIX = "fluent:app-session:v2";

export function appCredentialsStorageKey(appId: string, chainId: number): string {
  return `${STORAGE_PREFIX}:${appId}:${chainId}`;
}

/** Stored credentials this page retired but storage would neither remove nor overwrite, by key. */
const retiredValues = new Map<string, string>();

/**
 * Returns the App's stored credentials on `chainId`, or `null` when there are none this SDK can
 * read.
 */
export function readAppCredentials(appId: string, chainId: number): FluentAppCredentials | null {
  const key = appCredentialsStorageKey(appId, chainId);
  const raw = readStoredValue(resolveLocalStorage(), key);
  if (!raw || retiredValues.get(key) === raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { v, account, token, refreshToken, refreshExpiresAt, pubkey } = value as Record<
      string,
      unknown
    >;
    if (
      v !== 2 ||
      typeof account !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/.test(account) ||
      typeof token !== "string" ||
      typeof refreshToken !== "string" ||
      refreshToken.length === 0 ||
      typeof pubkey !== "string" ||
      (refreshExpiresAt !== undefined && typeof refreshExpiresAt !== "number")
    )
      return null;
    return {
      account: account as `0x${string}`,
      token,
      refreshToken,
      pubkey,
      ...(refreshExpiresAt === undefined ? {} : { refreshExpiresAt }),
    };
  } catch {
    return null;
  }
}

/** Same-page listeners by storage key: a `storage` event reaches only the other tabs. */
const listeners = new Map<string, Set<() => void>>();

function notify(key: string): void {
  for (const listener of listeners.get(key) ?? []) listener();
}

/** Stores the App's credentials on `chainId` and reports whether storage kept them. */
function writeAppCredentials(
  appId: string,
  chainId: number,
  credentials: FluentAppCredentials,
): boolean {
  const key = appCredentialsStorageKey(appId, chainId);
  const storage = resolveLocalStorage();
  const value = JSON.stringify({ v: 2, ...credentials });
  // Read back: a write storage accepted but did not keep leaves the replaced credentials stored.
  const kept = writeStoredValue(storage, key, value) && readStoredValue(storage, key) === value;
  notify(key);
  return kept;
}

/**
 * Retires the App's credentials on `chainId` at once and returns whether no reload can read them
 * again. Storage that refuses their removal gets a record no reader accepts written over them;
 * when it refuses that too, they stay on disk and only this page stops reading them.
 */
function clearAppCredentials(appId: string, chainId: number): boolean {
  const key = appCredentialsStorageKey(appId, chainId);
  const storage = resolveLocalStorage();
  removeStoredValue(storage, key);
  retiredValues.delete(key);
  if (readAppCredentials(appId, chainId)) {
    writeStoredValue(storage, key, JSON.stringify({ v: 2, retired: true }));
  }
  const left = readAppCredentials(appId, chainId) ? readStoredValue(storage, key) : null;
  if (left !== null) retiredValues.set(key, left);
  notify(key);
  return left === null;
}

/** This page's count of the epoch changes below, for a browser whose storage keeps no epoch. */
const generations = new Map<string, number>();

/**
 * Returns the epoch of the App's session on `chainId`: a value every login and logout replaces,
 * on this page and in every other tab of the origin, so work that captured it before an await
 * can tell afterwards that the session it was for is gone.
 */
export function sessionEpoch(appId: string, chainId: number): string {
  const key = `${appCredentialsStorageKey(appId, chainId)}:epoch`;
  return `${generations.get(key) ?? 0}:${readStoredValue(resolveLocalStorage(), key) ?? ""}`;
}

/** Replaces the epoch of the App's session on `chainId`, synchronously. */
function renewSessionEpoch(appId: string, chainId: number): void {
  const key = `${appCredentialsStorageKey(appId, chainId)}:epoch`;
  generations.set(key, (generations.get(key) ?? 0) + 1);
  writeStoredValue(resolveLocalStorage(), key, crypto.randomUUID());
}

function sessionEndKey(appId: string, chainId: number): string {
  return `${appCredentialsStorageKey(appId, chainId)}:ended`;
}

/**
 * Returns the mark the last end of the App's session on `chainId` left in `localStorage`, or
 * `null` before the first: a login attempt keeps the mark it started under, so its callback can
 * tell that a logout came in between.
 */
export function readSessionEnd(appId: string, chainId: number): string | null {
  return readStoredValue(resolveLocalStorage(), sessionEndKey(appId, chainId));
}

/**
 * Calls `listener` whenever the App's credentials on `chainId` change, on this page or in another
 * tab of the origin; returns the unsubscribe.
 */
export function subscribeAppCredentials(
  appId: string,
  chainId: number,
  listener: () => void,
): () => void {
  const key = appCredentialsStorageKey(appId, chainId);
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    set.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Returns the browser's Web Locks, through which the App's tabs share one session.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` where the browser has none: its tabs
 * could then present one refresh credential twice.
 */
export function requireWebLocks(): LockManager {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) {
    throw new FluentAuthError(
      "unsupported_host",
      "This browser has no Web Locks (navigator.locks), which the App's tabs need to share one session.",
    );
  }
  return locks;
}

/** Runs `work` holding the lock `name` across every tab of the origin. */
function withLock<T>(name: string, work: () => Promise<T>): Promise<T> {
  // Web Locks resolves with what `work` resolves with; the DOM type nests the promise.
  return requireWebLocks().request(name, work) as unknown as Promise<T>;
}

function tokenUsable(token: string, renewalOffsetSeconds: number): boolean {
  const expiresAt = readAuthTokenExpiry(token);
  return expiresAt !== undefined && expiresAt - renewalOffsetSeconds * 1000 > Date.now();
}

/**
 * Ends the App's session on `chainId` in this browser: its epoch, its end mark and its credentials
 * at once, before the first await, then its session keys, current and pending. Nothing is sent.
 * Resolves with whether all of it holds for good: the end mark stored, the credentials retired
 * durably, as `clearAppCredentials` reports, and the keys' deletion committed.
 */
async function endLocalSession(appId: string, chainId: number): Promise<boolean> {
  renewSessionEpoch(appId, chainId);
  const storage = resolveLocalStorage();
  const mark = crypto.randomUUID();
  // Read back: storage may accept a write it does not keep, and a lost mark lets an attempt started
  // before this end complete.
  const marked =
    writeStoredValue(storage, sessionEndKey(appId, chainId), mark) &&
    readStoredValue(storage, sessionEndKey(appId, chainId)) === mark;
  const retired = clearAppCredentials(appId, chainId);
  const deleted = await deleteSessionKeys({ appId, chainId });
  return marked && retired && deleted;
}

/**
 * Revokes a Service session nothing in this browser will present again; a failure is logged.
 */
async function revokeAbandoned(publicApiUrl: string, refreshToken: string): Promise<void> {
  try {
    await revokeAuthToken({ publicApiUrl, refreshToken });
  } catch (error) {
    debugWarn("[fluent widget] revoking an abandoned App session failed", error);
  }
}

/**
 * Reports whether a failed renewal may have spent its refresh credential: a `401`, or an answer
 * lost in transport.
 */
function mayHaveSpent(error: unknown): boolean {
  return (
    error instanceof FluentAuthError &&
    (error.status === 401 || (error.code === "request_failed" && error.status === undefined))
  );
}

/** The hex SHA-256 of a refresh credential: what storage may keep of it. */
async function fingerprintOf(refreshToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(refreshToken));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Presents `refreshToken` at `POST /auth/refresh` for a caller that holds the session's renewal
 * lock. A credential this page or another tab of the origin already presented, which the service
 * may have spent, is refused with `not_connected` instead: `localStorage` keeps the SHA-256 of the
 * last one presented until a refusal that leaves it unspent. A credential whose fingerprint
 * storage does not keep is refused with `unsupported_host` and never leaves. `current`, when given,
 * is checked right before the credential leaves, so a session ended meanwhile presents nothing.
 */
async function presentRefresh(
  appId: string,
  chainId: number,
  publicApiUrl: string,
  refreshToken: string,
  current?: () => boolean,
): ReturnType<typeof refreshAuthToken> {
  const storage = resolveLocalStorage();
  const marker = `${appCredentialsStorageKey(appId, chainId)}:presented`;
  const fingerprint = await fingerprintOf(refreshToken);
  if (current && !current()) {
    throw new FluentAuthError("not_connected", "The App's session ended before its renewal.");
  }
  if (readStoredValue(storage, marker) === fingerprint) {
    throw new FluentAuthError(
      "not_connected",
      "The session's refresh credential was already presented, on this page or in another tab.",
    );
  }
  if (
    !writeStoredValue(storage, marker, fingerprint) ||
    readStoredValue(storage, marker) !== fingerprint
  ) {
    throw new FluentAuthError(
      "unsupported_host",
      "This browser's storage did not record the refresh credential's presentation, so it was not presented.",
    );
  }
  try {
    return await refreshAuthToken({ publicApiUrl, refreshToken });
  } catch (error) {
    if (!mayHaveSpent(error)) removeStoredValue(storage, marker);
    throw error;
  }
}

/**
 * A logout's request for the remote cleanup of its session, kept in `localStorage` with no token
 * or credential: the renewal already out for that session, on this page or in another tab, is the
 * only holder of the renewed Auth token, so it deletes the known grant and revokes the rotated
 * credential, then marks the request `done`. It names the session by its account, current key,
 * epoch and the fingerprint of the credential its renewal presented, so it never matches a newer
 * session.
 */
type CleanupRequest = {
  id: string;
  account: string;
  pubkey: string;
  epoch: string;
  presented: string | null;
  done?: "ok" | "failed";
};

function cleanupRequestKey(appId: string, chainId: number): string {
  return `${appCredentialsStorageKey(appId, chainId)}:retire`;
}

function readCleanupRequest(appId: string, chainId: number): CleanupRequest | null {
  try {
    const value = readStoredValue(resolveLocalStorage(), cleanupRequestKey(appId, chainId));
    const request = value ? (JSON.parse(value) as CleanupRequest) : null;
    return request && typeof request.id === "string" ? request : null;
  } catch {
    return null;
  }
}

/** The epoch value every tab of the origin shares, unlike this page's own count. */
function sharedEpoch(appId: string, chainId: number): string {
  return (
    readStoredValue(resolveLocalStorage(), `${appCredentialsStorageKey(appId, chainId)}:epoch`) ??
    ""
  );
}

/**
 * How long a logout that holds the renewal lock waits for the `done` of the renewal that presented
 * its credential: the lock and the storage reach other tabs by separate paths.
 */
const CLEANUP_GRACE_MS = 1_000;

/**
 * Waits, holding the renewal lock, for the outcome of the cleanup `request` asked for: at once
 * when it is done, else for up to `CLEANUP_GRACE_MS` when another renewal presented the session's
 * credential, else `null`, for the logout to renew itself.
 */
async function cleanupOutcome(
  appId: string,
  chainId: number,
  request: CleanupRequest,
  refreshToken: string,
): Promise<"ok" | "failed" | null> {
  const seen = () => {
    const now = readCleanupRequest(appId, chainId);
    return now?.id === request.id ? (now.done ?? null) : null;
  };
  const marker = `${appCredentialsStorageKey(appId, chainId)}:presented`;
  if (
    seen() ||
    readStoredValue(resolveLocalStorage(), marker) !== (await fingerprintOf(refreshToken))
  )
    return seen();
  return await new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("storage", onStorage);
      resolve(seen());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === cleanupRequestKey(appId, chainId) && seen()) finish();
    };
    window.addEventListener("storage", onStorage);
    const timer = setTimeout(finish, CLEANUP_GRACE_MS);
    if (seen()) finish();
  });
}

/**
 * Does the remote cleanup a logout asked for while this renewal was out, when the request names
 * this renewal's session; otherwise revokes the rotated credential nothing will present.
 */
async function cleanUpAfterRenewal(params: {
  appId: string;
  chainId: number;
  publicApiUrl: string;
  session: FluentAppCredentials;
  epoch: string;
  pair: Awaited<ReturnType<typeof refreshAuthToken>>;
}): Promise<void> {
  const { appId, chainId, publicApiUrl, session, epoch, pair } = params;
  const request = readCleanupRequest(appId, chainId);
  const ours =
    request !== null &&
    request.done === undefined &&
    request.account === session.account &&
    request.pubkey === session.pubkey.toLowerCase() &&
    request.epoch === epoch &&
    request.presented === (await fingerprintOf(session.refreshToken));
  if (!ours || !request) {
    if (pair.refresh) await revokeAbandoned(publicApiUrl, pair.refresh.refreshToken);
    return;
  }
  let done: "ok" | "failed" = "ok";
  try {
    await deleteSessionGrant({
      publicApiUrl,
      authToken: pair.token,
      chainId,
      pubkey: request.pubkey,
    });
  } catch (error) {
    done = "failed";
    debugWarn("[fluent widget] deleting the known grant of a logged-out session failed", error);
  }
  try {
    await revokeAuthToken({
      publicApiUrl,
      refreshToken: pair.refresh?.refreshToken ?? session.refreshToken,
    });
  } catch (error) {
    done = "failed";
    debugWarn("[fluent widget] revoking a logged-out session failed", error);
  }
  if (readCleanupRequest(appId, chainId)?.id === request.id) {
    writeStoredValue(
      resolveLocalStorage(),
      cleanupRequestKey(appId, chainId),
      JSON.stringify({ ...request, done }),
    );
  }
}

/** The session a Wallet login opened: its account, its session key and the epoch it started. */
export type FluentOpenedSession = { account: `0x${string}`; pubkey: string; epoch: string };

/** Login completions in flight on this page, by code: two widget instances redeem once. */
const completions = new Map<string, Promise<FluentOpenedSession>>();

/**
 * Redeems a consumed Wallet login callback and opens the App's session on `chainId`: the Service
 * session's credentials, bound to the session key the callback's attempt stored, or to a new one
 * when that key is gone or unusable, never to the key of another session. The session it opens
 * replaces the one held before, whose refresh credential is then revoked. Concurrent calls for
 * one code share one redemption.
 *
 * A callback whose attempt started before the App's session last ended, by a logout in any tab,
 * redeems nothing. It resolves with the session it opened, which another tab may have replaced
 * since. A redemption answered after a logout or another completed login opens nothing,
 * and the refresh credential it returned is revoked: one on this page always, one in another tab
 * once this page's `localStorage` shows it. When `localStorage` does not keep the new credentials,
 * the login opens nothing either and ends the session it would have replaced; both Service
 * sessions are revoked.
 *
 * @throws `FluentAuthError` the redemption answered with, `not_connected` when a logout or another
 * login overtook it, or `unsupported_host` when no session key or credentials can be kept or the
 * browser has no Web Locks; after a redemption, the Service session it opened is revoked.
 */
export function completeWalletLogin(params: {
  appId: string;
  chainId: number;
  publicApiUrl: string;
  callback: FluentWalletLoginCallback;
}): Promise<FluentOpenedSession> {
  const { appId, chainId, publicApiUrl, callback } = params;
  const running = completions.get(callback.code);
  if (running) return running;
  const completion = (async () => {
    const pending = sessionKeySlot(appId, chainId, callback.attemptId);
    if (callback.sessionEnd !== readSessionEnd(appId, chainId)) {
      // The logout deleted the attempt's key, unless the attempt stored it after the logout.
      await deleteSessionKeys(pending);
      throw new FluentAuthError(
        "not_connected",
        "A logout ended the App's session after this login started.",
      );
    }
    const epoch = sessionEpoch(appId, chainId);
    const redeemed = await redeemLoginCode({
      publicApiUrl,
      code: callback.code,
      codeVerifier: callback.verifier,
    });
    const overtaken = () =>
      new FluentAuthError(
        "not_connected",
        "A logout or another login overtook this login before it completed.",
      );
    const current = sessionKeySlot(appId, chainId);
    // Typed by a cast so the assignment inside the lock is not narrowed away.
    let replaced = null as FluentAppCredentials | null;
    try {
      return await withLock(`fluent:session-key:${appId}:${chainId}`, async () => {
        if (sessionEpoch(appId, chainId) !== epoch) throw overtaken();
        const stored = await loadSessionKey(pending);
        const key = stored
          ? await moveSessionKey(stored, pending, current, redeemed.account)
          : await createSessionKey(current, redeemed.account);
        if (!stored) await deleteSessionKeys(pending);
        // Only a session's end changes the epoch outside this lock, and its key removal may have
        // run before the write above.
        if (sessionEpoch(appId, chainId) !== epoch) {
          await deleteSessionKeys(current);
          throw overtaken();
        }
        replaced = readAppCredentials(appId, chainId);
        renewSessionEpoch(appId, chainId);
        const kept = writeAppCredentials(appId, chainId, {
          account: redeemed.account,
          token: redeemed.token,
          refreshToken: redeemed.refreshToken,
          pubkey: key.pubkey,
        });
        if (!kept) {
          // Storage still holds the replaced session, now beside the new account's key.
          clearAppCredentials(appId, chainId);
          await deleteSessionKeys(current);
          throw new FluentAuthError(
            "unsupported_host",
            "This browser's storage did not keep the App's credentials, so the login opened no session.",
          );
        }
        // The replaced session's key is gone, so a Session grant kept for it is of no use.
        if (replaced) forgetKnownSessionGrant(appId, replaced.account, chainId);
        return {
          account: redeemed.account,
          pubkey: key.pubkey.toLowerCase(),
          epoch: sessionEpoch(appId, chainId),
        };
      });
    } catch (error) {
      await revokeAbandoned(publicApiUrl, redeemed.refreshToken);
      throw error;
    } finally {
      if (replaced) await revokeAbandoned(publicApiUrl, replaced.refreshToken);
    }
  })();
  completions.set(callback.code, completion);
  return completion;
}

/**
 * Keeps the restored session's session key usable: a key that is missing, unusable, or bound to
 * another account or public key is replaced by a new one, and the session is bound to it. No
 * request names the old key. A browser that cannot keep the new key leaves the session as it is.
 */
export async function ensureSessionKey(appId: string, chainId: number): Promise<void> {
  const current = sessionKeySlot(appId, chainId);
  try {
    await withLock(`fluent:session-key:${appId}:${chainId}`, async () => {
      const epoch = sessionEpoch(appId, chainId);
      const credentials = readAppCredentials(appId, chainId);
      if (!credentials) return;
      const stored = await loadSessionKey(current);
      if (
        stored?.pubkey === credentials.pubkey &&
        stored.account?.toLowerCase() === credentials.account.toLowerCase()
      ) {
        return;
      }
      const replacement = await createSessionKey(current, credentials.account);
      const now = readAppCredentials(appId, chainId);
      if (sessionEpoch(appId, chainId) !== epoch || !now) {
        // The session ended meanwhile, and the logout's removal may have run before this write.
        if (!now) await deleteSessionKeys(current);
        return;
      }
      writeAppCredentials(appId, chainId, { ...now, pubkey: replacement.pubkey });
    });
  } catch (error) {
    debugWarn("[fluent widget] the session key could not be replaced", error);
  }
}

/**
 * Keeps the Session grant `grant`, recovered for the session's current key, only while `holds`
 * resolves `true`. Both run under the lock `adoptSessionKey` takes, so a recovery for the key a
 * consent is replacing cannot overwrite the grant that consent keeps for the new key. Resolves
 * with whether the grant was kept.
 */
export async function keepRecoveredSessionGrant(params: {
  appId: string;
  chainId: number;
  grant: SessionGrant;
  holds: () => Promise<boolean>;
}): Promise<boolean> {
  const { appId, chainId, grant, holds } = params;
  return await withLock(
    `fluent:session-key:${appId}:${chainId}`,
    async () => (await holds()) && storeSessionGrant(grant),
  );
}

/**
 * Makes the session key in the pending slot `pending` the session's current key, as the key the
 * Session grant `grant` was given to: keeps the grant, moves the key into the current slot in
 * place of the old key, which is deleted in the same IndexedDB transaction, and binds the stored
 * session to it. Adopts nothing and resolves `false` unless the session is still the one of
 * `epoch`, of the grant's account and of the session key `replaces`, and the pending key is held;
 * the caller removes the pending key then. A logout that runs meanwhile still removes every key.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when storage does not keep the grant,
 * the key or the session; the grant is not kept then, and the stored session still names the old
 * key, which may be gone.
 */
export async function adoptSessionKey(params: {
  appId: string;
  chainId: number;
  epoch: string;
  replaces: string;
  pending: string;
  grant: SessionGrant;
}): Promise<boolean> {
  const { appId, chainId, epoch, replaces, pending, grant } = params;
  const current = sessionKeySlot(appId, chainId);
  return await withLock(`fluent:session-key:${appId}:${chainId}`, async () => {
    const credentials = readAppCredentials(appId, chainId);
    if (
      !credentials ||
      sessionEpoch(appId, chainId) !== epoch ||
      credentials.account.toLowerCase() !== grant.account.toLowerCase() ||
      credentials.pubkey.toLowerCase() !== replaces.toLowerCase()
    ) {
      return false;
    }
    const key = await loadSessionKey(pending);
    if (!key) return false;
    // Kept first: storage that refuses the grant leaves the old key and session as they were.
    if (!storeSessionGrant(grant)) {
      throw new FluentAuthError(
        "unsupported_host",
        "This browser cannot keep the Session grant: localStorage refuses the write.",
      );
    }
    try {
      await moveSessionKey(key, pending, current, credentials.account);
    } catch (error) {
      forgetKnownSessionGrant(appId, credentials.account, chainId);
      throw error;
    }
    const now = readAppCredentials(appId, chainId);
    if (sessionEpoch(appId, chainId) !== epoch || !now) {
      // The session ended meanwhile, and the logout's removal may have run before the move.
      forgetKnownSessionGrant(appId, credentials.account, chainId);
      if (!now) await deleteSessionKeys(current);
      return false;
    }
    if (!writeAppCredentials(appId, chainId, { ...now, pubkey: key.pubkey })) {
      forgetKnownSessionGrant(appId, credentials.account, chainId);
      throw new FluentAuthError(
        "unsupported_host",
        "This browser's storage did not keep the App's session with its new session key.",
      );
    }
    return true;
  });
}

/**
 * Returns an Auth token of the App's session: the stored one while it is usable, else one
 * renewal at `POST /auth/refresh`, shared by every caller on the page and in the origin's other
 * tabs through one Web Lock, which presents each refresh credential at most once. Its answer is
 * stored under the lock that every write of the session's key takes, keeping the key a login, a
 * repair or a consent stored meanwhile in any tab. A renewal whose answer arrives for a session
 * that has since ended or changed is neither returned nor stored; when that session's logout asked
 * for its remote cleanup, the renewal does it with the answer.
 *
 * A `401` ends the session in this browser, and so does an answer lost in transport, after which
 * the refresh credential may already be spent and is never presented again; a `403`, `429` or
 * `5xx` keeps it for the next call.
 *
 * @throws `FluentAuthError` with `code` `not_connected` when the App has no session in this
 * browser, it ended while the renewal was out, or its refresh credential was already presented,
 * `request_failed` when the renewal did not reach
 * the service or its answer was lost, `unsupported_host` when the browser has no Web Locks or
 * `localStorage` does not keep the record of the presentation, before anything is sent, or the
 * renewed credentials, after which the session ends and the renewed one is revoked, or the code
 * the service refused the renewal with.
 */
export async function getAppAuthToken(params: {
  appId: string;
  chainId: number;
  publicApiUrl: string;
  renewalOffsetSeconds: number;
}): Promise<string> {
  const { appId, chainId, publicApiUrl, renewalOffsetSeconds } = params;
  const notConnected = () =>
    new FluentAuthError("not_connected", "Log in with the wallet first: the App has no session.");
  const held = readAppCredentials(appId, chainId);
  if (!held) throw notConnected();
  if (tokenUsable(held.token, renewalOffsetSeconds)) return held.token;
  return await withLock(`fluent:session-renewal:${appId}:${chainId}`, async () => {
    const current = readAppCredentials(appId, chainId);
    if (!current || current.account !== held.account) throw notConnected();
    // Another caller or tab renewed while this one waited for the lock.
    if (tokenUsable(current.token, renewalOffsetSeconds)) return current.token;
    if (current.refreshExpiresAt !== undefined && current.refreshExpiresAt * 1000 <= Date.now()) {
      await endLocalSession(appId, chainId);
      throw new FluentAuthError("not_connected", "The App's session has expired; log in again.");
    }
    const epoch = sharedEpoch(appId, chainId);
    const stillCurrent = () =>
      readAppCredentials(appId, chainId)?.refreshToken === current.refreshToken;
    let pair: Awaited<ReturnType<typeof refreshAuthToken>>;
    try {
      pair = await presentRefresh(appId, chainId, publicApiUrl, current.refreshToken, stillCurrent);
    } catch (error) {
      if (mayHaveSpent(error) && stillCurrent()) await endLocalSession(appId, chainId);
      throw error;
    }
    // Committed under the lock every tab's write of the session's key takes (a login, a key
    // repair, a consent's rotation), so neither write reverts the other: the session is checked
    // again and its latest credentials are merged inside it.
    const { refresh } = pair;
    const commit = await withLock(`fluent:session-key:${appId}:${chainId}`, async () => {
      if (!stillCurrent()) return "ended";
      if (!refresh) {
        // A renewal with no refresh credential leaves nothing to renew the next token with.
        clearAppCredentials(appId, chainId);
        return "cleared";
      }
      const latest = readAppCredentials(appId, chainId) ?? current;
      const kept = writeAppCredentials(appId, chainId, {
        ...latest,
        token: pair.token,
        refreshToken: refresh.refreshToken,
        refreshExpiresAt: refresh.refreshExpiresAt,
      });
      return kept ? "kept" : "refused";
    });
    if (commit === "ended") {
      await cleanUpAfterRenewal({ appId, chainId, publicApiUrl, session: current, epoch, pair });
      throw new FluentAuthError(
        "not_connected",
        "The App's session ended while its Auth token was renewed.",
      );
    }
    if (commit === "refused" && refresh) {
      // Storage still holds the spent credential: the session ends rather than present it again.
      await endLocalSession(appId, chainId);
      await revokeAbandoned(publicApiUrl, refresh.refreshToken);
      throw new FluentAuthError(
        "unsupported_host",
        "This browser's storage did not keep the renewed credentials, so the App's session ended.",
      );
    }
    return pair.token;
  });
}

/**
 * Ends the App's session on `chainId`: removes its credentials, its known grant record and its
 * session keys from this browser first, the credentials before the first await so no redemption
 * or renewal still out on this page can store them again. Then it asks the service to delete the known grant
 * of the current session key, with the session's Auth token, renewed once for that when it has
 * expired, and to revoke the refresh credential, in that order. With the token expired, the logout
 * first leaves a cleanup request and waits for the renewal lock: a renewal already out for the
 * session, on this page or in another tab, does both remote steps with its answer, and the logout
 * reports their outcome; with none, the logout renews under the lock itself. A credential such a
 * renewal presented whose answer no tab holds any more is never presented again, and the logout
 * fails. Every step runs whatever the one before it answered.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when storage would neither remove nor
 * overwrite the credentials, so a reload could read them again, did not record the session's end,
 * or IndexedDB did not commit the session keys' deletion, or when the browser has no Web Locks
 * for the renewal the grant's deletion needs; otherwise that of the first remote
 * step that failed, once the local cleanup is done: `not_connected` when the renewal that held the
 * session's credential left no Auth token.
 */
export async function endAppSession(params: {
  appId: string;
  publicApiUrl: string;
  renewalOffsetSeconds: number;
  chainId: number;
}): Promise<void> {
  const { appId, publicApiUrl, renewalOffsetSeconds, chainId } = params;
  const held = readAppCredentials(appId, chainId);
  const grant = held ? readKnownSessionGrant(appId, held.account, chainId) : null;
  const grantPubkey = grant && grant.pubkey === held?.pubkey.toLowerCase() ? grant.pubkey : null;
  let authToken = held && tokenUsable(held.token, renewalOffsetSeconds) ? held.token : null;
  const storage = resolveLocalStorage();
  // Left before the first await, so a renewal already out for this session finds it on its answer.
  const request: CleanupRequest | null =
    held && grantPubkey && !authToken
      ? {
          id: crypto.randomUUID(),
          account: held.account,
          pubkey: grantPubkey,
          epoch: sharedEpoch(appId, chainId),
          presented: readStoredValue(
            storage,
            `${appCredentialsStorageKey(appId, chainId)}:presented`,
          ),
        }
      : null;
  if (request)
    writeStoredValue(storage, cleanupRequestKey(appId, chainId), JSON.stringify(request));
  else removeStoredValue(storage, cleanupRequestKey(appId, chainId));
  if (held) forgetKnownSessionGrant(appId, held.account, chainId);
  // The remote steps run even when storage kept the credentials or a key; the logout still rejects.
  let failure: unknown = (await endLocalSession(appId, chainId))
    ? null
    : new FluentAuthError(
        "unsupported_host",
        "This browser's storage kept the App's credentials or its session key, or did not record the session's end.",
      );
  let refreshToken = held?.refreshToken;
  if (held && request) {
    try {
      const outcome = await withLock(`fluent:session-renewal:${appId}:${chainId}`, async () => {
        const done = await cleanupOutcome(appId, chainId, request, held.refreshToken);
        // Renewed for the deletion alone: the answer is never stored, and its rotated refresh
        // credential is the one revoked below.
        return done ?? (await presentRefresh(appId, chainId, publicApiUrl, held.refreshToken));
      });
      if (typeof outcome === "string") {
        // The renewal that held the answer deleted the grant and revoked the credential.
        refreshToken = undefined;
        if (outcome === "failed") {
          failure = new FluentAuthError(
            "request_failed",
            "The known grant's deletion or the session's revocation failed in the renewing tab.",
          );
        }
      } else {
        authToken = outcome.token;
        if (outcome.refresh) refreshToken = outcome.refresh.refreshToken;
      }
    } catch (error) {
      failure = error;
    } finally {
      if (readCleanupRequest(appId, chainId)?.id === request.id) {
        removeStoredValue(storage, cleanupRequestKey(appId, chainId));
      }
    }
  }
  if (grantPubkey && authToken) {
    try {
      await deleteSessionGrant({ publicApiUrl, authToken, chainId, pubkey: grantPubkey });
    } catch (error) {
      failure ??= error;
    }
  }
  if (refreshToken) {
    try {
      await revokeAuthToken({ publicApiUrl, refreshToken });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) {
    throw failure instanceof FluentAuthError
      ? failure
      : new FluentAuthError("request_failed", String(failure));
  }
}
