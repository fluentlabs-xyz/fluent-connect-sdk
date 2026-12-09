/**
 * The session key lifecycle scenarios, run in real Chromium by `sessionKeys.lifecycle.runner.mjs`,
 * which loads this module, checks it registers exactly the scenarios its manifest names, and hands
 * each one an `Env`. It is not a Vitest file: the runner is its only entry.
 *
 * A scenario whose name does not start with `core-` enters through the App page
 * (`sessionKeysHarness.tsx`, the built package entry) and the public render context, and observes
 * only what a browser shows from outside the SDK: requests that left the page, what the public
 * calls returned, and what the origin's IndexedDB and Web Storage hold, keys found by walking every
 * database for `CryptoKey` values. A `core-` scenario is labelled `source-core`: it imports the
 * package's core modules from source on a blank page of the App's origin, for a context the public
 * widget cannot reach (a second chain, a callback without a pending key, the error a refused
 * consumption raises), and is evidence about those modules, not about the widget.
 *
 * The behaviour these scenarios hold the opt-in to (`sessionKeys: true`):
 * - a login answered after a logout, or after a newer login completed in another tab, stores
 *   nothing, and its refresh credential is revoked;
 * - a logout removes the credentials and the key before any request it makes, also when the
 *   known grant's deletion needs the expired Auth token renewed first;
 * - a refresh credential is presented at most once: a logout that needs a renewed Auth token while
 *   a renewal on its page is out takes that renewal's answer, deletes the known grant with the
 *   rotated token and revokes the rotated credential, and the renewal's own caller gets nothing;
 *   with the renewal out in another tab, the tab that receives the answer does that cleanup for
 *   the logout, which completes; a renewal refused without spending its credential leaves the
 *   logout to renew it itself; a renewing tab closed mid-renewal fails the logout closed; a
 *   leaving tab closed mid-logout still has its cleanup done, and its record is dropped by the
 *   next logout;
 * - a login started while an account is connected keeps that account's key until its own
 *   callback completes, and the completed login keeps the key its own attempt made; a replaced
 *   session's refresh credential is revoked;
 * - a session is read only for the chain it was opened on;
 * - a persisted key is reused only while it is a non-extractable ECDSA P-256 pair whose public key
 *   is the one recorded; any other one is replaced by a new key;
 * - a callback whose attempt `sessionStorage` cannot remove is refused before any redemption, with
 *   `FluentAuthError` `unsupported_host`, and stays refused on replay and reload;
 * - a logout whose credentials `localStorage` will not remove still retires them at once: no Auth
 *   token is returned, the account is shown disconnected, and a reload does not restore them; when
 *   storage will not overwrite them either, the logout still revokes the session and removes the
 *   key, then rejects with `FluentAuthError` `unsupported_host`;
 * - a logout whose session key deletion IndexedDB aborts still retires the credentials at once,
 *   deletes the known grant and revokes the session, then rejects with `FluentAuthError`
 *   `unsupported_host`; the surviving key is not reported as removed;
 * - a renewal whose presented marker `localStorage` will not store presents nothing and rejects
 *   with `unsupported_host`, keeping the credential unspent; a renewal or a login whose new
 *   credentials `localStorage` will not store returns and connects nothing, ends the session in
 *   this browser, revokes what it abandons, and never presents the spent credential again;
 * - a login started before another tab's logout is refused on its callback before any redemption,
 *   and a fresh login afterwards works;
 * - a browser without Web Locks presents no refresh credential and starts no login, rejecting with
 *   `unsupported_host`, while its logout still ends the session and revokes it;
 * - a logout whose session end `localStorage` accepts but does not keep still retires the
 *   credentials at once, deletes the known grant and revokes the session, then rejects with
 *   `unsupported_host`: a login started before it cannot be refused in that browser.
 */

/** A browser page and context as Playwright 1.65.1 hands them to the runner. */
type Page = {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  url(): string;
  close(): Promise<void>;
  evaluate<R, A = unknown>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R>;
  waitForFunction(fn: string, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  waitForEvent(
    event: "framenavigated",
    options: { predicate: (frame: { url(): string }) => boolean; timeout: number },
  ): Promise<unknown>;
  addInitScript(fn: (arg: unknown) => void, arg?: unknown): Promise<void>;
  route(
    url: string,
    handler: (route: { fulfill(response: object): Promise<void> }) => void,
  ): Promise<void>;
  mainFrame(): unknown;
  getByRole(
    role: string,
    options: { name: string; exact?: boolean },
  ): { click(options: { timeout: number }): Promise<void> };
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
type Family = {
  appId: string;
  account: string;
  current: string;
  spent: string[];
  tokens: string[];
  revoked: boolean;
};
type ServiceEntry = {
  route: string;
  url: string;
  origin: string | null;
  authorization: string | null;
  body: unknown;
  family?: Family;
};
type Env = {
  baseUrl: string;
  serviceBase: string;
  walletLoginUrl: string;
  service: {
    log: ServiceEntry[];
    families: Family[];
    reuses: number;
    accounts: string[];
    tokenPlan: Array<"hold" | { status: number; code: string }>;
    refreshPlan: Array<"hold" | { status: number; code: string; hold?: boolean }>;
    issueCode(attempt: { appId: string; redirectUri: string; challenge: string | null }): string;
    requests(route: string): ServiceEntry[];
    release(): void;
    issuedSecrets(): string[];
  };
  wallet: {
    visits: Array<{ query: Record<string, string>; code: string | null }>;
    plan: Array<"redirect" | "hold">;
  };
  external: Array<{ url: string; method: string }>;
  registerRedirect(appId: string, redirectUri: string): void;
  newContext(options?: { storageFault?: string }): Promise<Context>;
  coreModule(name: string): string;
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
  cryptoKeys: Array<{ type: string; algorithm: string; namedCurve: string | null }>;
  privateExtractable: boolean | null;
  exportRejected: boolean | null;
  pubHex: string | null;
  usable: boolean;
};
type Credentials = { account: string; refreshToken: string; pubkey: string } | null;

const APP_A = `app_${"a".repeat(32)}`;
const CHAIN_ID = 20994;
/** A Privy client of the valid shape; the opt-in never needs it. */
const LEGACY_CLIENT = "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1";
const ACCOUNT = (digit: string) => `0x${digit.repeat(40)}`;

class Expectation extends Error {}

function fail(expectation: string, detail?: unknown): never {
  throw new Expectation(
    `SDK expectation not reached: ${expectation}${detail === undefined ? "" : ` (observed: ${JSON.stringify(detail)})`}`,
  );
}

function check(condition: unknown, expectation: string, detail?: unknown): void {
  if (!condition) fail(expectation, detail);
}

/** Polls `test` every 50 ms until it holds, and fails with `expectation` after `timeout`. */
async function until(
  test: () => boolean | Promise<boolean>,
  timeout: number,
  expectation: string,
  detail?: () => unknown,
) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!(await test())) fail(expectation, detail?.());
}

function optIn(env: Env) {
  return {
    config: {
      appId: APP_A,
      network: "testnet",
      privyClientId: LEGACY_CLIENT,
      sessionKeys: true,
      redirectUri: `${env.baseUrl}/`,
      walletLoginUrl: env.walletLoginUrl,
      disableAnalytics: true,
      reputationEnabled: false,
    },
  };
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

async function openApp(env: Env, context: Context): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript((config) => {
    (window as never as { __HARNESS__: unknown }).__HARNESS__ = config;
  }, optIn(env));
  await page.goto(`${env.baseUrl}/`);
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

async function account(page: Page): Promise<string | undefined> {
  return (await read<string | null>(page, "account"))?.toLowerCase();
}

async function waitStatus(page: Page, status: string, expectation: string, timeout = 20_000) {
  try {
    await page.waitForFunction(
      `window.__harness && window.__harness.ready && window.__harness.status() === ${JSON.stringify(status)}`,
      undefined,
      { timeout },
    );
  } catch {
    fail(expectation, await read(page, "status").catch(() => "no harness"));
  }
}

/** Waits until the widget has finished reading the session and any callback: no longer restoring. */
async function waitSettled(page: Page, expectation: string) {
  await until(
    async () => ["connected", "disconnected"].includes(String(await read(page, "status"))),
    20_000,
    expectation,
  );
}

/** Starts an X login and waits for its wallet visit; returns the visit. */
async function startLogin(env: Env, page: Page) {
  const before = env.wallet.visits.length;
  await read(page, "openConnect");
  try {
    await page
      .getByRole("button", { name: "Continue with X", exact: true })
      .click({ timeout: 10_000 });
  } catch {
    fail('the opt-in connect dialog offers an enabled "Continue with X"');
  }
  await until(
    () => env.wallet.visits.length > before,
    10_000,
    '"Continue with X" navigates to the configured walletLoginUrl',
  );
  return env.wallet.visits[before];
}

/** A full login: the wallet redirects back and the widget connects. */
async function login(env: Env, page: Page) {
  const navigated = page
    .waitForEvent("framenavigated", {
      predicate: (frame) => frame === page.mainFrame() && frame.url().startsWith(env.baseUrl),
      timeout: 20_000,
    })
    .catch(() => null);
  const visit = await startLogin(env, page);
  if (!(await navigated)) fail("the wallet's redirect returns the tab to the App");
  await waitReady(page);
  await waitStatus(page, "connected", "the callback connects the widget");
  return visit;
}

/** Returns the tab to the App with the callback of a held wallet visit. */
async function returnFromWallet(env: Env, page: Page, visit: { query: Record<string, string> }) {
  const code = (visit as { code: string | null }).code;
  await page.goto(`${env.baseUrl}/?code=${code}&state=${visit.query.state}`);
  await waitReady(page);
}

/** Every IndexedDB record of the page's origin that holds a `CryptoKey`, with what it proves. */
async function scanKeys(page: Page): Promise<KeyRecord[]> {
  return await page.evaluate(async () => {
    const hex = (bytes: ArrayBuffer) =>
      `0x${Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const records: KeyRecord[] = [];
    for (const info of await indexedDB.databases()) {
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
              if (node instanceof CryptoKey) found.push(node);
              else if (typeof node === "object") {
                for (const child of Object.values(node as Record<string, unknown>)) {
                  walk(child, depth + 1);
                }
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
                pubHex = hex(await crypto.subtle.exportKey("raw", publicKey));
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
              cryptoKeys: found.map((key) => ({
                type: key.type,
                algorithm: key.algorithm.name,
                namedCurve: (key.algorithm as EcKeyAlgorithm).namedCurve ?? null,
              })),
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
    record.privateExtractable === false && record.exportRejected === true,
    `${where}: the stored private key is non-extractable`,
    record,
  );
  check(record.usable && record.pubHex, `${where}: the stored pair signs and verifies`, record);
  return record;
}

const pubkeys = (records: KeyRecord[]) => records.map((record) => record.pubHex);

/** Every string the origin's Web Storage holds, for secret scans. */
async function storageText(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const parts: string[] = [];
    for (const storage of [localStorage, sessionStorage]) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? "";
        parts.push(key, storage.getItem(key) ?? "");
      }
    }
    return parts.join("\n");
  });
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

const revoked = (env: Env, refreshToken: string) =>
  env.service
    .requests("POST /auth/revoke")
    .some((entry) => (entry.body as { refreshToken?: string })?.refreshToken === refreshToken);

function familyOf(env: Env, accountId: string): Family {
  const family = env.service.families.find((candidate) => candidate.account === accountId);
  if (!family) fail(`POST /auth/token opened a credential family for ${accountId}`);
  return family;
}

/**
 * Replaces the private and public `CryptoKey` of every stored key record with a new pair: an
 * extractable P-256 one, a non-extractable P-384 one, or another non-extractable P-256 one. For
 * the extractable pair it also rewrites every copy of the recorded public key, in IndexedDB and in
 * `localStorage`, to the new pair's, so only its extractability tells it apart.
 */
async function plantKey(page: Page, kind: "extractable" | "wrong-curve" | "mismatched") {
  return await page.evaluate(async (plant) => {
    const hex = (bytes: ArrayBuffer) =>
      `0x${Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: plant === "wrong-curve" ? "P-384" : "P-256" },
      plant === "extractable",
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const planted = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
    let previous: string | null = null;
    let replaced = 0;
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const name = info.name;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        const [keys, values] = await new Promise<[IDBValidKey[], unknown[]]>((resolve, reject) => {
          const transaction = db.transaction(store, "readonly");
          const keyRequest = transaction.objectStore(store).getAllKeys();
          const valueRequest = transaction.objectStore(store).getAll();
          transaction.oncomplete = () => resolve([keyRequest.result, valueRequest.result]);
          transaction.onerror = () => reject(transaction.error);
        });
        const swapped: unknown[] = [];
        for (const value of values) {
          const olds: CryptoKey[] = [];
          const swap = (node: unknown, depth: number): unknown => {
            if (!node || depth > 6) return node;
            if (node instanceof CryptoKey) {
              olds.push(node);
              replaced += 1;
              return node.type === "private" ? pair.privateKey : pair.publicKey;
            }
            if (typeof node === "string" && plant === "extractable" && previous === node) {
              return planted;
            }
            if (typeof node === "object") {
              const copy: Record<string, unknown> = {};
              for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
                copy[key] = swap(child, depth + 1);
              }
              return copy;
            }
            return node;
          };
          // The recorded public key, read before the swap so the swap can rewrite its copies.
          const walk = (node: unknown, depth: number): CryptoKey | undefined => {
            if (!node || depth > 6) return undefined;
            if (node instanceof CryptoKey) return node.type === "public" ? node : undefined;
            if (typeof node !== "object") return undefined;
            for (const child of Object.values(node as Record<string, unknown>)) {
              const found = walk(child, depth + 1);
              if (found) return found;
            }
            return undefined;
          };
          const publicKey = walk(value, 0);
          if (publicKey) previous = hex(await crypto.subtle.exportKey("raw", publicKey));
          swapped.push(swap(value, 0));
          if (!olds.length) swapped[swapped.length - 1] = value;
        }
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(store, "readwrite");
          keys.forEach((key, index) => {
            transaction.objectStore(store).put(swapped[index], key);
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
      }
      db.close();
    }
    if (plant === "extractable" && previous) {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index) ?? "";
        const value = localStorage.getItem(key) ?? "";
        if (value.includes(previous))
          localStorage.setItem(key, value.replaceAll(previous, planted));
      }
    }
    return { replaced, planted, previous };
  }, kind);
}

/** A persisted key of `kind` is not reused: the next page load replaces it with a new key. */
async function plantedKeyReplaced(
  env: Env,
  kind: "extractable" | "wrong-curve" | "mismatched",
  what: string,
) {
  env.registerRedirect(APP_A, `${env.baseUrl}/`);
  const context = await env.newContext();
  const page = await openApp(env, context);
  await login(env, page);
  const first = expectOneDurableKey(await scanKeys(page), "after opt-in login");
  let plant = { replaced: 0, planted: "", previous: null as string | null };
  await onBlankPage(env, context, async (blank) => {
    plant = await plantKey(blank, kind);
  });
  check(
    plant.replaced === 2 && plant.previous === first.pubHex,
    `the stored key pair could be replaced by ${what}`,
    plant,
  );
  const reopened = await openApp(env, context);
  await waitStatus(reopened, "connected", `the App account stays connected with ${what} stored`);
  expectCode(
    await call(reopened, "execute"),
    ["consent_required"],
    `execution with ${what} stored rejects with consent_required`,
  );
  const replacement = expectOneDurableKey(await scanKeys(reopened), `after ${what} was stored`);
  check(
    replacement.pubHex !== plant.planted && replacement.pubHex !== first.pubHex,
    `a new key replaces ${what}`,
    { first: first.pubHex, planted: plant.planted, now: replacement.pubHex },
  );
}

/** Opens a blank page of the App's origin with the core modules loaded from source. */
async function corePage(env: Env, context: Context): Promise<Page> {
  const page = await context.newPage();
  await page.route(`${env.baseUrl}/__core`, (route) => {
    void route.fulfill({ contentType: "text/html", body: "<!doctype html><title>core</title>" });
  });
  await page.goto(`${env.baseUrl}/__core`);
  // A string, so the module loader's transform leaves the browser's own `import()` alone.
  await page.evaluate(
    `Promise.all([import(${JSON.stringify(env.coreModule("sessionCredentials.ts"))}), import(${JSON.stringify(env.coreModule("sessionLogin.ts"))})]).then(([c, l]) => { window.__core = { c, l }; return true; })`,
  );
  return page;
}

type Core = {
  c: Record<string, (...args: never[]) => unknown>;
  l: Record<string, (...args: never[]) => unknown>;
};

/**
 * Logs in through the core modules for `chainId`: a prepared attempt, a code the wallet issued
 * for its challenge, the consumed callback and its completion. Returns the stored credentials.
 */
async function coreLogin(env: Env, page: Page, chainId: number): Promise<Credentials> {
  const redirectUri = `${env.baseUrl}/__core`;
  const loginUrl = await page.evaluate(
    async ({ appId, redirectUri, walletLoginUrl }) => {
      const { l } = (window as never as { __core: Core }).__core;
      const prepared = (await l.prepareWalletLogin({
        appId,
        method: "x",
        redirectUri,
        walletLoginUrl,
      } as never)) as string | { url: string };
      return typeof prepared === "string" ? prepared : prepared.url;
    },
    { appId: APP_A, redirectUri, walletLoginUrl: env.walletLoginUrl },
  );
  const query = new URL(loginUrl).searchParams;
  const code = env.service.issueCode({
    appId: APP_A,
    redirectUri,
    challenge: query.get("code_challenge"),
  });
  return await page.evaluate(
    async ({ appId, chainId, redirectUri, serviceBase, code, state }) => {
      const { c, l } = (window as never as { __core: Core }).__core;
      history.replaceState(null, "", `${redirectUri}?code=${code}&state=${state}`);
      const callback = l.consumeWalletLoginCallback({ appId, redirectUri } as never);
      if (!callback) throw new Error("the prepared attempt does not accept its own callback");
      await c.completeWalletLogin({ appId, chainId, publicApiUrl: serviceBase, callback } as never);
      return c.readAppCredentials(appId as never, chainId as never) as Credentials;
    },
    {
      appId: APP_A,
      chainId,
      redirectUri,
      serviceBase: env.serviceBase,
      code,
      state: query.get("state"),
    },
  );
}

export const SCENARIOS: Record<string, (env: Env) => Promise<void>> = {
  async "late-token-after-logout-stays-cleared"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext();
    const page = await openApp(env, context);
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    env.service.tokenPlan.push("hold");
    await returnFromWallet(env, page, visit);
    await until(
      () => env.service.requests("POST /auth/token").length === 1,
      10_000,
      "the callback is sent to POST /auth/token",
    );
    const family = env.service.requests("POST /auth/token")[0].family as Family;
    const out = await call(page, "disconnect");
    check(out.ok || out.name === "FluentAuthError", "logout settles while the code is out", out);
    env.service.release();
    await until(
      async () => revoked(env, family.current) || (await read(page, "status")) === "connected",
      20_000,
      "the redemption answered after logout is settled",
    );
    check(
      (await read(page, "status")) !== "connected",
      "a redemption answered after logout does not connect",
      await read(page, "status"),
    );
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "a redemption answered after logout stores no credential",
    );
    check(
      (await scanKeys(page)).length === 0,
      "a redemption answered after logout leaves no session key",
      pubkeys(await scanKeys(page)),
    );
    check(
      revoked(env, family.current),
      "the refresh credential of a redemption answered after logout is revoked",
    );
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "a reload after the late redemption finishes restoring");
    check(
      (await read(page, "status")) === "disconnected",
      "a reload after the late redemption stays disconnected",
    );
  },

  async "late-token-after-newer-login-is-dropped"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("5"), ACCOUNT("6"));
    const context = await env.newContext();
    const first = await openApp(env, context);
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, first);
    env.service.tokenPlan.push("hold");
    await returnFromWallet(env, first, visit);
    await until(
      () => env.service.requests("POST /auth/token").length === 1,
      10_000,
      "the first tab's callback is sent to POST /auth/token",
    );
    const late = env.service.requests("POST /auth/token")[0].family as Family;
    const second = await openApp(env, context);
    await login(env, second);
    check((await account(second)) === ACCOUNT("6"), "the second tab logs in the newer account");
    env.service.release();
    await until(
      async () => revoked(env, late.current) || (await account(second)) === ACCOUNT("5"),
      20_000,
      "the older redemption answered after the newer login is settled",
    );
    check(
      (await account(second)) === ACCOUNT("6"),
      "an older redemption answered later does not replace the newer login",
      await account(second),
    );
    noSecrets(
      await storageText(second),
      [late.current, ...late.tokens],
      "an older redemption answered later stores no credential",
    );
    check(
      revoked(env, late.current),
      "the refresh credential of the dropped redemption is revoked",
    );
    await second.reload();
    await waitReady(second);
    await waitStatus(second, "connected", "the newer login stays connected after a reload");
    check((await account(second)) === ACCOUNT("6"), "the newer account is still shown");
  },

  async "expired-grant-logout-clears-before-renewal"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext();
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openApp(env, context);
    await login(env, page);
    const key = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    const accountId = String(await account(page));
    const family = familyOf(env, accountId);
    await page.evaluate(({ storageKey, value }) => localStorage.setItem(storageKey, value), {
      storageKey: `fluent:session-grant:v1:${APP_A}:${accountId}:${CHAIN_ID}`,
      value: JSON.stringify({ chainId: CHAIN_ID, pubkey: key.pubHex }),
    });
    // The redeemed Auth token is past its expiry from here, so the grant's deletion renews it.
    await context.clock.setSystemTime(start + 400_000);
    const before = env.service.requests("POST /auth/refresh").length;
    env.service.refreshPlan.push("hold");
    await page.evaluate(() => {
      const scope = window as never as {
        __out: Promise<Settled>;
        __harness: { disconnect(): Promise<Settled> };
      };
      scope.__out = scope.__harness.disconnect();
    });
    await until(
      () => env.service.requests("POST /auth/refresh").length > before,
      4_000,
      "logout renews the expired Auth token to delete the known grant",
    );
    const heldText = await storageText(page);
    const heldKeys = await scanKeys(page);
    env.service.release();
    const out = await page.evaluate(() => (window as never as { __out: Promise<Settled> }).__out);
    noSecrets(
      heldText,
      env.service.issuedSecrets(),
      "logout removes the App's credentials before its renewal is answered",
    );
    check(
      heldKeys.length === 0,
      "logout removes the session key before its renewal is answered",
      pubkeys(heldKeys),
    );
    check(out.ok, "logout completes", out);
    const deletes = env.service.requests("DELETE /me/grant");
    check(deletes.length === 1, "logout deletes the known matching grant once", deletes.length);
    check(
      family.tokens.slice(1).some((token) => deletes[0].authorization === `Bearer ${token}`),
      "the known grant is deleted with the renewed Auth token",
      deletes[0].authorization?.slice(0, 24),
    );
    check(
      family.revoked && env.service.reuses === 0,
      "logout revokes the rotated refresh credential without replaying a spent one",
      { revoked: family.revoked, reuses: env.service.reuses },
    );
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "the renewal answered during logout is not stored",
    );
  },

  async "logout-shares-in-flight-renewal"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const presentations = (refreshToken: string) =>
      env.service
        .requests("POST /auth/refresh")
        .filter((entry) => (entry.body as { refreshToken?: string })?.refreshToken === refreshToken)
        .length;
    /** Logs in, stores a known grant for the current key, and moves past the token's expiry. */
    const expiredSessionWithGrant = async (context: Context) => {
      const start = Date.now();
      await context.clock.install({ time: start });
      const page = await openApp(env, context);
      await login(env, page);
      const key = expectOneDurableKey(await scanKeys(page), "after opt-in login");
      const accountId = String(await account(page));
      await page.evaluate(({ storageKey, value }) => localStorage.setItem(storageKey, value), {
        storageKey: `fluent:session-grant:v1:${APP_A}:${accountId}:${CHAIN_ID}`,
        value: JSON.stringify({ chainId: CHAIN_ID, pubkey: key.pubHex }),
      });
      await context.clock.setSystemTime(start + 400_000);
      return { page, family: familyOf(env, accountId), pubkey: key.pubHex.toLowerCase() };
    };
    /** Starts `getAuthToken()` with its renewal held at the service; returns what it presented. */
    const holdRenewal = async (page: Page) => {
      const before = env.service.requests("POST /auth/refresh").length;
      env.service.refreshPlan.push("hold");
      await page.evaluate(() => {
        const scope = window as never as {
          __token: Promise<Settled>;
          __harness: { getAuthToken(): Promise<Settled> };
        };
        scope.__token = scope.__harness.getAuthToken();
      });
      await until(
        () => env.service.requests("POST /auth/refresh").length > before,
        3_000,
        "an expired Auth token is renewed with POST /auth/refresh",
      );
      const entry = env.service.requests("POST /auth/refresh").at(-1);
      return String((entry?.body as { refreshToken?: string })?.refreshToken);
    };
    const startLogout = async (page: Page) =>
      await page.evaluate(() => {
        const scope = window as never as {
          __out: Promise<Settled>;
          __harness: { disconnect(): Promise<Settled> };
        };
        scope.__out = scope.__harness.disconnect();
      });
    const revocations = (refreshToken: string) =>
      env.service
        .requests("POST /auth/revoke")
        .filter((entry) => (entry.body as { refreshToken?: string })?.refreshToken === refreshToken)
        .length;
    /** The grant deletions since `before`, each with its bearer, chain and public key. */
    const grantDeletes = (before: number) =>
      env.service
        .requests("DELETE /me/grant")
        .slice(before)
        .map((entry) => {
          const query = new URL(entry.url).searchParams;
          return {
            authorization: entry.authorization,
            chainId: query.get("chain_id"),
            pubkey: query.get("pubkey")?.toLowerCase(),
          };
        });
    /** Two tabs of one new context on one expired session with a known grant. */
    const twoTabs = async () => {
      const context = await env.newContext();
      const session = await expiredSessionWithGrant(context);
      const other = await openApp(env, context);
      await waitStatus(other, "connected", "a second tab restores the connected App account");
      return { ...session, other };
    };
    const settled = async (page: Page, name: "__out" | "__token") =>
      await page.evaluate(
        (key) => (window as never as Record<string, Promise<Settled>>)[key],
        name,
      );

    // One page: the logout needs a renewed token while that page's own renewal is out.
    const first = await env.newContext();
    const { page, family } = await expiredSessionWithGrant(first);
    const initial = await holdRenewal(page);
    const deletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(page);
    const heldText = await storageText(page);
    env.service.release();
    const out = await settled(page, "__out");
    const late = await settled(page, "__token");
    noSecrets(
      heldText,
      env.service.issuedSecrets(),
      "logout removes the App's credentials while the renewal is out",
    );
    check(
      presentations(initial) === 1 && env.service.reuses === 0,
      "the refresh credential the renewal presented is never presented again",
      { presentations: presentations(initial), reuses: env.service.reuses },
    );
    check(out.ok, "logout completes with the renewal's answer", out);
    const deletes = env.service.requests("DELETE /me/grant").slice(deletesBefore);
    check(
      deletes.length === 1 &&
        family.tokens.length >= 2 &&
        deletes[0].authorization === `Bearer ${family.tokens.at(-1)}`,
      "the known grant is deleted once, with the rotated Auth token",
      { deletes: deletes.length, tokens: family.tokens.length },
    );
    check(
      revoked(env, family.current) && family.revoked,
      "logout revokes the rotated refresh credential",
      { revoked: family.revoked },
    );
    check(
      !(late.ok && family.tokens.includes(String(late.value))),
      "the renewal answered after logout is not returned to its caller",
      late,
    );
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "the shared renewal's answer is not stored after logout",
    );
    check((await scanKeys(page)).length === 0, "logout removes the session key");
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "a reload after the logout finishes restoring");
    check((await read(page, "status")) === "disconnected", "a reload after the logout stays out");

    // Two tabs: the renewal is out in one tab when the other tab logs out.
    const cross = await twoTabs();
    const { page: renewing, family: crossFamily, other: leaving } = cross;
    const crossInitial = await holdRenewal(renewing);
    const crossDeletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(leaving);
    noSecrets(
      await storageText(leaving),
      env.service.issuedSecrets(),
      "the leaving tab removes the credentials before the logout's first await",
    );
    await until(
      async () => !(await storageText(renewing)).includes(crossInitial),
      5_000,
      "the renewing tab sees the logout remove the credentials",
    );
    env.service.release();
    const crossOut = await settled(leaving, "__out");
    const crossLate = await settled(renewing, "__token");
    check(
      presentations(crossInitial) === 1 && env.service.reuses === 0,
      "a logout in another tab never presents the credential a renewal presented",
      { presentations: presentations(crossInitial), reuses: env.service.reuses },
    );
    check(crossOut.ok, "the logout completes with the other tab's renewal", crossOut);
    const crossDeletes = grantDeletes(crossDeletesBefore);
    check(
      crossDeletes.length === 1 &&
        crossFamily.tokens.length >= 2 &&
        crossDeletes[0].authorization === `Bearer ${crossFamily.tokens.at(-1)}` &&
        crossDeletes[0].chainId === String(CHAIN_ID) &&
        crossDeletes[0].pubkey === cross.pubkey,
      "the known grant of the session that logged out is deleted once, with the rotated Auth token",
      { deletes: crossDeletes, tokens: crossFamily.tokens.length },
    );
    check(
      revocations(crossFamily.current) === 1 && crossFamily.revoked,
      "the rotated refresh credential is revoked once",
      { revocations: revocations(crossFamily.current), revoked: crossFamily.revoked },
    );
    check(
      !(crossLate.ok && crossFamily.tokens.includes(String(crossLate.value))),
      "the other tab's renewal answered after logout is not returned",
      crossLate,
    );
    for (const tab of [renewing, leaving]) {
      const text = await storageText(tab);
      noSecrets(
        text,
        env.service.issuedSecrets(),
        "no tab stores the renewal answered after logout",
      );
      check(!text.includes(":retire"), "the logout's cleanup record is gone once it completes");
    }

    // Two tabs: the other tab's renewal is refused without spending its refresh credential.
    const refused = await twoTabs();
    const refusedBefore = env.service.requests("POST /auth/refresh").length;
    env.service.refreshPlan.push({ hold: true, status: 503, code: "unavailable" });
    await refused.page.evaluate(() => {
      const scope = window as never as {
        __token: Promise<Settled>;
        __harness: { getAuthToken(): Promise<Settled> };
      };
      scope.__token = scope.__harness.getAuthToken();
    });
    await until(
      () => env.service.requests("POST /auth/refresh").length > refusedBefore,
      3_000,
      "the renewal that will be refused reaches the service",
    );
    const refusedInitial = String(
      (env.service.requests("POST /auth/refresh").at(-1)?.body as { refreshToken?: string })
        ?.refreshToken,
    );
    const refusedDeletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(refused.other);
    env.service.release();
    const refusedOut = await settled(refused.other, "__out");
    check(
      refusedOut.ok,
      "a logout completes after the other tab's renewal is refused unspent",
      refusedOut,
    );
    const refusedDeletes = grantDeletes(refusedDeletesBefore);
    check(
      presentations(refusedInitial) === 2 &&
        env.service.reuses === 0 &&
        refusedDeletes.length === 1 &&
        refusedDeletes[0].authorization === `Bearer ${refused.family.tokens.at(-1)}` &&
        refusedDeletes[0].pubkey === refused.pubkey &&
        revocations(refused.family.current) === 1,
      "the logout renews the unspent credential itself, deletes the grant and revokes once",
      { presentations: presentations(refusedInitial), deletes: refusedDeletes },
    );

    // Two tabs: the renewing tab closes while its renewal is out.
    const closed = await twoTabs();
    const closedInitial = await holdRenewal(closed.page);
    const closedDeletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(closed.other);
    await closed.page.close();
    env.service.release();
    const closedOut = await settled(closed.other, "__out");
    check(
      presentations(closedInitial) === 1 && env.service.reuses === 0,
      "a logout never presents the credential a closed tab's renewal presented",
      { presentations: presentations(closedInitial), reuses: env.service.reuses },
    );
    expectCode(
      closedOut,
      ["not_connected"],
      "the logout fails closed when the tab holding the renewal's answer is gone",
    );
    check(
      grantDeletes(closedDeletesBefore).length === 0,
      "no grant is deleted without the renewed Auth token",
    );
    const closedText = await storageText(closed.other);
    noSecrets(closedText, env.service.issuedSecrets(), "the failed logout stores nothing");
    check(!closedText.includes(":retire"), "the failed logout removes its cleanup record");

    // Two tabs: the leaving tab closes while the other tab's renewal is out.
    const orphan = await twoTabs();
    const orphanInitial = await holdRenewal(orphan.page);
    const orphanDeletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(orphan.other);
    await orphan.other.close();
    env.service.release();
    const orphanLate = await settled(orphan.page, "__token");
    const orphanDeletes = grantDeletes(orphanDeletesBefore);
    check(
      presentations(orphanInitial) === 1 &&
        orphanDeletes.length === 1 &&
        orphanDeletes[0].authorization === `Bearer ${orphan.family.tokens.at(-1)}` &&
        orphanDeletes[0].pubkey === orphan.pubkey &&
        revocations(orphan.family.current) === 1 &&
        !(orphanLate.ok && orphan.family.tokens.includes(String(orphanLate.value))),
      "a closed leaving tab still has its grant deleted and the rotated credential revoked once",
      { presentations: presentations(orphanInitial), deletes: orphanDeletes, late: orphanLate },
    );
    noSecrets(
      await storageText(orphan.page),
      env.service.issuedSecrets(),
      "the renewing tab stores nothing for the closed tab's logout",
    );
    await orphan.page.reload();
    await waitReady(orphan.page);
    await waitSettled(orphan.page, "a reload after the closed tab's logout finishes restoring");
    check(
      (await read(orphan.page, "status")) === "disconnected",
      "the closed tab's logout keeps the session out",
    );
    await login(env, orphan.page);
    const nextFamily = env.service.families.at(-1);
    const nextDeletesBefore = env.service.requests("DELETE /me/grant").length;
    await startLogout(orphan.page);
    const nextOut = await settled(orphan.page, "__out");
    check(
      nextOut.ok &&
        nextFamily !== orphan.family &&
        grantDeletes(nextDeletesBefore).length === 0 &&
        revocations(String(nextFamily?.current)) === 1 &&
        !(await storageText(orphan.page)).includes(":retire"),
      "a newer session's logout neither follows nor keeps the closed tab's cleanup record",
      nextOut,
    );
  },

  async "pending-login-keeps-live-key"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("1"), ACCOUNT("2"));
    const context = await env.newContext();
    const first = await openApp(env, context);
    await login(env, first);
    const live = expectOneDurableKey(await scanKeys(first), "after the first account's login");
    const old = familyOf(env, ACCOUNT("1"));
    const second = await openApp(env, context);
    await waitStatus(second, "connected", "a second tab restores the connected App account");
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, second);
    const during = await scanKeys(first);
    check(
      during.some((record) => record.pubHex === live.pubHex),
      "a login started in another tab keeps the connected account's key",
      { live: live.pubHex, stored: pubkeys(during) },
    );
    check(
      during.length === 2 && during.every((record) => record.usable),
      "the started login has its own usable key beside the connected account's",
      pubkeys(during),
    );
    const pending = during.find((record) => record.pubHex !== live.pubHex);
    await first.reload();
    await waitReady(first);
    await waitStatus(first, "connected", "a reload keeps the first account connected");
    check((await account(first)) === ACCOUNT("1"), "the reload shows the first account");
    const reloaded = await scanKeys(first);
    check(
      reloaded.length === 2 && reloaded.some((record) => record.pubHex === live.pubHex),
      "a reload during another tab's login keeps the connected account on its own key",
      pubkeys(reloaded),
    );
    await returnFromWallet(env, second, visit);
    await waitStatus(second, "connected", "the other tab's callback connects");
    check((await account(second)) === ACCOUNT("2"), "the other tab shows the second account");
    const promoted = expectOneDurableKey(await scanKeys(second), "after the second login");
    check(
      promoted.pubHex === pending?.pubHex,
      "the completed login keeps the key its own attempt made",
      { pending: pending?.pubHex, now: promoted.pubHex },
    );
    await until(
      () => revoked(env, old.current),
      10_000,
      "the replaced account's refresh credential is revoked",
    );
    await until(
      async () => (await account(first)) === ACCOUNT("2"),
      10_000,
      "the first tab follows the account the other tab logged in",
    );
  },

  async "account-change-without-logout-revokes-old-session"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("3"), ACCOUNT("4"));
    const context = await env.newContext();
    const page = await openApp(env, context);
    await login(env, page);
    const first = expectOneDurableKey(await scanKeys(page), "after the first account's login");
    const old = familyOf(env, ACCOUNT("3"));
    await login(env, page);
    check((await account(page)) === ACCOUNT("4"), "a login without logout shows the new account");
    const second = expectOneDurableKey(await scanKeys(page), "after the new account's login");
    check(second.pubHex !== first.pubHex, "the new account gets a new key", [
      first.pubHex,
      second.pubHex,
    ]);
    noSecrets(
      await storageText(page),
      [old.current, ...old.tokens],
      "no credential of the replaced account stays stored",
    );
    await until(
      () => revoked(env, old.current),
      10_000,
      "a login without logout revokes the replaced account's refresh credential",
    );
  },

  async "overlapping-pending-attempts-keep-own-keys"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("7"), ACCOUNT("8"));
    const context = await env.newContext();
    const tabA = await openApp(env, context);
    env.wallet.plan.push("hold");
    const visitA = await startLogin(env, tabA);
    const tabB = await openApp(env, context);
    const keysA = await scanKeys(tabB);
    check(keysA.length === 1 && keysA[0].usable, "the first attempt has a usable key", keysA);
    env.wallet.plan.push("hold");
    const visitB = await startLogin(env, tabB);
    const observer = await openApp(env, context);
    const both = await scanKeys(observer);
    check(
      both.length === 2 && both.some((record) => record.pubHex === keysA[0].pubHex),
      "a second tab's login start keeps the first tab's pending key",
      { first: keysA[0].pubHex, stored: pubkeys(both) },
    );
    await returnFromWallet(env, tabB, visitB);
    await waitStatus(tabB, "connected", "the second tab's callback connects");
    check((await account(tabB)) === ACCOUNT("7"), "the second tab shows its account");
    const replaced = familyOf(env, ACCOUNT("7"));
    await returnFromWallet(env, tabA, visitA);
    await waitStatus(tabA, "connected", "the first tab's later callback connects");
    check((await account(tabA)) === ACCOUNT("8"), "the first tab shows its account");
    const final = expectOneDurableKey(await scanKeys(tabA), "after both logins complete");
    check(
      final.pubHex === keysA[0].pubHex,
      "the later completed login keeps the key its own attempt made",
      { first: keysA[0].pubHex, now: final.pubHex },
    );
    await until(
      () => revoked(env, replaced.current),
      10_000,
      "the replaced session's refresh credential is revoked",
    );
  },

  async "core-chain-isolated-session"(env) {
    // source-core: the public widget accepts the opt-in on one network only.
    const context = await env.newContext();
    const page = await corePage(env, context);
    const own = await coreLogin(env, page, CHAIN_ID);
    check(own, "a completed login stores the App's credentials for its chain", own);
    const other = await page.evaluate(
      async ({ appId, chainId, serviceBase }) => {
        const { c } = (window as never as { __core: Core }).__core;
        const params = { appId, chainId: 1, publicApiUrl: serviceBase, renewalOffsetSeconds: 0 };
        const read = c.readAppCredentials(appId as never, 1 as never);
        let token: { ok: boolean; code?: unknown };
        try {
          await c.getAppAuthToken(params as never);
          token = { ok: true };
        } catch (error) {
          token = { ok: false, code: (error as { code?: unknown }).code };
        }
        await (c.endAppSession(params as never) as Promise<void>).catch(() => undefined);
        return { read, token, ownAfter: c.readAppCredentials(appId as never, chainId as never) };
      },
      { appId: APP_A, chainId: CHAIN_ID, serviceBase: env.serviceBase },
    );
    check(other.read === null, `chain ${CHAIN_ID}'s session is not read for chain 1`, other.read);
    check(
      !other.token.ok && other.token.code === "not_connected",
      `chain 1 gets no Auth token of chain ${CHAIN_ID}'s session`,
      other.token,
    );
    check(
      (other.ownAfter as Credentials)?.refreshToken === own?.refreshToken,
      `ending chain 1's session leaves chain ${CHAIN_ID}'s session`,
      other.ownAfter,
    );
    check(
      env.service.requests("POST /auth/revoke").length === 0,
      `ending chain 1's session revokes nothing of chain ${CHAIN_ID}`,
    );
  },

  async "core-account-change-gets-new-key"(env) {
    // source-core: a callback that finds no pending key, which the widget's login never leaves.
    env.service.accounts.push(ACCOUNT("a"), ACCOUNT("b"));
    const context = await env.newContext();
    const page = await corePage(env, context);
    const first = await coreLogin(env, page, CHAIN_ID);
    const second = await coreLogin(env, page, CHAIN_ID);
    check(
      first && second && first.account.toLowerCase() !== second.account.toLowerCase(),
      "the two logins return two accounts",
      [first?.account, second?.account],
    );
    check(
      second?.pubkey !== first?.pubkey,
      "the second account is not bound to the first account's key",
      [first?.pubkey, second?.pubkey],
    );
    await until(
      () => revoked(env, String(first?.refreshToken)),
      10_000,
      "the replaced account's refresh credential is revoked",
    );
  },

  async "extractable-persisted-key-replaced"(env) {
    await plantedKeyReplaced(env, "extractable", "an extractable P-256 key pair");
  },

  async "wrong-curve-persisted-key-replaced"(env) {
    await plantedKeyReplaced(env, "wrong-curve", "a P-384 key pair");
  },

  async "mismatched-public-key-replaced"(env) {
    await plantedKeyReplaced(env, "mismatched", "a key pair that is not the recorded public key");
  },

  async "callback-removal-failure-refused"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "sessionRemoveFails" });
    const page = await openApp(env, context);
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, page);
    const callback = `${env.baseUrl}/?code=${visit.code}&state=${visit.query.state}`;
    await page.goto(callback);
    await waitReady(page);
    await waitSettled(page, "the widget settles the callback");
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a callback whose attempt sessionStorage cannot remove is never redeemed",
      env.service.requests("POST /auth/token").length,
    );
    check(
      (await read(page, "status")) === "disconnected",
      "a callback whose attempt cannot be removed does not connect",
    );
    const url = new URL(page.url());
    check(
      !url.searchParams.has("code") && !url.searchParams.has("state"),
      "the refused callback's fields leave the URL",
      page.url(),
    );
    await page.goto(callback);
    await waitReady(page);
    await waitSettled(page, "the widget settles the replayed callback");
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "the widget settles the reload");
    check(
      env.service.requests("POST /auth/token").length === 0,
      "a replayed or reloaded callback whose attempt cannot be removed is never redeemed",
      env.service.requests("POST /auth/token").length,
    );
    check(
      (await read(page, "status")) === "disconnected",
      "the replayed callback does not connect",
    );
  },

  async "logout-with-refused-removal-retires-credentials"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    /** Logs in, arms the storage fault, and logs out with a token call right behind it. */
    const logOutRefused = async (fault: "remove" | "remove-and-write") => {
      const context = await env.newContext({ storageFault: "localRemoveFailsWhenArmed" });
      const page = await openApp(env, context);
      await login(env, page);
      const family = familyOf(env, String(await account(page)));
      const before = await call(page, "getAuthToken");
      check(
        before.ok && before.value === family.tokens.at(-1),
        "the signed-in account's Auth token is still valid before the logout",
        before,
      );
      await page.evaluate(
        (value) => sessionStorage.setItem("fixture:local-storage-fault", value),
        fault,
      );
      await page.evaluate(() => {
        const scope = window as never as {
          __out: Promise<Settled>;
          __token: Promise<Settled>;
          __harness: { disconnect(): Promise<Settled>; getAuthToken(): Promise<Settled> };
        };
        scope.__out = scope.__harness.disconnect();
        scope.__token = scope.__harness.getAuthToken();
      });
      const out = await page.evaluate(() => (window as never as { __out: Promise<Settled> }).__out);
      const immediate = await page.evaluate(
        () => (window as never as { __token: Promise<Settled> }).__token,
      );
      const after = await call(page, "getAuthToken");
      for (const [result, when] of [
        [immediate, "right behind the logout"],
        [after, "after the logout"],
      ] as const) {
        check(
          !result.ok && !family.tokens.includes(String(result.value)),
          `no Auth token of the logged-out session is returned ${when}`,
          result,
        );
        expectCode(result, ["not_connected"], `a token call ${when} reports no session`);
      }
      check(
        (await read(page, "status")) === "disconnected" && (await account(page)) === undefined,
        "the logged-out account is no longer shown",
        { status: await read(page, "status"), account: await account(page) },
      );
      check(revoked(env, family.current), "the logout still revokes the refresh credential");
      check((await scanKeys(page)).length === 0, "the logout still removes the session key");
      return { page, family, out };
    };

    // Storage will not remove the credentials but will overwrite them.
    const overwritable = await logOutRefused("remove");
    check(
      overwritable.out.ok,
      "the logout completes once the credentials are retired durably",
      overwritable.out,
    );
    noSecrets(
      await storageText(overwritable.page),
      env.service.issuedSecrets(),
      "storage keeps no token or credential of the logged-out session",
    );
    await overwritable.page.reload();
    await waitReady(overwritable.page);
    await waitSettled(overwritable.page, "a reload after the refused removal finishes restoring");
    check(
      (await read(overwritable.page, "status")) === "disconnected",
      "a reload does not restore the retired credentials",
      await read(overwritable.page, "status"),
    );
    const reloaded = await call(overwritable.page, "getAuthToken");
    check(
      !reloaded.ok && !overwritable.family.tokens.includes(String(reloaded.value)),
      "no Auth token of the logged-out session is returned after the reload",
      reloaded,
    );

    // Storage will neither remove nor overwrite them: the logout cannot retire them durably.
    const stuck = await logOutRefused("remove-and-write");
    expectCode(
      stuck.out,
      ["unsupported_host"],
      "a logout that cannot retire the stored credentials rejects instead of reporting success",
    );
  },

  async "logout-with-aborted-key-deletion-reports-failure"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "idbDeleteAbortsWhenArmed" });
    const page = await openApp(env, context);
    await login(env, page);
    const key = expectOneDurableKey(await scanKeys(page), "after opt-in login");
    const accountId = String(await account(page));
    const family = familyOf(env, accountId);
    await page.evaluate(({ storageKey, value }) => localStorage.setItem(storageKey, value), {
      storageKey: `fluent:session-grant:v1:${APP_A}:${accountId}:${CHAIN_ID}`,
      value: JSON.stringify({ chainId: CHAIN_ID, pubkey: key.pubHex }),
    });
    const before = await call(page, "getAuthToken");
    check(
      before.ok && before.value === family.tokens.at(-1),
      "the signed-in account's Auth token is still valid before the logout",
      before,
    );
    const deletesBefore = env.service.requests("DELETE /me/grant").length;
    await page.evaluate(() => sessionStorage.setItem("fixture:idb-delete-fault", "abort"));
    await page.evaluate(() => {
      const scope = window as never as {
        __out: Promise<Settled>;
        __token: Promise<Settled>;
        __harness: { disconnect(): Promise<Settled>; getAuthToken(): Promise<Settled> };
      };
      scope.__out = scope.__harness.disconnect();
      scope.__token = scope.__harness.getAuthToken();
    });
    const out = await page.evaluate(() => (window as never as { __out: Promise<Settled> }).__out);
    const immediate = await page.evaluate(
      () => (window as never as { __token: Promise<Settled> }).__token,
    );
    const after = await call(page, "getAuthToken");
    for (const [result, when] of [
      [immediate, "right behind the logout"],
      [after, "after the logout"],
    ] as const) {
      check(
        !result.ok && !family.tokens.includes(String(result.value)),
        `no Auth token of the logged-out session is returned ${when}`,
        result,
      );
      expectCode(result, ["not_connected"], `a token call ${when} reports no session`);
    }
    check(
      (await read(page, "status")) === "disconnected" && (await account(page)) === undefined,
      "the logged-out account is no longer shown",
      { status: await read(page, "status"), account: await account(page) },
    );
    const deletes = env.service.requests("DELETE /me/grant").slice(deletesBefore);
    check(
      deletes.length === 1 &&
        deletes[0].authorization === `Bearer ${family.tokens.at(-1)}` &&
        new URL(deletes[0].url).searchParams.get("pubkey")?.toLowerCase() ===
          key.pubHex.toLowerCase(),
      "the logout still deletes the known grant with the session's Auth token",
      { deletes: deletes.length },
    );
    check(revoked(env, family.current), "the logout still revokes the refresh credential");
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "storage keeps no token or credential of the logged-out session",
    );
    expectCode(
      out,
      ["unsupported_host"],
      "a logout whose key deletion is aborted rejects instead of reporting success",
    );
    check(
      pubkeys(await scanKeys(page)).includes(key.pubHex),
      "the key whose deletion was aborted is still stored, as the rejection reports",
      pubkeys(await scanKeys(page)),
    );
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "a reload after the aborted key deletion finishes restoring");
    check(
      (await read(page, "status")) === "disconnected",
      "a reload after the aborted key deletion stays disconnected",
      await read(page, "status"),
    );
    const reloaded = await call(page, "getAuthToken");
    check(
      !reloaded.ok && !family.tokens.includes(String(reloaded.value)),
      "no Auth token of the logged-out session is returned after the reload",
      reloaded,
    );
    check(
      pubkeys(await scanKeys(page)).includes(key.pubHex),
      "the key whose deletion was aborted survives the reload",
      pubkeys(await scanKeys(page)),
    );
  },

  async "core-callback-removal-failure-explicit-error"(env) {
    // source-core: the error itself; the widget shows it only inside an open dialog.
    const context = await env.newContext();
    const page = await corePage(env, context);
    const result = await page.evaluate(
      async ({ appId, redirectUri, walletLoginUrl }) => {
        const { l } = (window as never as { __core: Core }).__core;
        const prepared = (await l.prepareWalletLogin({
          appId,
          method: "x",
          redirectUri,
          walletLoginUrl,
        } as never)) as string | { url: string };
        const state = new URL(
          typeof prepared === "string" ? prepared : prepared.url,
        ).searchParams.get("state");
        const consume = () => {
          history.replaceState(null, "", `${redirectUri}?code=one-time&state=${state}`);
          try {
            const callback = l.consumeWalletLoginCallback({ appId, redirectUri } as never);
            return { accepted: callback !== null };
          } catch (error) {
            const { name, code } = error as { name?: string; code?: unknown };
            return { accepted: false, name, code };
          }
        };
        const original = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (this: Storage, key: string) {
          if (this === window.sessionStorage) throw new DOMException("refused", "SecurityError");
          return original.call(this, key);
        };
        const first = consume();
        const replay = consume();
        Storage.prototype.removeItem = original;
        const recovered = consume();
        return { first, replay, recovered };
      },
      { appId: APP_A, redirectUri: `${env.baseUrl}/__core`, walletLoginUrl: env.walletLoginUrl },
    );
    check(
      !result.first.accepted &&
        result.first.name === "FluentAuthError" &&
        result.first.code === "unsupported_host",
      "a callback whose attempt cannot be removed is refused with unsupported_host",
      result.first,
    );
    check(!result.replay.accepted, "a replay of the refused callback is refused", result.replay);
    check(
      !result.recovered.accepted,
      "the refused attempt is not accepted once removal works again",
      result.recovered,
    );
  },

  async "renewal-with-refused-marker-write-presents-nothing"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "localWritesFailWhenArmed" });
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openApp(env, context);
    await login(env, page);
    const family = familyOf(env, String(await account(page)));
    const initial = family.current;
    await context.clock.setSystemTime(start + 400_000);
    await page.evaluate(() => sessionStorage.setItem("fixture:local-write-fault", "all"));
    const first = await call(page, "getAuthToken");
    const second = await call(page, "getAuthToken");
    for (const [result, when] of [
      [first, "first"],
      [second, "second"],
    ] as const) {
      expectCode(
        result,
        ["unsupported_host"],
        `the ${when} renewal whose presented marker storage refuses rejects with unsupported_host`,
      );
    }
    check(
      env.service.requests("POST /auth/refresh").length === 0 &&
        family.spent.length === 0 &&
        env.service.reuses === 0,
      "no refresh credential leaves the page while its presented marker cannot be stored",
      { refreshes: env.service.requests("POST /auth/refresh").length, reuses: env.service.reuses },
    );
    check(
      (await read(page, "status")) === "connected",
      "the session whose credential stayed unspent stays connected",
      await read(page, "status"),
    );
    await page.evaluate(() => sessionStorage.removeItem("fixture:local-write-fault"));
    const renewed = await call(page, "getAuthToken");
    check(
      renewed.ok &&
        family.tokens.slice(1).includes(String(renewed.value)) &&
        family.spent.length === 1 &&
        family.spent[0] === initial &&
        env.service.reuses === 0,
      "once storage keeps writes again, the kept credential renews once",
      { renewed, spent: family.spent.length, reuses: env.service.reuses },
    );
  },

  async "renewal-with-refused-credential-write-ends-session"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "localWritesFailWhenArmed" });
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openApp(env, context);
    await login(env, page);
    const family = familyOf(env, String(await account(page)));
    const initial = family.current;
    await context.clock.setSystemTime(start + 400_000);
    await page.evaluate(() => sessionStorage.setItem("fixture:local-write-fault", "credentials"));
    const first = await call(page, "getAuthToken");
    expectCode(
      first,
      ["unsupported_host"],
      "a renewal whose rotated credentials storage refuses rejects with unsupported_host",
    );
    check(
      env.service.requests("POST /auth/refresh").length === 1 && family.spent[0] === initial,
      "the renewal presents the stored credential once",
      env.service.requests("POST /auth/refresh").length,
    );
    check(
      family.revoked && revoked(env, family.current),
      "the rotated refresh credential storage refused is revoked",
      { revoked: family.revoked },
    );
    const second = await call(page, "getAuthToken");
    expectCode(second, ["not_connected"], "the next token call finds no session");
    check(
      env.service.requests("POST /auth/refresh").length === 1 && env.service.reuses === 0,
      "the spent refresh credential is never presented again",
      { refreshes: env.service.requests("POST /auth/refresh").length, reuses: env.service.reuses },
    );
    await waitStatus(page, "disconnected", "the session whose renewal storage refused ends");
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "storage keeps neither the spent nor the rotated credential",
    );
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "a reload after the refused renewal finishes restoring");
    check(
      (await read(page, "status")) === "disconnected",
      "a reload after the refused renewal stays disconnected",
      await read(page, "status"),
    );
    const other = await openApp(env, context);
    await waitSettled(other, "another tab finishes restoring after the refused renewal");
    const otherToken = await call(other, "getAuthToken");
    check(
      (await read(other, "status")) === "disconnected" &&
        !otherToken.ok &&
        env.service.requests("POST /auth/refresh").length === 1,
      "another tab neither restores nor presents the spent credential",
      { status: await read(other, "status"), token: otherToken },
    );
  },

  async "login-with-refused-credential-write-opens-nothing"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("d"), ACCOUNT("e"));
    const context = await env.newContext({ storageFault: "localWritesFailWhenArmed" });
    const page = await openApp(env, context);
    await login(env, page);
    const old = familyOf(env, ACCOUNT("d"));
    await page.evaluate(() => sessionStorage.setItem("fixture:local-write-fault", "credentials"));
    const navigated = page
      .waitForEvent("framenavigated", {
        predicate: (frame) => frame === page.mainFrame() && frame.url().startsWith(env.baseUrl),
        timeout: 20_000,
      })
      .catch(() => null);
    await startLogin(env, page);
    if (!(await navigated)) fail("the wallet's redirect returns the tab to the App");
    await waitReady(page);
    await until(
      () => env.service.requests("POST /auth/token").length === 2,
      10_000,
      "the second login's callback is sent to POST /auth/token",
    );
    const next = familyOf(env, ACCOUNT("e"));
    await until(
      async () => revoked(env, next.current) || (await read(page, "status")) === "connected",
      20_000,
      "the login whose credentials storage refuses is settled",
    );
    await waitSettled(page, "the widget settles the refused login");
    check(
      (await read(page, "status")) === "disconnected" && (await account(page)) === undefined,
      "a login whose credentials storage refuses does not connect either account",
      { status: await read(page, "status"), account: await account(page) },
    );
    check(
      revoked(env, next.current) && revoked(env, old.current),
      "the session storage refused and the session it would replace are both revoked",
      { next: revoked(env, next.current), old: revoked(env, old.current) },
    );
    expectCode(
      await call(page, "getAuthToken"),
      ["not_connected"],
      "no Auth token of either session is returned",
    );
    noSecrets(
      await storageText(page),
      env.service.issuedSecrets(),
      "storage keeps no credential of either session",
    );
    check(
      (await scanKeys(page)).length === 0,
      "the refused login leaves no session key",
      pubkeys(await scanKeys(page)),
    );
    await page.reload();
    await waitReady(page);
    await waitSettled(page, "a reload after the refused login finishes restoring");
    check(
      (await read(page, "status")) === "disconnected",
      "a reload after the refused login stays disconnected",
      await read(page, "status"),
    );
    await page.evaluate(() => sessionStorage.removeItem("fixture:local-write-fault"));
    await login(env, page);
    expectOneDurableKey(await scanKeys(page), "after a login once storage keeps writes again");
  },

  async "pending-login-refused-after-other-tab-logout"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    env.service.accounts.push(ACCOUNT("f"));
    const context = await env.newContext();
    const tabA = await openApp(env, context);
    await login(env, tabA);
    const first = familyOf(env, ACCOUNT("f"));
    const tabB = await openApp(env, context);
    await waitStatus(tabB, "connected", "a second tab restores the connected App account");
    env.wallet.plan.push("hold");
    const visit = await startLogin(env, tabA);
    check(
      (await scanKeys(tabB)).length === 2,
      "the login held at the wallet has its pending key beside the live one",
      pubkeys(await scanKeys(tabB)),
    );
    const out = await call(tabB, "disconnect");
    check(out.ok, "the other tab's logout completes", out);
    check(
      (await scanKeys(tabB)).length === 0 && revoked(env, first.current),
      "the logout deletes the pending key with the live one and revokes the session",
      pubkeys(await scanKeys(tabB)),
    );
    const redemptions = env.service.requests("POST /auth/token").length;
    await returnFromWallet(env, tabA, visit);
    await waitSettled(tabA, "the widget settles the callback of the login started before logout");
    check(
      env.service.requests("POST /auth/token").length === redemptions,
      "the callback of a login started before another tab's logout is never redeemed",
      env.service.requests("POST /auth/token").length - redemptions,
    );
    check(
      (await read(tabA, "status")) === "disconnected" && (await account(tabA)) === undefined,
      "the callback of a login started before the logout does not connect",
      { status: await read(tabA, "status"), account: await account(tabA) },
    );
    check(
      (await scanKeys(tabA)).length === 0,
      "no session key is created or promoted for that login",
      pubkeys(await scanKeys(tabA)),
    );
    noSecrets(
      await storageText(tabA),
      env.service.issuedSecrets(),
      "the refused callback restores no credential",
    );
    await tabA.reload();
    await waitReady(tabA);
    await waitSettled(tabA, "a reload after the refused callback finishes restoring");
    check(
      (await read(tabA, "status")) === "disconnected" &&
        (await read(tabB, "status")) === "disconnected",
      "both tabs stay logged out",
      { a: await read(tabA, "status"), b: await read(tabB, "status") },
    );
    await login(env, tabA);
    expectOneDurableKey(await scanKeys(tabA), "after a fresh login following the logout");
  },

  async "no-web-locks-refuses-renewal-and-login"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "noWebLocksWhenArmed" });
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openApp(env, context);
    await login(env, page);
    const family = familyOf(env, String(await account(page)));
    await context.clock.setSystemTime(start + 400_000);
    await page.evaluate(() => localStorage.setItem("fixture:no-web-locks", "armed"));
    await page.reload();
    await waitReady(page);
    await waitStatus(page, "connected", "a reload without Web Locks restores the App account");
    const other = await openApp(env, context);
    await waitStatus(other, "connected", "a second tab without Web Locks restores the account");
    for (const tab of [page, other]) {
      check(
        await tab.evaluate(() => navigator.locks === undefined),
        "the browser offers no Web Locks in either tab",
      );
    }
    await Promise.all(
      [page, other].map((tab) =>
        tab.evaluate(() => {
          const scope = window as never as {
            __token: Promise<Settled>;
            __harness: { getAuthToken(): Promise<Settled> };
          };
          scope.__token = scope.__harness.getAuthToken();
        }),
      ),
    );
    const results = await Promise.all(
      [page, other].map((tab) =>
        tab.evaluate(() => (window as never as { __token: Promise<Settled> }).__token),
      ),
    );
    for (const result of results) {
      expectCode(
        result,
        ["unsupported_host"],
        "a renewal in a browser without Web Locks rejects with unsupported_host",
      );
    }
    check(
      env.service.requests("POST /auth/refresh").length === 0 &&
        family.spent.length === 0 &&
        env.service.reuses === 0,
      "no tab presents the refresh credential without Web Locks",
      { refreshes: env.service.requests("POST /auth/refresh").length, reuses: env.service.reuses },
    );
    const out = await call(page, "disconnect");
    check(out.ok, "a logout without Web Locks completes", out);
    check(revoked(env, family.current), "the logout revokes the unspent refresh credential");
    check(
      (await read(page, "status")) === "disconnected" && (await scanKeys(page)).length === 0,
      "the logout ends the session in this browser",
      { status: await read(page, "status"), keys: pubkeys(await scanKeys(page)) },
    );
    noSecrets(await storageText(page), env.service.issuedSecrets(), "the logout leaves no secret");
    await waitStatus(other, "disconnected", "the other tab follows the logout");
    const visits = env.wallet.visits.length;
    await read(page, "openConnect");
    try {
      await page
        .getByRole("button", { name: "Continue with X", exact: true })
        .click({ timeout: 10_000 });
    } catch {
      fail('the opt-in connect dialog offers an enabled "Continue with X"');
    }
    await until(
      async () =>
        (await page.evaluate(() => document.body.textContent ?? "")).includes("Web Locks"),
      10_000,
      "a login without Web Locks shows its refusal in the dialog",
    );
    check(
      env.wallet.visits.length === visits && env.service.requests("POST /auth/token").length === 1,
      "a login without Web Locks never reaches the wallet or redeems a code",
      { visits: env.wallet.visits.length - visits },
    );
  },

  async "logout-with-dropped-end-mark-reports-failure"(env) {
    env.registerRedirect(APP_A, `${env.baseUrl}/`);
    const context = await env.newContext({ storageFault: "localEndMarkDroppedWhenArmed" });
    const tabA = await openApp(env, context);
    await login(env, tabA);
    const key = expectOneDurableKey(await scanKeys(tabA), "after opt-in login");
    const accountId = String(await account(tabA));
    const family = familyOf(env, accountId);
    await tabA.evaluate(({ storageKey, value }) => localStorage.setItem(storageKey, value), {
      storageKey: `fluent:session-grant:v1:${APP_A}:${accountId}:${CHAIN_ID}`,
      value: JSON.stringify({ chainId: CHAIN_ID, pubkey: key.pubHex }),
    });
    const tabB = await openApp(env, context);
    await waitStatus(tabB, "connected", "a second tab restores the connected App account");
    env.wallet.plan.push("hold");
    await startLogin(env, tabA);
    const deletesBefore = env.service.requests("DELETE /me/grant").length;
    await tabB.evaluate(() => sessionStorage.setItem("fixture:end-mark-fault", "drop"));
    await tabB.evaluate(() => {
      const scope = window as never as {
        __out: Promise<Settled>;
        __token: Promise<Settled>;
        __harness: { disconnect(): Promise<Settled>; getAuthToken(): Promise<Settled> };
      };
      scope.__out = scope.__harness.disconnect();
      scope.__token = scope.__harness.getAuthToken();
    });
    const out = await tabB.evaluate(() => (window as never as { __out: Promise<Settled> }).__out);
    const immediate = await tabB.evaluate(
      () => (window as never as { __token: Promise<Settled> }).__token,
    );
    expectCode(
      out,
      ["unsupported_host"],
      "a logout whose session end storage does not keep rejects instead of reporting success",
    );
    check(
      !immediate.ok && !family.tokens.includes(String(immediate.value)),
      "no Auth token of the logged-out session is returned right behind the logout",
      immediate,
    );
    expectCode(
      immediate,
      ["not_connected"],
      "a token call right behind the logout reports no session",
    );
    check(
      (await read(tabB, "status")) === "disconnected" && (await account(tabB)) === undefined,
      "the logged-out account is no longer shown",
      { status: await read(tabB, "status"), account: await account(tabB) },
    );
    const deletes = env.service.requests("DELETE /me/grant").slice(deletesBefore);
    check(
      deletes.length === 1 && deletes[0].authorization === `Bearer ${family.tokens.at(-1)}`,
      "the logout still deletes the known grant with the session's Auth token",
      { deletes: deletes.length },
    );
    check(revoked(env, family.current), "the logout still revokes the refresh credential");
    check(
      (await scanKeys(tabB)).length === 0,
      "the logout still deletes the current and the pending key",
      pubkeys(await scanKeys(tabB)),
    );
    noSecrets(
      await storageText(tabB),
      env.service.issuedSecrets(),
      "storage keeps no token or credential of the logged-out session",
    );
  },
};
