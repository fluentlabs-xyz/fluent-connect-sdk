/**
 * The session key scenarios, run in real Chromium by `sessionKeys.runner.mjs`, which loads this
 * module, checks it registers exactly the scenarios its manifest names, and hands each one an
 * `Env`. It is not a Vitest file: the runner is its only entry.
 *
 * Every scenario enters through the App page (`sessionKeysHarness.tsx`, the built package entry)
 * and the public render context, and observes only what a browser shows from outside the SDK:
 * the navigations and requests that left the page, what the public calls returned, and what the
 * origin's IndexedDB and Web Storage hold. The keys are found by walking every database and
 * store for `CryptoKey` values, so no storage layout is assumed.
 *
 * The behaviour these scenarios hold the opt-in to (`sessionKeys: true`):
 * - a login with X, Google or email navigates to `walletLoginUrl` with exactly `app_id`,
 *   `method` (`x`, `google` or `email`), the configured `redirect_uri`, a fresh `state` and an
 *   S256 `code_challenge` (an optional `code_challenge_method=S256` is accepted); the state and
 *   verifier stay in `sessionStorage`;
 * - the callback is redeemed once, at `POST /auth/token` with `{ code, code_verifier }`, only in
 *   the tab and for the App that started it, within 600000 ms, on the exact `redirectUri` path;
 *   the consumed `code` and `state` leave the URL and everything else in it stays;
 * - a connected context holds one durable, non-extractable ECDSA P-256 key in IndexedDB; a
 *   missing or unusable key is replaced by a new one for the same context, never shared across
 *   Apps, and dropped at logout with the App's credentials;
 * - renewal is `POST /auth/refresh` from the App's origin, once across callers and tabs, with no
 *   wallet navigation, and no automatic replay after a lost response;
 * - logout revokes the refresh credential, and for a known grant of the same context, stored
 *   by the cleanup seam as `localStorage["fluent:session-grant:v1:<appId>:<account>:<chainId>"]`
 *   = `{ "chainId": <chainId>, "pubkey": "0x<uncompressed P-256 point>" }`, first calls
 *   `DELETE /me/grant?chain_id=<chainId>&pubkey=<pubkey>` with the Auth token; a remote failure
 *   rejects `disconnect()` after the local cleanup is complete;
 * - execution rejects with `FluentAuthError` `consent_required`, before any Review, Privy, ZeroDev
 *   or wallet window, and a signature opens the wallet's `/review` window, whose close rejects with
 *   `user_rejected`; a host without durable key storage gets `unsupported_host` instead.
 */

/** A browser page, context and request as Playwright 1.65.1 hands them to the runner. */
type Page = {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  url(): string;
  close(): Promise<void>;
  evaluate<R, A = unknown>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  waitForFunction(fn: string, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  waitForEvent(
    event: "framenavigated",
    options: { predicate: (frame: { url(): string }) => boolean; timeout: number },
  ): Promise<unknown>;
  waitForLoadState(state?: string): Promise<void>;
  addInitScript(fn: (arg: unknown) => void, arg?: unknown): Promise<void>;
  route(
    url: string,
    handler: (route: { fulfill(response: object): Promise<void> }) => void,
  ): Promise<void>;
  mainFrame(): unknown;
  getByRole(
    role: string,
    options: { name: string; exact?: boolean },
  ): {
    click(options: { timeout: number }): Promise<void>;
  };
};
type Context = {
  newPage(): Promise<Page>;
  pages(): Page[];
  close(): Promise<void>;
  clock: {
    install(options: { time: number }): Promise<void>;
    setSystemTime(time: number): Promise<void>;
  };
};
type ServiceEntry = {
  route: string;
  url: string;
  origin: string | null;
  authorization: string | null;
  body: unknown;
};
type Family = {
  appId: string;
  account: string;
  current: string;
  spent: string[];
  tokens: string[];
  revoked: boolean;
};
type Env = {
  baseUrl: string;
  service: {
    log: ServiceEntry[];
    families: Family[];
    reuses: number;
    tokenTtlSeconds: number;
    accounts: string[];
    tokenPlan: Array<{ status: number; code: string }>;
    refreshPlan: Array<{ status: number; code: string } | "hold" | "lose">;
    revokePlan: Array<{ status: number; code: string }>;
    settings: { quickSign: boolean } | null;
    grantPlan: Array<{ status: number; code: string }>;
    codes: Map<string, { challenge: string; expired: boolean }>;
    requests(route: string): ServiceEntry[];
    release(): void;
    issuedSecrets(): string[];
  };
  wallet: {
    visits: Array<{ query: Record<string, string>; keys: string[]; code: string | null }>;
    plan: Array<"redirect" | "hold" | "fragment">;
    reviewVisits: string[];
  };
  external: Array<{ url: string; method: string; body: string }>;
  registerRedirect(appId: string, redirectUri: string): void;
  newContext(options?: { storageFault?: string }): Promise<Context>;
  persistentContext(
    dir?: string,
    options?: { storageFault?: string },
  ): Promise<{ context: Context; dir: string }>;
  skip(reason: string): never;
};
type Settled = {
  ok: boolean;
  pending?: boolean;
  value?: unknown;
  name?: string;
  code?: unknown;
  message?: string;
};
type KeyRecord = {
  db: string;
  store: string;
  cryptoKeys: Array<{
    type: string;
    algorithm: string;
    namedCurve: string | null;
    extractable: boolean;
    usages: string[];
  }>;
  privateFound: boolean;
  privateExtractable: boolean | null;
  exportRejected: boolean | null;
  pubHex: string | null;
  usable: boolean;
};

const APP_A = `app_${"a".repeat(32)}`;
const APP_B = `app_${"b".repeat(32)}`;
const CHAIN_ID = 20994;
const WALLET_LOGIN_URL = "https://wallet.fixture.test/login";
/** A Privy client of the valid shape; the opt-in never needs it, the default mode does. */
const LEGACY_CLIENT = "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1";
const METHOD_LABELS = {
  x: "Continue with X",
  google: "Continue with Google",
  email: "Continue with email",
};

class Expectation extends Error {}

function fail(expectation: string, detail?: unknown): never {
  throw new Expectation(
    `SDK expectation not reached: ${expectation}${detail === undefined ? "" : ` (observed: ${JSON.stringify(detail)})`}`,
  );
}

function check(condition: unknown, expectation: string, detail?: unknown): void {
  if (!condition) fail(expectation, detail);
}

async function until(
  test: () => boolean,
  timeout: number,
  expectation: string,
  detail?: () => unknown,
) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!test()) fail(expectation, detail?.());
}

async function settleFor(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function optIn(env: Env, appId = APP_A, extra: Record<string, unknown> = {}) {
  return {
    config: {
      appId,
      network: "testnet",
      privyClientId: LEGACY_CLIENT,
      sessionKeys: true,
      redirectUri: `${env.baseUrl}/`,
      walletLoginUrl: WALLET_LOGIN_URL,
      disableAnalytics: true,
      reputationEnabled: false,
      ...extra,
    },
  };
}

function defaultMode(appId = APP_A) {
  return {
    config: {
      appId,
      network: "testnet",
      privyClientId: LEGACY_CLIENT,
      disableAnalytics: true,
      reputationEnabled: false,
    },
  };
}

function registerApps(env: Env) {
  env.registerRedirect(APP_A, `${env.baseUrl}/`);
  env.registerRedirect(APP_B, `${env.baseUrl}/`);
}

async function waitReady(page: Page) {
  try {
    await page.waitForFunction("window.__harness && window.__harness.ready === true", undefined, {
      timeout: 30_000,
    });
  } catch {
    fail("the harness page renders the widget's render context", page.url());
  }
  const refused = await page.evaluate(() =>
    (window as never as { __harness: { renderError(): string | null } }).__harness.renderError(),
  );
  if (refused) fail("the widget accepts the opt-in config", refused);
}

/** Opens the App page with `harness` as its config, at `url` (the App's root by default). */
async function openApp(env: Env, context: Context, harness: object, url?: string): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript((config) => {
    (window as never as { __HARNESS__: unknown }).__HARNESS__ = config;
  }, harness);
  await page.goto(url ?? `${env.baseUrl}/`);
  await waitReady(page);
  return page;
}

async function call(page: Page, name: string): Promise<Settled> {
  return await page.evaluate(
    (fn) =>
      (window as never as { __harness: Record<string, () => Promise<Settled>> }).__harness[fn](),
    name,
  );
}

async function read<T>(page: Page, name: string): Promise<T> {
  return await page.evaluate(
    (fn) => (window as never as { __harness: Record<string, () => T> }).__harness[fn](),
    name,
  );
}

async function waitStatus(page: Page, status: string, expectation: string, timeout = 20_000) {
  try {
    await page.waitForFunction(
      `window.__harness && window.__harness.ready && window.__harness.status() === ${JSON.stringify(status)}`,
      undefined,
      { timeout },
    );
  } catch {
    const observed = await page
      .evaluate(() =>
        (window as never as { __harness?: { status(): unknown } }).__harness?.status(),
      )
      .catch(() => "no harness");
    fail(expectation, observed);
  }
}

/** Opens the connect dialog and picks `method`; the wallet visit it causes is awaited by callers. */
async function pickMethod(page: Page, method: keyof typeof METHOD_LABELS) {
  await read(page, "openConnect");
  try {
    await page
      .getByRole("button", { name: METHOD_LABELS[method], exact: true })
      .click({ timeout: 10_000 });
  } catch {
    fail(`the opt-in connect dialog offers an enabled "${METHOD_LABELS[method]}"`);
  }
}

/** Starts a login and waits for its wallet visit; returns the visit. */
async function startLogin(env: Env, page: Page, method: keyof typeof METHOD_LABELS = "x") {
  const before = env.wallet.visits.length;
  await pickMethod(page, method);
  await until(
    () => env.wallet.visits.length > before,
    10_000,
    `"${METHOD_LABELS[method]}" navigates to the configured walletLoginUrl`,
    () => env.external.slice(-3),
  );
  return env.wallet.visits[before];
}

/** A full login: the wallet redirects back and the widget connects. */
async function login(env: Env, page: Page, method: keyof typeof METHOD_LABELS = "x") {
  const navigated = page
    .waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame() && frame.url().startsWith(env.baseUrl),
      timeout: 20_000,
    })
    .catch(() => null);
  const visit = await startLogin(env, page, method);
  if (!(await navigated)) fail("the wallet's redirect returns the tab to the App");
  await waitReady(page);
  await waitStatus(
    page,
    "connected",
    "the callback connects the widget with the returned App account",
  );
  return visit;
}

/** Every IndexedDB record of the page's origin that holds a `CryptoKey`, with what it proves. */
async function scanKeys(page: Page): Promise<KeyRecord[]> {
  return await page.evaluate(async () => {
    const records: KeyRecord[] = [];
    const listing = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    for (const info of listing) {
      if (!info.name) continue;
      const name = info.name;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        for (const store of Array.from(db.objectStoreNames)) {
          const values = await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(store, "readonly").objectStore(store).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          for (const value of values) {
            const found: CryptoKey[] = [];
            const walk = (node: unknown, depth: number) => {
              if (!node || depth > 6) return;
              if (node instanceof CryptoKey) {
                found.push(node);
                return;
              }
              if (typeof node === "object") {
                for (const child of Object.values(node as Record<string, unknown>))
                  walk(child, depth + 1);
              }
            };
            walk(value, 0);
            if (!found.length) continue;
            const privateKey = found.find((key) => key.type === "private");
            const publicKey = found.find((key) => key.type === "public");
            let exportRejected: boolean | null = null;
            if (privateKey) {
              exportRejected = true;
              for (const format of ["pkcs8", "jwk"] as const) {
                try {
                  await crypto.subtle.exportKey(format, privateKey);
                  exportRejected = false;
                } catch {}
              }
            }
            let pubHex: string | null = null;
            if (publicKey) {
              try {
                const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
                pubHex = `0x${Array.from(raw, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
              } catch {}
            }
            let usable = false;
            if (privateKey && publicKey) {
              try {
                const data = new TextEncoder().encode("usable?");
                const algorithm = { name: "ECDSA", hash: "SHA-256" };
                const signature = await crypto.subtle.sign(algorithm, privateKey, data);
                usable = await crypto.subtle.verify(algorithm, publicKey, signature, data);
              } catch {}
            }
            records.push({
              db: name,
              store,
              cryptoKeys: found.map((key) => ({
                type: key.type,
                algorithm: key.algorithm.name,
                namedCurve: (key.algorithm as EcKeyAlgorithm).namedCurve ?? null,
                extractable: key.extractable,
                usages: [...key.usages],
              })),
              privateFound: Boolean(privateKey),
              privateExtractable: privateKey ? privateKey.extractable : null,
              exportRejected,
              pubHex,
              usable,
            });
          }
        }
      } finally {
        db.close();
      }
    }
    return records;
  });
}

/** Asserts the origin holds exactly one key record and that it is a durable usable key. */
function expectOneDurableKey(records: KeyRecord[], where: string): KeyRecord {
  check(records.length === 1, `${where}: IndexedDB holds exactly one session key record`, records);
  const [record] = records;
  const privateKey = record.cryptoKeys.find((key) => key.type === "private");
  check(
    privateKey && privateKey.algorithm === "ECDSA" && privateKey.namedCurve === "P-256",
    `${where}: the stored private key is ECDSA P-256`,
    record.cryptoKeys,
  );
  check(
    record.privateExtractable === false,
    `${where}: the stored private key is non-extractable`,
    record,
  );
  check(record.exportRejected === true, `${where}: exporting the private key fails`, record);
  check(record.usable, `${where}: the stored pair signs and verifies`, record);
  check(record.pubHex, `${where}: the stored record carries the public key`, record);
  return record;
}

/** Every string the origin's Web Storage and IndexedDB hold, for secret scans. */
async function storageText(page: Page): Promise<string> {
  return await page.evaluate(async () => {
    const parts: string[] = [];
    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? "";
        parts.push(key, storage.getItem(key) ?? "");
      }
    }
    try {
      const listing = await indexedDB.databases();
      for (const info of listing) {
        if (!info.name) continue;
        const name = info.name;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const store of Array.from(db.objectStoreNames)) {
          const values = await new Promise<unknown[]>((resolve) => {
            const request = db.transaction(store, "readonly").objectStore(store).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve([]);
          });
          parts.push(
            JSON.stringify(values, (_key, value) =>
              value instanceof CryptoKey ? "[CryptoKey]" : value,
            ),
          );
        }
        db.close();
      }
    } catch {}
    return parts.join("\n");
  });
}

/** Whether Web Storage holds private key material in a form a script could read. */
async function exposedPrivateKey(page: Page): Promise<boolean> {
  const text = await storageText(page);
  return /"d"\s*:\s*"/.test(text) || /PRIVATE KEY/.test(text) || /pkcs8/i.test(text);
}

function noSecrets(text: string, secrets: string[], expectation: string) {
  const leaked = secrets.filter((secret) => secret && text.includes(secret));
  check(
    leaked.length === 0,
    expectation,
    leaked.map((secret) => `${secret.slice(0, 12)}…`),
  );
}

/** Runs `step` on a blank page of the App's origin, with every other page of `context` closed. */
async function onBlankPage(env: Env, context: Context, step: (page: Page) => Promise<void>) {
  for (const open of context.pages()) await open.close();
  const page = await context.newPage();
  await page.route(`${env.baseUrl}/__blank`, (route) => {
    void route.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" });
  });
  await page.goto(`${env.baseUrl}/__blank`);
  await step(page);
  await page.close();
}

async function evictIndexedDb(page: Page) {
  await page.evaluate(async () => {
    const listing = await indexedDB.databases();
    for (const info of listing) {
      if (!info.name) continue;
      const name = info.name;
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error(`deleting ${name} was blocked`));
      });
    }
  });
}

/** Replaces every stored private key with a real HMAC key, which cannot sign as ECDSA. */
async function corruptPrivateKeys(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    let replaced = 0;
    const hmac = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
    const listing = await indexedDB.databases();
    for (const info of listing) {
      if (!info.name) continue;
      const name = info.name;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(store, "readwrite");
          const swap = (node: unknown, depth: number): unknown => {
            if (!node || depth > 6) return node;
            if (node instanceof CryptoKey) {
              if (node.type !== "private") return node;
              replaced += 1;
              return hmac;
            }
            if (typeof node === "object") {
              const copy: Record<string, unknown> = Array.isArray(node) ? ([] as never) : {};
              for (const [key, child] of Object.entries(node as Record<string, unknown>))
                copy[key] = swap(child, depth + 1);
              return copy;
            }
            return node;
          };
          const request = transaction.objectStore(store).openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            cursor.update(swap(cursor.value, 0));
            cursor.continue();
          };
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
      }
      db.close();
    }
    return replaced;
  });
}

function expectCode(result: Settled, codes: string[], expectation: string) {
  check(
    !result.ok &&
      !result.pending &&
      result.name === "FluentAuthError" &&
      codes.includes(String(result.code)),
    expectation,
    result,
  );
}

function latestFamily(env: Env, account?: string): Family {
  const family = [...env.service.families]
    .reverse()
    .find((candidate) => !account || candidate.account === account);
  if (!family) fail("POST /auth/token opened a credential family for the App");
  return family;
}

/** An Auth token that is already past its expiry, so the next use renews it. */
function expireIssuedTokens(env: Env) {
  env.service.tokenTtlSeconds = -60;
}

/** Requests that would sign, estimate, sponsor or send an operation, whoever they went to. */
const SEND_METHODS =
  /eth_sendRawTransaction|eth_sendTransaction|eth_sendUserOperation|eth_estimateUserOperationGas|eth_estimateGas|zd_sponsorUserOperation|pm_sponsorUserOperation|pm_getPaymasterData/;
const sendAttempts = (env: Env) =>
  env.external.filter(
    (entry) =>
      SEND_METHODS.test(entry.body) || /zerodev|bundler|paymaster|sponsor/i.test(entry.url),
  );

const privyRequests = (env: Env) => env.external.filter((entry) => /privy/i.test(entry.url));

export const SCENARIOS: Record<string, (env: Env) => Promise<void>> = {
  async "persistent-reload-keeps-key"(env) {
    registerApps(env);
    const { context } = await env.persistentContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    await page.reload();
    await waitReady(page);
    await waitStatus(page, "connected", "a reload restores the connected App account");
    const again = expectOneDurableKey(await scanKeys(page), "after reload");
    check(again.pubHex === first.pubHex, "a reload keeps the same session key", [
      first.pubHex,
      again.pubHex,
    ]);
  },

  async "process-restart-keeps-key"(env) {
    registerApps(env);
    const { context, dir } = await env.persistentContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    await context.close();
    const { context: reopened } = await env.persistentContext(dir);
    const restored = await openApp(env, reopened, optIn(env));
    await waitStatus(
      restored,
      "connected",
      "a restarted browser restores the connected App account",
    );
    const again = expectOneDurableKey(await scanKeys(restored), "after a browser restart");
    check(again.pubHex === first.pubHex, "a browser restart keeps the same session key", [
      first.pubHex,
      again.pubHex,
    ]);
    await reopened.close();
  },

  async "transaction-abort-is-not-persistence"(env) {
    await storageFaultRefusal(env, "abortAfterRequest", ["unsupported_host", "consent_required"]);
  },

  async "transaction-failure-is-not-persistence"(env) {
    await storageFaultRefusal(env, "failTransaction", ["unsupported_host", "consent_required"]);
  },

  async "storage-refused-explicit-error"(env) {
    await storageFaultRefusal(env, "refused", ["unsupported_host"]);
  },

  async "reload-reuses-matching-key"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const account = await read<string>(page, "account");
    const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    await page.reload();
    await waitReady(page);
    await waitStatus(page, "connected", "a reload restores the connected App account");
    check(
      (await read<string>(page, "account")) === account,
      "a reload restores the same App account",
    );
    const again = expectOneDurableKey(await scanKeys(page), "after reload");
    check(again.pubHex === first.pubHex, "a reload reuses the matching key instead of making one", [
      first.pubHex,
      again.pubHex,
    ]);
  },

  async "app-isolation"(env) {
    registerApps(env);
    const context = await env.newContext();
    const pageA = await openApp(env, context, optIn(env, APP_A));
    await login(env, pageA);
    const keyA = expectOneDurableKey(await scanKeys(pageA), "after App A's login");
    const pageB = await openApp(env, context, optIn(env, APP_B));
    await settleFor(2_000);
    check(
      (await read(pageB, "status")) !== "connected",
      "App B does not adopt App A's credentials",
      await read(pageB, "status"),
    );
    await login(env, pageB);
    const records = await scanKeys(pageB);
    check(
      records.length === 2 && records.every((record) => record.usable),
      "App B gets its own usable key beside App A's",
      records,
    );
    check(
      new Set(records.map((record) => record.pubHex)).size === 2,
      "App B's key is not App A's key",
      records,
    );
    check(
      records.some((record) => record.pubHex === keyA.pubHex),
      "App A's key survives App B's login",
      records,
    );
    const result = await call(pageB, "disconnect");
    check(result.ok, "App B's logout completes", result);
    const left = await scanKeys(pageA);
    check(
      left.length === 1 && left[0].pubHex === keyA.pubHex,
      "App B's logout leaves App A's key alone",
      left,
    );
    await pageA.reload();
    await waitReady(pageA);
    await waitStatus(pageA, "connected", "App A stays connected after App B logs out");
  },

  async "pending-attempt-bound-to-app"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env, APP_A));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    check(visit.code, "the wallet issued a code for App A's attempt", visit);
    // The same tab, now configured as App B, receives App A's callback.
    await page.addInitScript(
      (config) => {
        (window as never as { __HARNESS__: unknown }).__HARNESS__ = config;
      },
      optIn(env, APP_B),
    );
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await settleFor(3_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "App B never redeems App A's login attempt",
      env.service.log,
    );
    check(
      (await read(page, "status")) !== "connected",
      "App B stays disconnected",
      await read(page, "status"),
    );
  },

  async "account-switch-new-key"(env) {
    registerApps(env);
    env.service.accounts.push(`0x${"1".repeat(40)}`, `0x${"2".repeat(40)}`);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const first = expectOneDurableKey(await scanKeys(page), "after the first account's login");
    const firstSecrets = env.service.issuedSecrets();
    const out = await call(page, "disconnect");
    check(out.ok, "the first account's logout completes", out);
    check((await scanKeys(page)).length === 0, "logout removes the first account's key");
    await login(env, page);
    check(
      (await read<string>(page, "account"))?.toLowerCase() === `0x${"2".repeat(40)}`,
      "the second login shows the second account",
    );
    const second = expectOneDurableKey(await scanKeys(page), "after the second account's login");
    check(second.pubHex !== first.pubHex, "the second account gets a new key", [
      first.pubHex,
      second.pubHex,
    ]);
    noSecrets(
      await storageText(page),
      firstSecrets,
      "no credential of the first account survives the switch",
    );
  },

  async "evicted-key-new-key-path"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const account = await read<string>(page, "account");
    const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    await onBlankPage(env, context, evictIndexedDb);
    const reopened = await openApp(env, context, optIn(env));
    await waitStatus(
      reopened,
      "connected",
      "the App account stays connected after its key is evicted",
    );
    check(
      (await read<string>(reopened, "account")) === account,
      "the same App account is shown after eviction",
    );
    expectCode(
      await call(reopened, "execute"),
      ["consent_required"],
      "execution after key loss rejects with consent_required",
    );
    const replacement = expectOneDurableKey(await scanKeys(reopened), "after eviction");
    check(replacement.pubHex !== first.pubHex, "a new key replaces the evicted one", [
      first.pubHex,
      replacement.pubHex,
    ]);
    const oldKey = String(first.pubHex).slice(2);
    const mentions = env.service.log.filter((entry) =>
      `${entry.url}${JSON.stringify(entry.body ?? "")}`.includes(oldKey),
    );
    check(mentions.length === 0, "no request names the evicted key", mentions);
  },

  async "unusable-key-new-key-path"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    let replaced = 0;
    await onBlankPage(env, context, async (blank) => {
      replaced = await corruptPrivateKeys(blank);
    });
    check(replaced > 0, "the stored private key could be replaced by an unusable one", replaced);
    const reopened = await openApp(env, context, optIn(env));
    await waitStatus(
      reopened,
      "connected",
      "the App account stays connected with an unusable stored key",
    );
    expectCode(
      await call(reopened, "execute"),
      ["consent_required"],
      "execution with an unusable key rejects with consent_required",
    );
    const records = await scanKeys(reopened);
    const replacement = expectOneDurableKey(records, "after the stored key turned unusable");
    check(replacement.pubHex !== first.pubHex, "a new key replaces the unusable one", [
      first.pubHex,
      replacement.pubHex,
    ]);
  },

  async "private-context-loss"(env) {
    registerApps(env);
    const first = await env.newContext();
    const page = await openApp(env, first, optIn(env));
    await login(env, page);
    const key = expectOneDurableKey(
      await scanKeys(page),
      "after opt-in login in a private context",
    );
    await page.reload();
    await waitReady(page);
    await waitStatus(
      page,
      "connected",
      "a reload in the same private context restores the App account",
    );
    const again = expectOneDurableKey(await scanKeys(page), "after reload in the private context");
    check(again.pubHex === key.pubHex, "the private context keeps its key until it is disposed", [
      key.pubHex,
      again.pubHex,
    ]);
    await first.close();
    const second = await env.newContext();
    const fresh = await openApp(env, second, optIn(env));
    await settleFor(2_000);
    check(
      (await read(fresh, "status")) !== "connected",
      "a new private context starts without the old credentials",
    );
    check((await scanKeys(fresh)).length === 0, "a new private context starts without a key");
    await login(env, fresh);
    const replacement = expectOneDurableKey(
      await scanKeys(fresh),
      "after login in the new private context",
    );
    check(replacement.pubHex !== key.pubHex, "the new private context gets a new key", [
      key.pubHex,
      replacement.pubHex,
    ]);
    const grantRequests = env.service.requests("DELETE /me/grant");
    check(grantRequests.length === 0, "no grant request names the lost key", grantRequests);
  },

  async "context-isolation"(env) {
    registerApps(env);
    const contextA = await env.newContext();
    const contextB = await env.newContext();
    const pageA = await openApp(env, contextA, optIn(env));
    await login(env, pageA);
    const keyA = expectOneDurableKey(await scanKeys(pageA), "in the first context");
    const pageB = await openApp(env, contextB, optIn(env));
    await settleFor(2_000);
    check(
      (await read(pageB, "status")) !== "connected",
      "a second browser context starts disconnected",
    );
    check((await scanKeys(pageB)).length === 0, "a second browser context holds no key");
    await login(env, pageB);
    const keyB = expectOneDurableKey(await scanKeys(pageB), "in the second context");
    check(keyB.pubHex !== keyA.pubHex, "each browser context has its own key", [
      keyA.pubHex,
      keyB.pubHex,
    ]);
    const stillA = expectOneDurableKey(
      await scanKeys(pageA),
      "the first context after the second login",
    );
    check(stillA.pubHex === keyA.pubHex, "the first context keeps its key", [
      keyA.pubHex,
      stillA.pubHex,
    ]);
  },

  async "logout-clears-key-and-credentials"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    expectOneDurableKey(await scanKeys(page), "after opt-in login");
    const out = await call(page, "disconnect");
    check(out.ok, "logout completes", out);
    await waitStatus(page, "disconnected", "logout disconnects the widget");
    check((await scanKeys(page)).length === 0, "logout removes the session key");
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "logout removes the App's credentials",
    );
    await page.reload();
    await waitReady(page);
    await settleFor(2_000);
    check((await read(page, "status")) !== "connected", "a reload after logout stays disconnected");
  },

  async "redirect-query-and-pkce"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    const states: string[] = [];
    for (const method of ["google", "email"] as const) {
      env.wallet.plan.push("hold");
      const visit = await startLogin(env, page, method);
      expectLoginQuery(env, visit, method);
      states.push(visit.query.state);
      await page.goto(`${env.baseUrl}/`);
      await waitReady(page);
    }
    const visit = await login(env, page, "x");
    expectLoginQuery(env, visit, "x");
    states.push(visit.query.state);
    check(new Set(states).size === states.length, "every attempt has a fresh state", states);
    const redemptions = env.service.requests("POST /auth/token");
    check(redemptions.length === 1, "the callback is redeemed once", redemptions.length);
    const body = redemptions[0].body as Record<string, unknown>;
    check(
      JSON.stringify(Object.keys(body).sort()) === JSON.stringify(["code", "code_verifier"]),
      "POST /auth/token sends exactly { code, code_verifier }",
      Object.keys(body),
    );
    check(body.code === visit.code, "the redeemed code is the wallet's", body.code);
    const verifier = String(body.code_verifier);
    check(
      /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier),
      "the verifier is an RFC 7636 verifier",
      verifier.length,
    );
    const challenge = await page.evaluate(async (value) => {
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
      );
      return btoa(String.fromCharCode(...digest))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
    }, verifier);
    check(
      challenge === visit.query.code_challenge,
      "the verifier is the one the S256 challenge was made from",
    );
    check(
      redemptions[0].origin === env.baseUrl,
      "the redemption is sent from the App's origin",
      redemptions[0].origin,
    );
    check(
      redemptions[0].authorization === null,
      "the redemption carries no bearer credential",
      redemptions[0].authorization,
    );
    const family = latestFamily(env);
    check(
      (await read<string>(page, "account"))?.toLowerCase() === family.account.toLowerCase(),
      "the widget shows the returned account",
    );
    const url = new URL(page.url());
    check(
      !url.searchParams.has("code") && !url.searchParams.has("state"),
      "the consumed callback fields leave the URL",
      page.url(),
    );
    const token = await call(page, "getAuthToken");
    check(
      token.ok && token.value === family.tokens.at(-1),
      "getAuthToken returns the redeemed Auth token",
      token,
    );
    const text = await storageText(page);
    check(
      !/privy/i.test(text),
      "App storage holds no Privy credential or key",
      text.match(/.{0,20}privy.{0,20}/i)?.[0],
    );
  },

  async "callback-preserves-unrelated-params"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    await page.goto(
      `${env.baseUrl}/?tab=shop&code=${visit.code}&state=${visit.query.state}#orders`,
    );
    await waitReady(page);
    await waitStatus(page, "connected", "a callback with unrelated query and hash data connects");
    const url = new URL(page.url());
    check(
      url.searchParams.get("tab") === "shop",
      "the unrelated query parameter stays",
      page.url(),
    );
    check(url.hash === "#orders", "the hash stays", page.url());
    check(
      !url.searchParams.has("code") && !url.searchParams.has("state"),
      "only the consumed fields leave",
      page.url(),
    );
  },

  async "callback-path-mismatch-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    check(
      visit.query.redirect_uri === `${env.baseUrl}/`,
      "the wallet is sent the configured redirect_uri exactly",
      visit.query,
    );
    await page.goto(`${env.baseUrl}/index.html?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await settleFor(3_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a callback off the exact redirectUri is never redeemed",
    );
    check(
      (await read(page, "status")) !== "connected",
      "a callback off the exact redirectUri does not connect",
    );
    // A wallet that does not register the configured redirect_uri refuses the attempt itself.
    const strict = await env.newContext();
    const other = await openApp(
      env,
      strict,
      optIn(env, APP_A, { redirectUri: `${env.baseUrl}/Shop` }),
    );
    const refused = await startLogin(env, other);
    check(
      refused.query.redirect_uri === `${env.baseUrl}/Shop`,
      "the redirect_uri keeps its exact case",
      refused.query,
    );
    await settleFor(1_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a refused wallet attempt redeems nothing",
    );
  },

  async "missing-state-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    await page.goto(`${env.baseUrl}/?code=${visit.code}`);
    await waitReady(page);
    await settleFor(3_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a callback without state is never redeemed",
    );
    check(
      (await read(page, "status")) !== "connected",
      "a callback without state does not connect",
    );
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=not-the-state`);
    await waitReady(page);
    await settleFor(2_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a callback with a foreign state is never redeemed",
    );
    check(
      (await page.getByText("Your login took too long").count()) === 0,
      "a callback with a foreign state shows no message",
    );
    // The real login still works afterwards: the refusals are not an always-off switch.
    const fresh = await openApp(env, context, optIn(env));
    await login(env, fresh);
  },

  async "stale-state-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    await context.clock.setSystemTime(start + 600_001 + 5_000);
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await settleFor(3_000);
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a callback whose login attempt is older than 600000 ms is never redeemed",
    );
    check((await read(page, "status")) !== "connected", "a stale callback does not connect");
    const url = new URL(page.url());
    check(
      !url.searchParams.has("code") && !url.searchParams.has("state"),
      "a stale callback leaves the URL",
      page.url(),
    );
    check(
      !(await storageText(page)).includes(visit.query.state),
      "a stale callback's login attempt is removed",
    );
    const shown = await page.getByText("Your login took too long").allInnerTexts();
    check(
      shown.length > 0,
      "a stale callback tells the person the login took too long",
      await page.locator("body").textContent(),
    );
    noSecrets(
      shown.join("\n"),
      [String(visit.code), visit.query.state],
      "the message names neither the code nor the state",
    );
    const fresh = await login(env, page);
    expectLoginQuery(env, fresh, "x");
    check(fresh.query.state !== visit.query.state, "a new login starts a fresh attempt");
    check(
      (await page.getByText("Your login took too long").count()) === 0,
      "the new login clears the message",
    );
  },

  async "replayed-state-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    const callback = `${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`;
    await page.goto(callback);
    await waitReady(page);
    await waitStatus(page, "connected", "the first callback connects");
    await page.goto(callback);
    await waitReady(page);
    await settleFor(3_000);
    check(
      env.service.requests("POST /auth/token").length === 1,
      "a replayed callback is not redeemed again",
      env.service.requests("POST /auth/token").length,
    );
  },

  async "duplicate-callback-single-exchange"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, { ...optIn(env), instances: 2, strict: true });
    await login(env, page);
    await settleFor(2_000);
    check(
      env.service.requests("POST /auth/token").length === 1,
      "two widget instances under StrictMode redeem one callback once",
      env.service.requests("POST /auth/token").length,
    );
  },

  async "rejected-code-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    const code = env.service.codes.get(String(visit.code));
    if (code) code.expired = true;
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await until(
      () => env.service.requests("POST /auth/token").length === 1,
      10_000,
      "the callback is sent to POST /auth/token",
    );
    await settleFor(2_000);
    await expectRefusedLogin(env, page, "an expired code");
  },

  async "wrong-verifier-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    // The wallet bound the code to another challenge: the App's verifier does not match it.
    const code = env.service.codes.get(String(visit.code));
    if (code) code.challenge = "A".repeat(43);
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await until(
      () => env.service.requests("POST /auth/token").length === 1,
      10_000,
      "the callback is sent to POST /auth/token",
    );
    await settleFor(2_000);
    await expectRefusedLogin(env, page, "a code bound to another verifier");
  },

  async "fragment-bearer-refused"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    await page.goto(
      `${env.baseUrl}/#token=fragment-token&refresh=fragment-refresh&account=0x${"9".repeat(40)}&state=${visit.query.state}`,
    );
    await waitReady(page);
    await settleFor(3_000);
    check((await read(page, "status")) !== "connected", "a fragment bearer never connects");
    const token = await call(page, "getAuthToken");
    check(!token.ok, "a fragment bearer is never returned as an Auth token", token);
    noSecrets(
      await storageText(page),
      ["fragment-token", "fragment-refresh"],
      "a fragment bearer is never stored",
    );
    // The same attempt still completes through the query: the fragment did not consume it.
    await page.goto(`${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`);
    await waitReady(page);
    await waitStatus(page, "connected", "the attempt still completes with its query callback");
  },

  async "rotation-success"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const family = latestFamily(env);
    const initialRefresh = family.spent[0] ?? family.current;
    const token = await call(page, "getAuthToken");
    const refreshes = env.service.requests("POST /auth/refresh");
    check(
      refreshes.length === 1,
      "an expired Auth token is renewed with one POST /auth/refresh",
      refreshes.length,
    );
    check(
      JSON.stringify(refreshes[0].body) === JSON.stringify({ refreshToken: initialRefresh }),
      "POST /auth/refresh sends exactly { refreshToken } with the redeemed refresh credential",
      refreshes[0].body,
    );
    check(
      refreshes[0].origin === env.baseUrl,
      "renewal is sent from the App's origin",
      refreshes[0].origin,
    );
    check(
      token.ok && token.value === family.tokens.at(-1),
      "getAuthToken returns the rotated Auth token",
      token,
    );
    const again = await call(page, "getAuthToken");
    check(again.ok && again.value === token.value, "a valid rotated token is reused", again);
    check(
      env.service.requests("POST /auth/refresh").length === 1,
      "a valid token needs no second renewal",
    );
    check(
      env.wallet.visits.length === 1,
      "renewal never navigates to the wallet",
      env.wallet.visits.length,
    );
    const text = await storageText(page);
    check(
      text.includes(family.current),
      "the rotated refresh credential is kept for the next renewal",
    );
    check(
      !text.includes(initialRefresh),
      "the spent refresh credential is dropped",
      initialRefresh.slice(0, 12),
    );
    check(!/privy/i.test(text), "App storage holds no Privy credential");
  },

  async "refresh-rejected-ends-session"(env) {
    await refreshTerminal(env, "invalid_refresh_token");
  },

  async "refresh-reused-ends-session"(env) {
    await refreshTerminal(env, "refresh_token_reused");
  },

  async "refresh-transient-keeps-credential"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    env.service.refreshPlan.push(
      { status: 429, code: "rate_limited" },
      { status: 500, code: "internal" },
    );
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const family = latestFamily(env);
    const initialRefresh = family.spent[0] ?? family.current;
    let result: Settled = { ok: false };
    for (let attempt = 0; attempt < 3 && !result.ok; attempt += 1)
      result = await call(page, "getAuthToken");
    check(
      result.ok && result.value === family.tokens.at(-1),
      "renewal succeeds once the service answers again",
      result,
    );
    const presented = env.service
      .requests("POST /auth/refresh")
      .map((entry) => (entry.body as { refreshToken?: string }).refreshToken);
    check(
      presented.length >= 3 && presented.every((value) => value === initialRefresh),
      "a 429 or 500 leaves the refresh credential in use",
      presented.length,
    );
    check(env.service.reuses === 0, "no refresh credential is replayed after rotation");
    check(env.wallet.visits.length === 1, "a transient refusal never navigates to the wallet");
  },

  async "refresh-lost-response-no-replay"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    env.service.refreshPlan.push("lose");
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const family = latestFamily(env);
    const first = await call(page, "getAuthToken");
    const second = await call(page, "getAuthToken");
    const refreshes = env.service.requests("POST /auth/refresh");
    check(
      refreshes.length >= 1,
      "an expired Auth token is renewed with POST /auth/refresh",
      refreshes.length,
    );
    check(!first.ok && !second.ok, "a lost renewal response is reported as a failure", [
      first,
      second,
    ]);
    check(
      refreshes.length === 1,
      "a refresh credential whose answer was lost is never sent again",
      refreshes.length,
    );
    check(env.service.reuses === 0 && !family.revoked, "no replay revoked the Service session");
    check(env.wallet.visits.length === 1, "a lost renewal never navigates to the wallet");
  },

  async "concurrent-renewal-single-refresh"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const results = await page.evaluate(async () => {
      const harness = (window as never as { __harness: { getAuthToken(): Promise<Settled> } })
        .__harness;
      return await Promise.all([
        harness.getAuthToken(),
        harness.getAuthToken(),
        harness.getAuthToken(),
      ]);
    });
    const family = latestFamily(env);
    check(
      env.service.requests("POST /auth/refresh").length === 1,
      "three concurrent callers share one renewal",
      env.service.requests("POST /auth/refresh").length,
    );
    check(
      results.every((result) => result.ok && result.value === family.tokens.at(-1)),
      "every caller gets the rotated token",
      results,
    );
  },

  async "cross-tab-renewal-single-refresh"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    const context = await env.newContext();
    const first = await openApp(env, context, optIn(env));
    await login(env, first);
    const second = await openApp(env, context, optIn(env));
    await waitStatus(second, "connected", "a second tab restores the connected App account");
    const family = latestFamily(env);
    const initialRefresh = family.spent[0] ?? family.current;
    const before = env.service.requests("POST /auth/refresh").length;
    env.service.refreshPlan.push("hold");
    const pending = [call(first, "getAuthToken"), call(second, "getAuthToken")];
    await settleFor(1_000);
    env.service.release();
    const results = await Promise.all(pending);
    const presented = env.service
      .requests("POST /auth/refresh")
      .map((entry) => (entry.body as { refreshToken?: string }).refreshToken);
    check(
      presented.length > before || before > 0,
      "an expired Auth token is renewed with POST /auth/refresh",
      presented.length,
    );
    check(
      presented.filter((value) => value === initialRefresh).length === 1,
      "two tabs present the same refresh credential once",
      presented.length,
    );
    check(env.service.reuses === 0 && !family.revoked, "no tab replays a spent refresh credential");
    check(
      results.every((result) => result.ok && family.tokens.includes(String(result.value))),
      "both tabs get a live Auth token",
      results,
    );
  },

  async "logout-during-refresh-stays-cleared"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    env.service.refreshPlan.push("hold");
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    await page.evaluate(() => {
      const scope = window as never as {
        __pending: Promise<Settled>;
        __harness: { getAuthToken(): Promise<Settled> };
      };
      scope.__pending = scope.__harness.getAuthToken();
    });
    await until(
      () => env.service.requests("POST /auth/refresh").length >= 1,
      10_000,
      "an expired Auth token is renewed with POST /auth/refresh",
    );
    const out = await call(page, "disconnect");
    env.service.release();
    const late = await page.evaluate(
      () => (window as never as { __pending: Promise<Settled> }).__pending,
    );
    const family = latestFamily(env);
    check(
      !(late.ok && family.tokens.includes(String(late.value))),
      "a renewal answered after logout is not returned",
      late,
    );
    await waitStatus(page, "disconnected", "logout disconnects the widget during a renewal");
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "a renewal answered after logout leaves no credential behind",
    );
    check(out.ok || out.name === "FluentAuthError", "logout settles", out);
    await page.reload();
    await waitReady(page);
    await settleFor(2_000);
    check(
      (await read(page, "status")) !== "connected",
      "a reload after the late renewal stays disconnected",
    );
  },

  async "account-change-during-refresh-stays-cleared"(env) {
    registerApps(env);
    expireIssuedTokens(env);
    env.service.accounts.push(`0x${"3".repeat(40)}`, `0x${"4".repeat(40)}`);
    const context = await env.newContext();
    const first = await openApp(env, context, optIn(env));
    await login(env, first);
    const old = latestFamily(env, `0x${"3".repeat(40)}`);
    const second = await openApp(env, context, optIn(env));
    await waitStatus(second, "connected", "a second tab restores the connected App account");
    env.service.refreshPlan.push("hold");
    await first.evaluate(() => {
      const scope = window as never as {
        __pending: Promise<Settled>;
        __harness: { getAuthToken(): Promise<Settled> };
      };
      scope.__pending = scope.__harness.getAuthToken();
    });
    await until(
      () => env.service.requests("POST /auth/refresh").length >= 1,
      10_000,
      "an expired Auth token is renewed with POST /auth/refresh",
    );
    const out = await call(second, "disconnect");
    check(out.ok || out.name === "FluentAuthError", "the second tab's logout settles", out);
    env.service.tokenTtlSeconds = 300;
    await login(env, second);
    check(
      (await read<string>(second, "account"))?.toLowerCase() === `0x${"4".repeat(40)}`,
      "the second tab shows the new account",
    );
    env.service.release();
    const late = await first.evaluate(
      () => (window as never as { __pending: Promise<Settled> }).__pending,
    );
    check(
      !(late.ok && old.tokens.includes(String(late.value))),
      "the old account's late renewal is not returned",
      late,
    );
    await settleFor(1_000);
    const text = await storageText(second);
    noSecrets(
      text,
      [old.current, ...old.tokens],
      "the old account's late renewal is not stored over the new account",
    );
    await second.reload();
    await waitReady(second);
    await waitStatus(second, "connected", "the new account stays connected after the late renewal");
    check(
      (await read<string>(second, "account"))?.toLowerCase() === `0x${"4".repeat(40)}`,
      "the new account is still shown",
    );
  },

  async "logout-revokes-without-grant"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const family = latestFamily(env);
    const out = await call(page, "disconnect");
    check(out.ok, "logout completes", out);
    const revokes = env.service.requests("POST /auth/revoke");
    check(revokes.length === 1, "logout revokes the refresh credential once", revokes.length);
    check(
      JSON.stringify(revokes[0].body) === JSON.stringify({ refreshToken: family.current }),
      "POST /auth/revoke sends exactly { refreshToken }",
      revokes[0].body,
    );
    check(
      revokes[0].origin === env.baseUrl,
      "revocation is sent from the App's origin",
      revokes[0].origin,
    );
    check(
      env.service.requests("DELETE /me/grant").length === 0,
      "logout with no known grant deletes no grant",
    );
    check((await scanKeys(page)).length === 0, "logout removes the session key");
  },

  async "logout-remote-failure-reported"(env) {
    registerApps(env);
    env.service.revokePlan.push({ status: 500, code: "internal" });
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    expectOneDurableKey(await scanKeys(page), "after opt-in login");
    const out = await call(page, "disconnect");
    check(
      env.service.requests("POST /auth/revoke").length === 1,
      "logout tries to revoke the refresh credential",
    );
    check(
      !out.ok && !out.pending && out.name === "FluentAuthError",
      "a failed revocation rejects disconnect()",
      out,
    );
    await waitStatus(page, "disconnected", "a failed revocation still disconnects the widget");
    check((await scanKeys(page)).length === 0, "a failed revocation still removes the session key");
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "a failed revocation still removes the App's credentials",
    );
  },

  async "logout-known-grant-delete"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    const key = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    const account = String(await read<string>(page, "account")).toLowerCase();
    const seed = async (pubkey: string, accountId = account) => {
      await page.evaluate(({ storageKey, value }) => localStorage.setItem(storageKey, value), {
        storageKey: `fluent:session-grant:v1:${APP_A}:${accountId}:${CHAIN_ID}`,
        value: JSON.stringify({ chainId: CHAIN_ID, pubkey }),
      });
    };
    // A grant for another key is not this context's grant.
    await seed(`0x04${"ab".repeat(64)}`);
    const unmatched = await call(page, "disconnect");
    check(unmatched.ok, "logout with a grant for another key completes", unmatched);
    check(
      env.service.requests("DELETE /me/grant").length === 0,
      "a grant for another key is not deleted",
    );
    // A grant for the current key is deleted with the Auth token, then the credential is revoked.
    await login(env, page);
    const current = expectOneDurableKey(await scanKeys(page), "after the second login");
    const family = latestFamily(env);
    await seed(String(current.pubHex), String(await read<string>(page, "account")).toLowerCase());
    env.service.grantPlan.push({ status: 500, code: "internal" });
    const out = await call(page, "disconnect");
    const deletes = env.service.requests("DELETE /me/grant");
    check(deletes.length === 1, "logout deletes the known matching grant once", deletes.length);
    const query = new URL(deletes[0].url).searchParams;
    check(
      query.get("chain_id") === String(CHAIN_ID) && query.get("pubkey") === current.pubHex,
      "the grant is named by chain_id and pubkey",
      deletes[0].url,
    );
    check(
      deletes[0].authorization === `Bearer ${family.tokens.at(-1)}`,
      "the grant is deleted with the App's Auth token",
      deletes[0].authorization,
    );
    const order = env.service.log
      .map((entry) => entry.route)
      .filter((route) => route === "DELETE /me/grant" || route === "POST /auth/revoke");
    check(
      JSON.stringify(order.slice(-2)) === JSON.stringify(["DELETE /me/grant", "POST /auth/revoke"]),
      "the grant is deleted before the credential is revoked",
      order,
    );
    check(
      !out.ok && out.name === "FluentAuthError",
      "a failed grant deletion rejects disconnect()",
      out,
    );
    await waitStatus(page, "disconnected", "a failed grant deletion still disconnects the widget");
    check(
      (await scanKeys(page)).length === 0,
      "a failed grant deletion still removes the session key",
    );
    check(key.pubHex !== current.pubHex, "each login made its own key");
  },

  async "opt-in-no-privy-initialization"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await settleFor(3_000);
    check(
      privyRequests(env).length === 0,
      "the opt-in page never contacts Privy",
      privyRequests(env).slice(0, 3),
    );
    await login(env, page);
    await settleFor(1_000);
    check(
      privyRequests(env).length === 0,
      "an opt-in login never contacts Privy",
      privyRequests(env).slice(0, 3),
    );
    const text = await storageText(page);
    check(!/privy/i.test(text), "App storage holds no Privy state");
  },

  async "opt-in-execution-consent-required"(env) {
    // Quick sign off: the default widget would show its Review and sign in Prompt mode.
    env.service.settings = { quickSign: false };
    await expectFailClosed(env, optIn(env));
  },

  async "opt-in-quick-sign-consent-required"(env) {
    // Quick sign on for the call target: the default widget would sign in Silent mode.
    env.service.settings = { quickSign: true };
    await expectFailClosed(
      env,
      optIn(env, APP_A, {
        quickSign: { whitelistAddresses: ["0x000000000000000000000000000000000000dEaD"] },
      }),
    );
  },

  async "captured-operation-consent-required"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, optIn(env));
    await login(env, page);
    await read(page, "captureOperation");
    expectCode(
      await call(page, "executeCaptured"),
      ["consent_required"],
      "a captured operation rejects with consent_required",
    );
    const out = await call(page, "disconnect");
    check(out.ok, "logout completes", out);
    expectCode(
      await call(page, "executeCaptured"),
      ["consent_required", "not_connected"],
      "an operation captured before logout still fails closed",
    );
    check((await read<number>(page, "dialogs")) === 0, "no Review opens for a captured operation");
    check(privyRequests(env).length === 0, "a captured operation never reaches Privy");
  },

  async "default-mode-unchanged"(env) {
    registerApps(env);
    const context = await env.newContext();
    const page = await openApp(env, context, defaultMode());
    await until(
      () => privyRequests(env).length > 0,
      20_000,
      "the default widget still starts Privy",
    );
    await pickMethod(page, "x").catch(() => {});
    await settleFor(2_000);
    check(env.wallet.visits.length === 0, "the default widget never navigates to the wallet login");
  },
};

function expectLoginQuery(env: Env, visit: Env["wallet"]["visits"][number], method: string) {
  const expected = ["app_id", "code_challenge", "method", "redirect_uri", "state"];
  const keys = visit.keys.filter((key) => key !== "code_challenge_method").sort();
  check(
    JSON.stringify(keys) === JSON.stringify(expected),
    "the wallet login query carries exactly app_id, method, redirect_uri, state and code_challenge",
    visit.keys,
  );
  if (visit.keys.includes("code_challenge_method")) {
    check(
      visit.query.code_challenge_method === "S256",
      "the challenge method is S256",
      visit.query,
    );
  }
  check(visit.query.app_id === APP_A, "app_id is the configured App", visit.query);
  check(visit.query.method === method, `method is "${method}"`, visit.query);
  check(
    visit.query.redirect_uri === `${env.baseUrl}/`,
    "redirect_uri is the configured one, exactly",
    visit.query,
  );
  check(
    /^[A-Za-z0-9_-]{22,}$/.test(visit.query.state ?? ""),
    "state is at least 128 random bits, base64url",
    visit.query.state,
  );
  check(
    /^[A-Za-z0-9_-]{43}$/.test(visit.query.code_challenge ?? ""),
    "code_challenge is a base64url SHA-256 digest",
    visit.query.code_challenge,
  );
}

async function expectRefusedLogin(env: Env, page: Page, what: string) {
  check(
    env.service.requests("POST /auth/token").length === 1,
    `${what} is sent once and never retried`,
  );
  check((await read(page, "status")) !== "connected", `${what} does not connect`);
  const token = await call(page, "getAuthToken");
  check(
    !token.ok && token.name === "FluentAuthError",
    `${what} leaves getAuthToken refusing`,
    token,
  );
  const url = new URL(page.url());
  check(
    !url.searchParams.has("code") && !url.searchParams.has("state"),
    `${what}'s consumed callback leaves the URL`,
    page.url(),
  );
  check(env.wallet.visits.length === 1, `${what} never sends the tab back to the wallet by itself`);
}

async function refreshTerminal(env: Env, code: string) {
  registerApps(env);
  expireIssuedTokens(env);
  env.service.refreshPlan.push({ status: 401, code });
  const context = await env.newContext();
  const page = await openApp(env, context, optIn(env));
  await login(env, page);
  const first = await call(page, "getAuthToken");
  await until(
    () => env.service.requests("POST /auth/refresh").length >= 1,
    5_000,
    "an expired Auth token is renewed with POST /auth/refresh",
  );
  check(
    !first.ok && first.name === "FluentAuthError",
    `a ${code} refusal rejects getAuthToken`,
    first,
  );
  const second = await call(page, "getAuthToken");
  check(!second.ok, "after a terminal refusal getAuthToken keeps refusing", second);
  check(
    env.service.requests("POST /auth/refresh").length === 1,
    "a terminally refused refresh credential is not sent again",
  );
  check(
    env.wallet.visits.length === 1,
    "a terminal refusal never navigates to the wallet by itself",
  );
  noSecrets(
    await storageText(page),
    env.service.issuedSecrets(),
    "a terminal refusal drops the App's credentials",
  );
}

/** The opt-in under a storage fault: no login, no key, no fallback, an explicit refusal. */
async function storageFaultRefusal(env: Env, fault: string, codes: string[]) {
  registerApps(env);
  const context = await env.newContext({ storageFault: fault });
  const page = await openApp(env, context, optIn(env));
  for (const name of ["getAuthToken", "execute", "signMessage"]) {
    expectCode(
      await call(page, name),
      codes,
      `${name} on a host without durable key storage rejects with ${codes.join(" or ")}`,
    );
  }
  await pickMethod(page, "x").catch(() => {});
  await settleFor(3_000);
  check(
    env.wallet.visits.length === 0,
    "a login without a durable key never reaches the wallet",
    env.wallet.visits.length,
  );
  check(
    env.service.requests("POST /auth/token").length === 0,
    "a login without a durable key redeems nothing",
  );
  check(!(await exposedPrivateKey(page)), "no private key falls back into script-readable storage");
  check(
    privyRequests(env).length === 0,
    "the refusal does not fall back to Privy",
    privyRequests(env).slice(0, 3),
  );
  if (fault !== "refused") {
    const records = await scanKeys(page);
    check(records.length === 0, "an aborted or failed write leaves no key behind", records);
  }
}

/**
 * Logs in on the opt-in and holds every execution to a consent_required refusal, and every
 * signature to the wallet's Review window, that reach no widget Review, consent window, Privy,
 * Signer, sponsorship, gas estimate or send.
 */
async function expectFailClosed(env: Env, harness: object) {
  registerApps(env);
  const context = await env.newContext();
  const page = await openApp(env, context, harness);
  await login(env, page);
  await settleFor(1_500);
  const dialogsBefore = await read<number>(page, "dialogs");
  const serviceBefore = env.service.log.length;
  const sendsBefore = sendAttempts(env).length;
  expectCode(
    await call(page, "execute"),
    ["consent_required"],
    "execute on the opt-in path rejects with consent_required",
  );
  for (const name of ["signMessage", "signTypedData"]) {
    const next = context.waitForEvent("page", { timeout: 10_000 });
    const signing = call(page, name);
    const review = await next;
    // Closed later than a cut opener reads closed, so the widget takes it for the person's close.
    await settleFor(1_500);
    await review.close();
    expectCode(
      await signing,
      ["user_rejected"],
      `${name} on the opt-in path opens the wallet's Review, whose close rejects with user_rejected`,
    );
  }
  check(
    env.wallet.reviewVisits.length === 2,
    "each signature loads the wallet's Review page once",
    env.wallet.reviewVisits,
  );
  check(
    (await read<number>(page, "dialogs")) <= dialogsBefore,
    "no Review opens for a refused request",
  );
  check(context.pages().length === 1, "no other wallet window stays open", context.pages().length);
  check(env.wallet.visits.length === 1, "a refused request never navigates to the wallet");
  check(
    privyRequests(env).length === 0,
    "a refused request never reaches Privy or its Signer",
    privyRequests(env).slice(0, 3),
  );
  const sends = sendAttempts(env).slice(sendsBefore);
  check(
    sends.length === 0,
    "a refused request is never estimated, sponsored or sent, self-paid or otherwise",
    sends.slice(0, 3),
  );
  check(
    sendsBefore === 0,
    "the opt-in login itself estimates, sponsors or sends nothing",
    sendAttempts(env).slice(0, 3),
  );
  // The widget reads the App's policy again on its own while this fixture refuses that route.
  const called = env.service.log
    .slice(serviceBefore)
    .filter((entry) => !entry.route.startsWith("GET /wallet/apps/"));
  check(called.length === 0, "a refused request calls no service route", called);
}
