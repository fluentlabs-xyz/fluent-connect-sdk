import { readStoredValue, removeStoredValue, resolveLocalStorage } from "./browserStorage";

/**
 * Prefix of the key a known session grant is kept under, followed by
 * `<appId>:<account, lowercase>:<chainId>`, holding `{ "chainId": <chainId>, "pubkey": "0x04…" }`:
 * the session key a Session grant of that App account on that chain was given to, and beside it,
 * as `grant`, the verified grant itself (`storeSessionGrant`). A logout deletes the grant at the
 * service when it names the current session key, and removing the record drops both.
 */
export const FLUENT_SESSION_GRANT_STORAGE_PREFIX = "fluent:session-grant:v1";

/** A session grant this browser knows of: the chain and the session key it was granted to. */
export type FluentKnownSessionGrant = { chainId: number; pubkey: string };

/** Returns the storage key of the known grant of one App account on one chain. */
export function sessionGrantStorageKey(appId: string, account: string, chainId: number): string {
  return `${FLUENT_SESSION_GRANT_STORAGE_PREFIX}:${appId}:${account.toLowerCase()}:${chainId}`;
}

/**
 * Returns the known grant of the App account on `chainId`, or `null` when none is stored or the
 * record does not read as one: a record for another chain, or with no `0x` public key.
 */
export function readKnownSessionGrant(
  appId: string,
  account: string,
  chainId: number,
): FluentKnownSessionGrant | null {
  const raw = readStoredValue(
    resolveLocalStorage(),
    sessionGrantStorageKey(appId, account, chainId),
  );
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { chainId: storedChainId, pubkey } = value as Record<string, unknown>;
    if (storedChainId !== chainId || typeof pubkey !== "string" || !/^0x[0-9a-f]+$/i.test(pubkey))
      return null;
    return { chainId, pubkey: pubkey.toLowerCase() };
  } catch {
    return null;
  }
}

/** Removes the known grant record of the App account on `chainId`; best effort. */
export function forgetKnownSessionGrant(appId: string, account: string, chainId: number): void {
  removeStoredValue(resolveLocalStorage(), sessionGrantStorageKey(appId, account, chainId));
}
