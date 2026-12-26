import { requestSessionGrant } from "./authToken";
import { readStoredValue, resolveLocalStorage, writeStoredValue } from "./browserStorage";
import { readKnownSessionGrant, sessionGrantStorageKey } from "./sessionGrantCleanup";
import type { SessionGrant } from "./sessionGrantPolicy";

/** The twelve fields of a Session grant, without the lifecycle the service reports beside them. */
const GRANT_FIELDS = [
  "app_id",
  "app_origin",
  "chain_id",
  "account",
  "session_pubkey",
  "revision",
  "policy",
  "permission_id",
  "enable_signature",
  "init_code",
  "action",
  "validity",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The session public key a grant names, `0x04 || x || y`, lowercase. */
const pubkeyOf = (grant: SessionGrant) =>
  `0x04${grant.session_pubkey.x.slice(2)}${grant.session_pubkey.y.slice(2)}`.toLowerCase();

/** The lifecycle fields `GET /me/grant` answers beside the grant's own. */
const KNOWN_FIELDS = new Set<string>([
  ...GRANT_FIELDS,
  "grant_id",
  "status",
  "end_reason",
  "usable",
  "unusable_reason",
  "expires_at",
  "remaining",
]);

/**
 * Reads the Session grant of the session key `pubkey` on `chainId` from `GET /me/grant` with the
 * App's Auth token, and returns its twelve fields while the service reports it live and usable,
 * else `null`: absent, ended, expired, unusable in its App, or answered with a field neither the
 * grant nor its lifecycle names. The fields are not verified here;
 * `verifySessionGrant` decides whether the page keeps them.
 *
 * @throws `FluentAuthError` with `code` `request_failed` when the request does not reach the
 * service, or the code the service refused it with.
 */
export async function fetchSessionGrant(params: {
  publicApiUrl: string;
  authToken: string;
  chainId: number;
  pubkey: string;
}): Promise<Record<string, unknown> | null> {
  const answer = await requestSessionGrant(params);
  if (!isRecord(answer) || answer.status !== "live" || answer.usable !== true) return null;
  // An answer with a field neither the grant nor its lifecycle names is not the A.5 grant.
  if (Object.keys(answer).some((field) => !KNOWN_FIELDS.has(field))) return null;
  return Object.fromEntries(
    GRANT_FIELDS.filter((field) => field in answer).map((field) => [field, answer[field]]),
  );
}

/** Same-page listeners by grant record key: a `storage` event reaches only the other tabs. */
const listeners = new Map<string, Set<() => void>>();

/**
 * Calls `listener` whenever this page or another tab of the origin writes the grant record of the
 * App account on `chainId`; returns the unsubscribe.
 */
export function subscribeSessionGrant(
  appId: string,
  account: string,
  chainId: number,
  listener: () => void,
): () => void {
  const key = sessionGrantStorageKey(appId, account, chainId);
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
 * Keeps a verified Session grant in the known grant record of its App account on its chain,
 * which a logout reads to delete the grant at the service, and returns whether storage accepted
 * the write; after `false` no grant is kept for its key.
 */
export function storeSessionGrant(grant: SessionGrant): boolean {
  const key = sessionGrantStorageKey(grant.app_id, grant.account, grant.chain_id);
  const kept = writeStoredValue(
    resolveLocalStorage(),
    key,
    JSON.stringify({ chainId: grant.chain_id, pubkey: pubkeyOf(grant), grant }),
  );
  if (kept) for (const listener of listeners.get(key) ?? []) listener();
  return kept;
}

/**
 * Returns the Session grant kept for the session key `pubkey` of the App account on `chainId`,
 * while it is valid at `now` (Unix seconds), or `null`: none kept, a grant of another key, App or
 * account, one past its end, or storage that refuses the read.
 */
export function readSessionGrant(params: {
  appId: string;
  account: string;
  chainId: number;
  pubkey: string;
  now: number;
}): SessionGrant | null {
  const { appId, account, chainId, pubkey, now } = params;
  const known = readKnownSessionGrant(appId, account, chainId);
  if (!known || known.pubkey !== pubkey.toLowerCase()) return null;
  const raw = readStoredValue(
    resolveLocalStorage(),
    sessionGrantStorageKey(appId, account, chainId),
  );
  try {
    const record: unknown = JSON.parse(raw ?? "null");
    if (!isRecord(record) || !isRecord(record.grant)) return null;
    // Written by `storeSessionGrant` after `verifySessionGrant`; the binding is checked again.
    const grant = record.grant as SessionGrant;
    const validity: Record<string, unknown> = isRecord(grant.validity) ? grant.validity : {};
    const validAfter = validity.valid_after;
    const validUntil = validity.valid_until;
    if (
      grant.app_id !== appId ||
      grant.chain_id !== chainId ||
      typeof grant.account !== "string" ||
      grant.account.toLowerCase() !== account.toLowerCase() ||
      !isRecord(grant.session_pubkey) ||
      pubkeyOf(grant) !== known.pubkey ||
      typeof validAfter !== "number" ||
      typeof validUntil !== "number" ||
      now < validAfter ||
      now >= validUntil
    ) {
      return null;
    }
    return grant;
  } catch {
    return null;
  }
}
