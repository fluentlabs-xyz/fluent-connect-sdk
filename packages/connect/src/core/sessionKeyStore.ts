import { FluentAuthError } from "./authToken";

/**
 * A session key in this browser: a non-extractable ECDSA P-256 pair kept in the App origin's
 * IndexedDB as `CryptoKey` values, which the browser stores by structured clone without ever
 * handing the private key to a script.
 *
 * Each key sits in a slot named by its App and chain (`sessionKeySlot`): the current key of the
 * App's session, bound to its `account`, or the pending key of one login attempt or one consent
 * request, so a login or a consent that starts never replaces the key of the session still in use. A write counts only once its
 * transaction has completed: a request that succeeded inside a transaction that then aborted
 * persisted nothing.
 */
export type FluentSessionKey = {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  /** The public key as the uncompressed point, `0x04…`, 65 bytes. */
  pubkey: `0x${string}`;
  /** The App account the key is bound to; absent on a pending key. */
  account?: string;
};

/**
 * Returns the slot of the App's current session key on `chainId`, or with `attemptId` the slot
 * of that login attempt's or consent request's pending key. Every slot of one App and chain shares one prefix.
 */
export function sessionKeySlot(appId: string, chainId: number, attemptId?: string): string {
  return `${appId}/${chainId}/${attemptId === undefined ? "current" : `pending/${attemptId}`}`;
}

const DATABASE = "fluent-connect-session-keys";
const STORE = "keys";
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGNATURE = { name: "ECDSA", hash: "SHA-256" } as const;

function unsupported(reason: unknown): FluentAuthError {
  const detail = reason instanceof Error ? reason.message : String(reason);
  return new FluentAuthError(
    "unsupported_host",
    `This browser cannot keep a session key in IndexedDB: ${detail}`,
  );
}

/** Opens the database; rejects when the browser refuses IndexedDB or has none. */
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      // Reading the property throws where the browser blocks site data.
      const factory = globalThis.indexedDB;
      if (!factory) throw new Error("IndexedDB is not available");
      request = factory.open(DATABASE, 1);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB open was blocked"));
  });
}

/**
 * Runs `work` in one transaction and settles once the transaction has completed: a request that
 * succeeded and a transaction that aborted after it is a failure, which is the point.
 */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  const db = await openDatabase();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result: T | undefined;
      const request = work(transaction.objectStore(STORE));
      if (request) request.onsuccess = () => (result = request.result);
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("The IndexedDB transaction was aborted"));
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("The IndexedDB transaction failed"));
    });
  } finally {
    db.close();
  }
}

/**
 * Reports whether this browser keeps IndexedDB writes: one write and its removal in a single
 * read-write transaction that has to complete. Leaves nothing behind.
 */
export async function probeSessionKeyStorage(): Promise<boolean> {
  try {
    const probe = `probe:${crypto.randomUUID()}`;
    await transact("readwrite", (store) => {
      store.put(true, probe);
      return store.delete(probe);
    });
    return true;
  } catch {
    return false;
  }
}

/** Returns `key` as the uncompressed point the service names a session key by. */
async function exportPubkey(key: CryptoKey): Promise<`0x${string}`> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return `0x${Array.from(raw, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Reports whether `key` is an ECDSA P-256 key of `type` that allows `usage`. */
function isP256(key: unknown, type: KeyType, usage: KeyUsage): key is CryptoKey {
  return (
    key instanceof CryptoKey &&
    key.type === type &&
    key.algorithm.name === ALGORITHM.name &&
    (key.algorithm as EcKeyAlgorithm).namedCurve === ALGORITHM.namedCurve &&
    key.usages.includes(usage)
  );
}

/**
 * Narrows a stored value to a session key, or `null` unless it is one in full: a non-extractable
 * P-256 private key, a P-256 public key whose point is the recorded `pubkey`, and a pair that
 * signs and verifies. A value another script stored, or a key the browser can no longer use, is
 * not one.
 */
async function readRecord(value: unknown): Promise<FluentSessionKey | null> {
  if (typeof value !== "object" || value === null) return null;
  const { privateKey, publicKey, pubkey, account } = value as Record<string, unknown>;
  if (!isP256(privateKey, "private", "sign") || privateKey.extractable) return null;
  if (!isP256(publicKey, "public", "verify") || typeof pubkey !== "string") return null;
  if (account !== undefined && typeof account !== "string") return null;
  try {
    if ((await exportPubkey(publicKey)) !== pubkey) return null;
    const data = crypto.getRandomValues(new Uint8Array(32));
    const signature = await crypto.subtle.sign(SIGNATURE, privateKey, data);
    if (!(await crypto.subtle.verify(SIGNATURE, publicKey, signature, data))) return null;
  } catch {
    return null;
  }
  return {
    privateKey,
    publicKey,
    pubkey: pubkey as `0x${string}`,
    ...(account === undefined ? {} : { account }),
  };
}

/** Returns the usable session key in `slot`, or `null` when there is none (`readRecord`). */
export async function loadSessionKey(slot: string): Promise<FluentSessionKey | null> {
  try {
    return await readRecord(await transact<unknown>("readonly", (store) => store.get(slot)));
  } catch {
    return null;
  }
}

/** Writes `record` to `slot` and removes `consumed`, in one transaction that has to complete. */
async function putSessionKey(
  slot: string,
  record: FluentSessionKey,
  consumed?: string,
): Promise<FluentSessionKey> {
  try {
    await transact("readwrite", (store) => {
      if (consumed !== undefined) store.delete(consumed);
      return store.put(record, slot);
    });
  } catch (error) {
    throw unsupported(error);
  }
  return record;
}

/**
 * Binds `key` to `account` in `slot`, replacing what the slot held, and removes the key from
 * `from`, the slot it was read from, in the same transaction.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when the write does not commit.
 */
export async function moveSessionKey(
  key: FluentSessionKey,
  from: string,
  slot: string,
  account: string,
): Promise<FluentSessionKey> {
  return await putSessionKey(slot, { ...key, account }, from);
}

/**
 * Generates a new session key and stores it in `slot`, bound to `account` when given, in place of
 * what the slot held; resolves once the write has committed.
 *
 * @throws `FluentAuthError` with `code` `unsupported_host` when the browser cannot generate the
 * key or does not commit the write.
 */
export async function createSessionKey(slot: string, account?: string): Promise<FluentSessionKey> {
  let pair: CryptoKeyPair;
  let pubkey: `0x${string}`;
  try {
    pair = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"]);
    pubkey = await exportPubkey(pair.publicKey);
  } catch (error) {
    throw unsupported(error);
  }
  return await putSessionKey(slot, {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    pubkey,
    ...(account === undefined ? {} : { account }),
  });
}

/**
 * Removes the session key in `slot`, or every session key of the App on the chain, current and
 * pending, and reports whether the removal committed.
 */
export async function deleteSessionKeys(
  slot: string | { appId: string; chainId: number },
): Promise<boolean> {
  try {
    const query =
      typeof slot === "string"
        ? slot
        : IDBKeyRange.bound(
            `${slot.appId}/${slot.chainId}/`,
            `${slot.appId}/${slot.chainId}/\uffff`,
          );
    await transact("readwrite", (store) => store.delete(query));
    return true;
  } catch {
    return false;
  }
}
