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
 * consumption raises), and is evidence about those modules, not about the widget. The four
 * `consent-` scenarios named `…-chain-change` and `…-service-change` render the widget's session
 * hook from source for the same reason: no public config changes only the chain or the service.
 *
 * No scenario waits for time to pass: it waits for an event the page shows (a request, a message,
 * a settled call, a debug line), or advances the page's own clock.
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
 *
 * The `consent-` scenarios hold the Session grant to this, entering through the App page: a
 * button's real click makes the Batch operation, and the wallet's consent page is played by the
 * scenario through `FIXTURE_PAGE` (the runner), building each grant with the installed
 * `@zerodev/permissions` the way the wallet does:
 * - once the App account is connected, the widget reads the App's policy from
 *   `GET /wallet/apps/{app_id}?chain_id=`; a call that policy covers, with no live grant, opens
 *   the wallet's `/consent` with `window.open` inside the click, before anything is fetched, and
 *   no URL of the window names the session key or the account; a login opens no window, and a
 *   call the policy does not cover opens the wallet's `/review` instead, sends one
 *   `review_request` and resolves from the wallet's `reviewed`;
 * - the window's `ready` is answered with one `consent_request` naming the App, chain, account
 *   and a new session key, kept beside the current one until its grant is; a result counts only from the window that request opened and the wallet
 *   origin: a hostile frame, another wallet-origin frame, the window after it left the wallet
 *   origin, a window a later click replaced and a window of a session that ended are ignored;
 * - a granted result is kept as the known grant of the new session key, which replaces the old
 *   key as the session's only key, and the operation that asked
 *   still rejects with `consent_required`; a refusal or a closed window rejects with
 *   `user_rejected` whose `cause` is `4001`; a blocked window rejects with `window_blocked` and
 *   offers "Click to continue", whose click opens it; a window whose opener is cut rejects with
 *   `opener_lost` naming `same-origin-allow-popups`; a logout or an account change while the
 *   window is open settles the call without success and closes the window; no outcome falls back
 *   to a redirect, a wallet login or root signing;
 * - a consent request, a "Click to continue" and an operation captured earlier end with the
 *   context they were made in: when the App, the network, the chain, the service or the session
 *   key under the same account changes, the open request settles with `consent_required`, its
 *   window closes, the wallet's answer that still arrives is not kept, and none of them opens a
 *   window; a window that answers as it closes settles by whether that answer verifies;
 * - a grant, from the window or from recovery, is kept only when the permission id the installed
 *   `@zerodev/permissions` derives from its policy, the App's own session key and
 *   `NOT_FOR_VALIDATE_SIG` is its `permission_id` and it names this App account and key: a changed
 *   rule, value, expiry, paymaster or flag, another id, key or account, a missing paymaster pin
 *   and a serialized permission account are refused;
 * - a grant whose window return was lost is read from `GET /me/grant` with the App's Auth token
 *   for the surviving key and kept when it verifies; an absent, ended, unusable, expired or
 *   mismatched grant, a refused write of the known grant, a lost key, or a logout or a change of
 *   the account, App, network, chain, service or key during the read leave no grant, so the next
 *   covered call asks again;
 * - a logout ends the kept grant with `DELETE /me/grant` and reports its failure after the local
 *   cleanup;
 * - with a grant kept, execution, a silent operation and a captured operation still reject with
 *   `consent_required`, opening no window, calling no Privy or root account function, reaching no
 *   bundler or paymaster, and tracking no `wallet_gas_sponsored` with analytics on; a forced
 *   Review operation and both signatures open the wallet's `/review`, whose refusal rejects with
 *   `user_rejected`.
 */

import { randomBytes, randomUUID } from "node:crypto";
import {
  PolicyFlags,
  toPermissionValidator,
  WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
} from "@zerodev/permissions";
import {
  CallPolicyVersion,
  ParamCondition,
  toCallPolicy,
  toGasPolicy,
  toTimestampPolicy,
} from "@zerodev/permissions/policies";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  getAddress,
  keccak256,
  maxUint128,
  parseAbi,
} from "viem";

/** A browser page and context as Playwright 1.65.1 hands them to the runner. */
type Frame = {
  url(): string;
  waitForFunction(fn: string, arg?: unknown, options?: { timeout?: number }): Promise<unknown>;
  evaluate<R, A = unknown>(fn: string | ((arg: A) => R | Promise<R>), arg?: A): Promise<R>;
};
type Page = {
  goto(url: string): Promise<unknown>;
  click(selector: string, options: { timeout: number }): Promise<void>;
  frames(): Frame[];
  isClosed(): boolean;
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
  waitForEvent(event: "page", options: { timeout: number }): Promise<Page>;
  pages(): Page[];
  close(): Promise<void>;
  clock: {
    install(options: { time: number }): Promise<void>;
    setSystemTime(time: number): Promise<void>;
    pauseAt(time: number): Promise<void>;
    runFor(ms: number): Promise<void>;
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
  walletOrigin: string;
  hostileOrigin: string;
  service: {
    log: ServiceEntry[];
    grantPlan: Array<{ status: number; code: string }>;
    grantLookupPlan: Array<"hold" | { status: number; code: string }>;
    apps: Record<string, unknown>;
    grants: Map<string, unknown>;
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
    consentVisits: string[];
    consentPlan: Array<"page" | "coop">;
    reviewVisits: string[];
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
  cause?: unknown;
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
const APP_B = `app_${"b".repeat(32)}`;
const CHAIN_ID = 20994;
const OTHER_CHAIN_ID = 20993;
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
  await withBlankPage(env, context, step);
}

/** Runs `step` on a blank page of the App's origin beside the pages `context` has open. */
async function withBlankPage(env: Env, context: Context, step: (page: Page) => Promise<void>) {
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

const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const ENTRY_POINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";

/** The demo App's fixed policy revision, as fluent-connect-service freezes it. */
const DEMO_RULES = [
  {
    target: BLEND,
    signature: "transfer(address,uint256)",
    selector: "0xa9059cbb",
    arguments: [
      { name: "to", type: "address", equals: "account" },
      { name: "amount", type: "uint256", equals: "0" },
    ],
    native_value_per_call: "0",
    registry_entry_id: "6f0e8d2a-4b1c-4e2f-9a3b-1c2d3e4f5a6b",
  },
  {
    target: ST_BLEND,
    signature: "deposit(uint256,address)",
    selector: "0x6e553f65",
    arguments: [
      { name: "assets", type: "uint256", equals: "0" },
      { name: "receiver", type: "address", equals: "account" },
    ],
    native_value_per_call: "0",
    registry_entry_id: "7a1f9e3b-5c2d-4f3a-8b4c-2d3e4f5a6b7c",
  },
];
const DEMO_CAPS = {
  native_value_cap: { per_call: "0", per_period: "0" },
  token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
  period: "utc_day",
};

const KERNEL_REPO = "https://github.com/zerodevapp/kernel";
const PLUGINS_REPO = "https://github.com/zerodevapp/kernel-7579-plugins";

/**
 * The service's synthetic Module manifest fixture: the ZeroDev and Kernel constants the
 * permission vectors were compiled against, with made-up code hashes and commits.
 */
const FIXTURE_MANIFEST = {
  chain_id: CHAIN_ID,
  kernel_version: "0.3.3",
  entry_point_version: "0.7",
  modules: [
    ["root_validator", "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57", KERNEL_REPO],
    ["call_policy", "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2", PLUGINS_REPO],
    ["paymaster", PAYMASTER, "https://github.com/pimlicolabs/singleton-paymaster"],
    ["gas_policy", "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23", PLUGINS_REPO],
    ["entry_point", ENTRY_POINT, "https://github.com/eth-infinitism/account-abstraction"],
    ["webauthn_signer", "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3", PLUGINS_REPO],
    ["kernel_implementation", "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28", KERNEL_REPO],
    ["timestamp_policy", "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F", PLUGINS_REPO],
    ["kernel_factory", "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9", KERNEL_REPO],
  ].map(([role, address, source_repo], index) => ({
    role,
    address,
    code_hash: `0x${`f${index + 1}`.repeat(32)}`,
    source_repo,
    source_commit: `${index + 1}e`.repeat(20),
  })),
};

/** What `GET /wallet/apps/{app_id}?chain_id=` answers for the harness App. */
function demoMetadata(env: Env) {
  return {
    app_id: APP_A,
    name: "Harness App",
    logo_url: null,
    origins: [env.baseUrl],
    session_keys: true,
    chain_id: CHAIN_ID,
    policy_revision: {
      status: "active",
      revision: 1,
      rules: DEMO_RULES,
      ...DEMO_CAPS,
      max_grant_lifetime_seconds: 86_400,
      paymaster: PAYMASTER,
    },
    module_manifest: FIXTURE_MANIFEST,
  };
}

type Grant = {
  app_id: string;
  account: string;
  session_pubkey: { x: string; y: string };
  permission_id: string;
  enable_signature: string;
  validity: { valid_after: number; valid_until: number };
  [field: string]: unknown;
};

const OFFLINE = createPublicClient({
  chain: {
    id: CHAIN_ID,
    name: "offline",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [] } },
  },
  transport: custom({
    request() {
      throw new Error("the fixture wallet reaches no network");
    },
  }),
});

const DEMO_ABI = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function deposit(uint256 assets, address receiver)",
]);

/**
 * The permission id the wallet derives for the demo policy, `account` and the session key
 * `(x, y)`, with the installed `@zerodev/permissions`: the WebAuthn signer data of the key, Call
 * v0.0.4, Timestamp and Gas policies, and `flag`: `NOT_FOR_VALIDATE_SIG` as the wallet sets it.
 */
async function demoPermissionId(params: {
  account: `0x${string}`;
  x: `0x${string}`;
  y: `0x${string}`;
  validAfter: number;
  validUntil: number;
  flag: `0x${string}`;
}): Promise<string> {
  const x = BigInt(params.x);
  const y = BigInt(params.y);
  const point = [{ type: "uint256" }, { type: "uint256" }] as const;
  const validator = await toPermissionValidator(OFFLINE, {
    signer: {
      signerContractAddress: WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
      getSignerData: () =>
        encodeAbiParameters(
          [...point, { type: "bytes32" }],
          [x, y, keccak256(encodeAbiParameters(point, [x, y]))],
        ),
    } as never,
    policies: [
      toCallPolicy({
        policyVersion: CallPolicyVersion.V0_0_4,
        permissions: [
          {
            target: BLEND,
            valueLimit: 0n,
            abi: DEMO_ABI,
            functionName: "transfer",
            args: [
              { condition: ParamCondition.EQUAL, value: params.account },
              { condition: ParamCondition.EQUAL, value: 0n },
            ],
          },
          {
            target: ST_BLEND,
            valueLimit: 0n,
            abi: DEMO_ABI,
            functionName: "deposit",
            args: [
              { condition: ParamCondition.EQUAL, value: 0n },
              { condition: ParamCondition.EQUAL, value: params.account },
            ],
          },
        ],
      }),
      toTimestampPolicy({ validAfter: params.validAfter, validUntil: params.validUntil }),
      toGasPolicy({ allowed: maxUint128, enforcePaymaster: true, allowedPaymaster: PAYMASTER }),
    ],
    entryPoint: { address: ENTRY_POINT, version: "0.7" },
    kernelVersion: "0.3.3",
    flag: params.flag as never,
  });
  return validator.getIdentifier();
}

/**
 * The Session grant the wallet sends for `account` and the session key `pubkey` (`0x04 || x || y`),
 * valid from a minute before `now` for an hour, with a fresh Enable signature to tell it apart;
 * `flag` other than `NOT_FOR_VALIDATE_SIG` makes a grant whose id is consistent with that flag.
 */
async function walletGrant(
  env: Env,
  account: string,
  pubkey: string,
  now = Math.floor(Date.now() / 1000),
  flag: `0x${string}` = PolicyFlags.NOT_FOR_VALIDATE_SIG,
): Promise<Grant> {
  const x = `0x${pubkey.slice(4, 68)}` as const;
  const y = `0x${pubkey.slice(68)}` as const;
  const owner = getAddress(account);
  const validity = { valid_after: now - 60, valid_until: now + 3_600 };
  return {
    app_id: APP_A,
    app_origin: env.baseUrl,
    chain_id: CHAIN_ID,
    account: owner,
    session_pubkey: { x, y },
    revision: 1,
    policy: {
      rules: DEMO_RULES,
      ...DEMO_CAPS,
      paymaster: PAYMASTER,
      permission_flag: flag,
      ...validity,
    },
    permission_id: await demoPermissionId({
      account: owner,
      x,
      y,
      validAfter: validity.valid_after,
      validUntil: validity.valid_until,
      flag,
    }),
    enable_signature: `0x${randomBytes(65).toString("hex")}`,
    init_code: "0x",
    action: { address: "0x0000000000000000000000000000000000000000", selector: "0xe9ae5c53" },
    validity,
  };
}

/** The grant as `GET /me/grant` answers it once the wallet stored it: live and usable. */
function liveGrant(grant: Grant, change: Record<string, unknown> = {}) {
  return {
    grant_id: randomUUID(),
    status: "live",
    end_reason: null,
    usable: true,
    unusable_reason: null,
    expires_at: grant.validity.valid_until,
    remaining: { period: "utc_day", native: "0", tokens: [{ token: BLEND, amount: "0" }] },
    ...grant,
    ...change,
  };
}

const grantKey = (pubkey: string) => `${CHAIN_ID}:${pubkey.toLowerCase()}`;

type TraceEvent =
  | string
  | { event: "open" | "fetch"; url: string; blocked?: boolean }
  | { event: "result"; type: string; signature?: string }
  | { event: "log"; text: string };

/**
 * Opens the harness App with the policy registered at the service and the widget's debug
 * diagnostics on, and traces into `window.__trace` its `window.open` and `fetch` calls, every
 * `granted` and `refused` message its window receives, and its console lines; the first
 * `blockOpens` calls of `window.open` answer `null`, as a popup blocker does. The page answers a
 * fixture's `fixture:ping` after the messages that came before it, and keeps the last window it
 * opened as `window.__opened`. `harness` overrides what the harness page is given.
 */
async function openConsentApp(
  env: Env,
  context: Context,
  blockOpens = 0,
  harness: Record<string, unknown> = {},
): Promise<Page> {
  env.registerRedirect(APP_A, `${env.baseUrl}/`);
  env.service.apps[APP_A] = demoMetadata(env);
  const page = await context.newPage();
  await page.addInitScript((blocked) => {
    const traced = window as never as { __trace: TraceEvent[]; __opened: Window | null };
    traced.__trace = [];
    window.addEventListener("message", ({ data, source }) => {
      if (data?.type === "fixture:ping") {
        setTimeout(() => (source as Window).postMessage({ type: "fixture:pong" }, "*"), 0);
      } else if (data?.type === "granted" || data?.type === "refused") {
        const signature = data.grant?.enable_signature;
        traced.__trace.push({ event: "result", type: data.type, signature });
      }
    });
    for (const level of ["log", "warn", "error"] as const) {
      const write = console[level];
      console[level] = (...args: unknown[]) => {
        traced.__trace.push({ event: "log", text: args.map(String).join(" ") });
        write.apply(console, args);
      };
    }
    let left = blocked as number;
    const open = window.open;
    window.open = function (this: Window, ...args: Parameters<typeof window.open>) {
      const url = String(args[0] ?? "");
      if (left > 0) {
        left -= 1;
        traced.__trace.push({ event: "open", url, blocked: true });
        return null;
      }
      traced.__trace.push({ event: "open", url });
      traced.__opened = open.apply(this, args);
      return traced.__opened;
    } as typeof window.open;
    const fetchOriginal = window.fetch;
    window.fetch = function (this: Window, ...args: Parameters<typeof fetch>) {
      const [input] = args;
      traced.__trace.push({
        event: "fetch",
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      });
      return fetchOriginal.apply(this, args);
    } as typeof fetch;
  }, blockOpens);
  await page.addInitScript(
    (config) => {
      (window as never as { __HARNESS__: unknown }).__HARNESS__ = config;
    },
    { ...optIn(env), debugLogging: true, ...harness },
  );
  await page.goto(`${env.baseUrl}/`);
  await waitReady(page);
  return page;
}

/** The console lines of the page that contain `text`. */
async function logged(page: Page, text: string): Promise<string[]> {
  return (await read<TraceEvent[]>(page, "trace")).flatMap((event) =>
    typeof event === "object" && event.event === "log" && event.text.includes(text)
      ? [event.text]
      : [],
  );
}

/** How many Session grant recoveries the page has finished, kept or not. */
async function recoveries(page: Page): Promise<number> {
  return (
    (await logged(page, "the Session grant recovery finished")).length +
    (await logged(page, "the Session grant could not be recovered")).length
  );
}

/** Waits until the page has finished `count` Session grant recoveries. */
async function recoveryFinished(page: Page, count = 1) {
  await until(
    async () => (await recoveries(page)) >= count,
    15_000,
    `the page finishes ${count} Session grant recoveries`,
  );
}

/**
 * Waits until the App page has handled every message `target` posted before this call: browsers
 * deliver one window's messages in order, and the page answers the ping in a later task.
 */
async function roundTrip(target: Page | Frame) {
  await target.evaluate(() =>
    (window as never as { __roundTrip(): Promise<unknown> }).__roundTrip(),
  );
}

/** Waits until the App page reads the last window it opened as closed. */
async function openedReadsClosed(page: Page) {
  await page.waitForFunction("window.__opened === null || window.__opened.closed");
}

/** Makes the consent page post `message` to the App only as its window goes away. */
async function postOnLeave(env: Env, popup: Page, message: unknown) {
  await popup.evaluate(
    ([data, origin]) =>
      (window as never as { __postOnLeave(m: unknown, o: unknown): void }).__postOnLeave(
        data,
        origin,
      ),
    [message, env.baseUrl] as const,
  );
}

/** Waits until the App page has received the result carrying `grant`. */
async function resultArrived(page: Page, grant: Grant, expectation: string) {
  await until(
    async () =>
      (await read<TraceEvent[]>(page, "trace")).some(
        (event) =>
          typeof event === "object" &&
          event.event === "result" &&
          event.signature === grant.enable_signature,
      ),
    10_000,
    expectation,
  );
}

async function keepsNoGrant(page: Page, expectation: string) {
  check(!(await storageText(page)).includes("fluent:session-grant:"), expectation);
}

/** Removes every record of the origin's IndexedDB, from another page of `context`. */
async function loseKeys(env: Env, context: Context) {
  await withBlankPage(env, context, async (page) => {
    await page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        await new Promise((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const stores = Array.from(db.objectStoreNames);
            const transaction = db.transaction(stores, "readwrite");
            for (const store of stores) transaction.objectStore(store).clear();
            transaction.oncomplete = () => {
              db.close();
              resolve(null);
            };
            transaction.onerror = () => reject(transaction.error);
          };
        });
      }
    });
    check((await scanKeys(page)).length === 0, "the browser lost the session key");
  });
}

/** What changes under a page whose consent or recovery is still out. */
type ContextChange = "app" | "network" | "chain" | "service" | "key" | "key-loss";

/**
 * A connected App page whose context a scenario changes with `change`. The App, the network and
 * the session key change through the public widget: a new `config`, or, for the key, another tab
 * that finds the key gone and records a new one under the same account. The chain alone and the
 * service alone change through the session hook (see `sessionKeysHarness.tsx`), with the account
 * logged in on both chains. `beforeOpen` runs once the account and key are known, before the page
 * that the scenario observes loads.
 */
async function changingPage(
  env: Env,
  kind: ContextChange,
  beforeOpen: (session: { accountId: string; pubkey: string }) => Promise<void> = async () => {},
) {
  env.service.accounts.push(ACCOUNT("7"), ACCOUNT("7"));
  const context = await env.newContext();
  let page = await openConsentApp(env, context);
  await connectWithPolicy(env, page);
  const session = {
    accountId: String(await account(page)),
    pubkey: await currentKey(page, "after opt-in login"),
  };
  await recoveryFinished(page);
  if (kind === "chain" || kind === "service") {
    await page.close();
    if (kind === "chain") {
      const core = await corePage(env, context);
      const other = await coreLogin(env, core, OTHER_CHAIN_ID);
      check(
        other?.account.toLowerCase() === session.accountId,
        "the same account is logged in on the other chain",
        other?.account,
      );
      await core.close();
    }
    await beforeOpen(session);
    const policies = env.service.requests(`GET /wallet/apps/${APP_A}`).length;
    page = await openConsentApp(env, context, 0, {
      hook: {
        module: env.coreModule("../widget/hooks/useSessionKeyAuth.ts"),
        logger: env.coreModule("debugLogger.ts"),
        settings: {
          appId: APP_A,
          publicApiUrl: env.serviceBase,
          renewalOffsetSeconds: 60,
          chainId: CHAIN_ID,
          redirectUri: `${env.baseUrl}/`,
          walletLoginUrl: env.walletLoginUrl,
        },
      },
    });
    await until(
      () => env.service.requests(`GET /wallet/apps/${APP_A}`).length > policies,
      10_000,
      "the session hook reads the App's policy",
    );
  } else {
    await beforeOpen(session);
    await page.reload();
    await waitReady(page);
  }
  await waitStatus(page, "connected", "the App account is restored");
  const setConfig = async (change: Record<string, unknown>) => {
    await page.evaluate((value) => {
      (window as never as { __harness: { setConfig(v: unknown): void } }).__harness.setConfig(
        value,
      );
    }, change);
    const refused = await read<string | null>(page, "renderError");
    if (refused) fail(`the page renders after the ${kind} change`, refused);
  };
  const change = async () => {
    if (kind === "app") await setConfig({ appId: APP_B });
    else if (kind === "network") await setConfig({ network: "mainnet", sessionKeys: false });
    else if (kind === "chain") await setConfig({ chainId: OTHER_CHAIN_ID });
    else if (kind === "service") {
      await setConfig({ publicApiUrl: env.serviceBase.replace("/v1", "/v2") });
    } else await loseKeys(env, context);
    if (kind === "key") {
      const other = await openConsentApp(env, context);
      await waitStatus(other, "connected", "another tab restores the same account");
      check((await account(other)) === session.accountId, "the account stays the same");
      const fresh = await currentKey(other, "after the key was replaced");
      check(fresh !== session.pubkey, "the other tab records a new session key", fresh);
    }
  };
  return { context, page, change, ...session };
}

/**
 * The wallet's answer to a consent request that the page's context changed under reaches the App
 * after that change, is dropped, and the operation that asked settles without success.
 */
async function pendingConsentDropped(env: Env, kind: ContextChange) {
  const { context, page, change, accountId, pubkey } = await changingPage(env, kind);
  await recoveryFinished(page);
  await read(page, "captureTransfer");
  const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
  if (!popup) fail("a covered call opens the consent window");
  const grant = await walletGrant(env, accountId, requestedKey(await readyAndRequest(popup)));
  await postOnLeave(env, popup, { v: 1, type: "granted", grant });
  check(
    (await read<Settled[]>(page, "clicks"))[0]?.pending === true,
    "the covered call waits for the wallet before the change",
  );
  await change();
  expectCode(
    await clickResult(page, 0),
    ["consent_required"],
    `a ${kind} change settles the open consent request without success`,
  );
  await until(() => popup.isClosed(), 5_000, `a ${kind} change closes the consent window`);
  await resultArrived(page, grant, `the old wallet answer arrives after the ${kind} change`);
  await keepsNoGrant(page, `the old wallet answer is not kept after a ${kind} change`);
  const opened = opens(await read<TraceEvent[]>(page, "trace")).length;
  const captured = await call(page, "executeCaptured");
  check(!captured.ok && !captured.pending, "the call captured before the change rejects", captured);
  check(
    opens(await read<TraceEvent[]>(page, "trace")).length === opened,
    `a call captured before the ${kind} change opens no window after it`,
  );
  await keepsNoGrant(page, `nothing is kept once later calls settled after a ${kind} change`);
  return { context, page, accountId, pubkey };
}

/** A lookup held across a change of the page's context restores nothing once it is answered. */
async function pendingRecoveryDropped(env: Env, kind: ContextChange) {
  let before = 0;
  const { page, change, pubkey } = await changingPage(env, kind, async (session) => {
    const grant = await walletGrant(env, session.accountId, session.pubkey);
    env.service.grants.set(grantKey(session.pubkey), liveGrant(grant));
    env.service.grantLookupPlan.push("hold");
    before = env.service.requests("GET /me/grant").length;
  });
  await until(
    () => env.service.requests("GET /me/grant").length > before,
    10_000,
    "a restored session reads GET /me/grant",
  );
  check((await recoveries(page)) === 0, "the recovery waits for the held lookup");
  await change();
  if (kind === "key") {
    // The new key's own recovery finds no grant; the held one is the next to finish.
    await recoveryFinished(page);
    check(
      env.service
        .requests("GET /me/grant")
        .slice(before + 1)
        .every((entry) => new URL(entry.url).searchParams.get("pubkey")?.toLowerCase() !== pubkey),
      "no lookup after the change names the replaced key",
    );
  }
  const finished = await recoveries(page);
  env.service.release();
  await recoveryFinished(page, finished + 1);
  await keepsNoGrant(page, `a grant answered after a ${kind} change is not kept`);
}

/**
 * Logs in and waits until the widget has read the App's policy for its chain. The page's own
 * Session grant recovery may still be out then: a scenario that counts or holds `GET /me/grant`
 * awaits `recoveryFinished` first, or that recovery's lookup is taken for the one it waits for.
 */
async function connectWithPolicy(env: Env, page: Page) {
  await login(env, page);
  await awaitPolicyRead(env);
}

/**
 * Gives the widget up to 10 s to read the App's policy, so a click is judged on it; it does not
 * fail, so each scenario fails on the behaviour it is about. `policyRead` asserts the read.
 */
async function awaitPolicyRead(env: Env) {
  await policyRead(env).catch(() => {});
}

async function policyRead(env: Env) {
  await until(
    () =>
      env.service
        .requests(`GET /wallet/apps/${APP_A}`)
        .some((entry) => new URL(entry.url).searchParams.get("chain_id") === String(CHAIN_ID)),
    10_000,
    "once the App account is connected, the widget reads the App's policy from GET /wallet/apps/{app_id}?chain_id=",
  );
}

const opens = (events: TraceEvent[]) =>
  events.filter(
    (event): event is { event: "open"; url: string; blocked?: boolean } =>
      typeof event === "object" && event.event === "open",
  );

/**
 * Runs `action` and answers the window it opened in `context`, or `null` after 5 s; a window that
 * must not open is asserted with `clickOpensNoWindow`, which waits for no time to pass.
 */
async function popupFrom(context: Context, action: () => Promise<unknown>): Promise<Page | null> {
  const next = context.waitForEvent("page", { timeout: 5_000 }).catch(() => null);
  await action();
  const popup = await next;
  if (popup) {
    await popup
      .waitForFunction("typeof window.__post === 'function'", undefined, { timeout: 10_000 })
      .catch(() => {});
  }
  return popup;
}

/** Clicks a harness button through the browser: a trusted click with user activation. */
async function clickButton(page: Page, id: string) {
  await page.click(`#${id}`, { timeout: 10_000 });
}

/** The settled result of the `index`-th button click, waiting up to `timeout` for it. */
async function clickResult(page: Page, index: number, timeout = 15_000): Promise<Settled> {
  let last: Settled | undefined;
  await until(
    async () => {
      last = (await read<Settled[]>(page, "clicks"))[index];
      return Boolean(last && !last.pending);
    },
    timeout,
    `button click ${index + 1} settles`,
    () => last,
  );
  return last as Settled;
}

const clickCount = async (page: Page) => (await read<Settled[]>(page, "clicks")).length;

/** Posts `message` from the fixture page `target` (a window or a frame) to its opener or parent. */
async function post(target: Page | Frame, message: unknown, targetOrigin = "*") {
  await target.evaluate(
    ([data, origin]) =>
      (window as never as { __post(m: unknown, o: unknown): void }).__post(data, origin),
    [message, targetOrigin] as const,
  );
}

type Received = {
  origin: string;
  data: { type?: string; [field: string]: unknown };
  fromPeer: boolean;
};

async function received(target: Page | Frame): Promise<Received[]> {
  return await target.evaluate(() => (window as never as { __received: Received[] }).__received);
}

const consentRequests = async (target: Page | Frame) =>
  (await received(target)).filter((message) => message.data?.type === "consent_request");

/** Plays the wallet's `ready` and waits for the App's one `consent_request`; returns it. */
async function readyAndRequest(popup: Page): Promise<Received> {
  await post(popup, { v: 1, type: "ready" });
  let requests: Received[] = [];
  await until(
    async () => {
      requests = await consentRequests(popup);
      return requests.length > 0;
    },
    10_000,
    "the App answers the window's ready with a consent_request",
  );
  return requests[0];
}

/** Plays the wallet's Review: posts `ready`, answers the App's one `review_request` with `reply`, and returns it. */
async function reviewThroughWindow(popup: Page, reply: unknown): Promise<Received> {
  await post(popup, { v: 1, type: "ready" });
  let requests: Received[] = [];
  await until(
    async () => {
      requests = (await received(popup)).filter(({ data }) => data?.type === "review_request");
      return requests.length > 0;
    },
    10_000,
    "the App answers the Review window's ready with a review_request",
  );
  await post(popup, reply);
  return requests[0];
}

const REVIEW_REFUSED = { v: 1, type: "refused", code: 4001 };

/**
 * The session key a `consent_request` names, as the uncompressed point `0x04…` in lowercase: the
 * new key the widget made for that window, which the wallet's grant is given to.
 */
function requestedKey(request: Received): string {
  const { x, y } = (request.data.session_pubkey ?? {}) as { x?: string; y?: string };
  return `0x04${String(x).slice(2)}${String(y).slice(2)}`.toLowerCase();
}

/** The known grant record a logout deletes at the service, for the App account. */
async function knownGrant(page: Page, accountId: string): Promise<{ pubkey?: string } | null> {
  const raw = await page.evaluate(
    (key) => localStorage.getItem(key),
    `fluent:session-grant:v1:${APP_A}:${accountId.toLowerCase()}:${CHAIN_ID}`,
  );
  try {
    return raw ? (JSON.parse(raw) as { pubkey?: string }) : null;
  } catch {
    return null;
  }
}

async function currentKey(page: Page, where: string): Promise<string> {
  return String(expectOneDurableKey(await scanKeys(page), where).pubHex);
}

/**
 * Logs in, opens the consent window from a covered click and plays the wallet granting the
 * session key; returns the grant once the widget keeps it as the known grant.
 */
async function grantThroughWindow(env: Env, context: Context, page: Page) {
  const accountId = String(await account(page));
  const old = await currentKey(page, "before consent");
  const index = await clickCount(page);
  const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
  if (!popup) fail("a covered click opens the consent window");
  const pubkey = requestedKey(await readyAndRequest(popup));
  check(pubkey !== old, "the consent_request names a new session key, not the current one");
  const grant = await walletGrant(env, accountId, pubkey);
  env.service.grants.set(grantKey(pubkey), liveGrant(grant));
  await post(popup, { v: 1, type: "granted", grant }, env.baseUrl);
  await popup.close();
  await clickResult(page, index);
  await until(
    async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === pubkey,
    10_000,
    "a granted result from the opened window is kept as the session key's known grant",
  );
  check(
    (await currentKey(page, "after the grant is kept")) === pubkey,
    "the granted key becomes the session's only key once its grant is kept: the old key is deleted",
  );
  return { grant, pubkey, accountId };
}

/**
 * Clicks a button and answers its settled result, after checking the click opened no window: the
 * App's `window.open` calls and the context's pages are the same once the call has settled.
 */
async function clickOpensNoWindow(
  context: Context,
  page: Page,
  button: string,
  expectation: string,
): Promise<Settled> {
  const index = await clickCount(page);
  const opened = opens(await read<TraceEvent[]>(page, "trace")).length;
  const pages = context.pages().length;
  await clickButton(page, button);
  const result = await clickResult(page, index);
  check(
    opens(await read<TraceEvent[]>(page, "trace")).length === opened &&
      context.pages().length === pages,
    `${expectation}: no window opens and window.open is not called`,
    await read(page, "trace"),
  );
  return result;
}

/** Clicks a covered call and checks it opens no window and rejects with `consent_required`. */
async function expectNoWindowAndConsentRequired(
  context: Context,
  page: Page,
  button: string,
  expectation: string,
) {
  expectCode(
    await clickOpensNoWindow(context, page, button, expectation),
    ["consent_required"],
    expectation,
  );
}

/** Clicks a covered call and checks it opens the consent window: no grant is kept. */
async function expectConsentAskedAgain(context: Context, page: Page, expectation: string) {
  const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
  check(popup, expectation);
  return popup as Page;
}

/** Where a consent attempt starts from: what a redirect or a login fallback would change. */
function fallbackMark(env: Env, page: Page) {
  return { url: page.url(), logins: env.wallet.visits.length };
}

/**
 * What the built entry called since the page loaded, as the runner's `boundaryRecorder` noted it:
 * the packages it loaded, the Privy and root account functions it called, and the analytics
 * events it captured.
 */
type BoundaryCalls = { loaded: string[]; calls: string[]; tracked: string[] };

async function boundaryCalls(page: Page): Promise<BoundaryCalls> {
  return await page.evaluate(() => (window as never as { __boundary: BoundaryCalls }).__boundary);
}

/**
 * No redirect consent or wallet login followed the attempt `mark` started, and since the page
 * loaded nothing signed as root, was sponsored or executed: no call of a Privy or root account
 * function, no Privy, bundler or paymaster request, no Privy frame or storage entry, no
 * `wallet_gas_sponsored` event, and none of the diagnostics an execution writes.
 */
async function expectNoFallback(
  env: Env,
  page: Page,
  mark: ReturnType<typeof fallbackMark>,
  expectation: string,
) {
  const now = fallbackMark(env, page);
  check(
    now.url === mark.url && now.logins === mark.logins,
    `${expectation}: nothing falls back to a redirect or a wallet login`,
    { before: mark, after: now },
  );
  const { loaded, calls, tracked } = await boundaryCalls(page);
  check(
    loaded.includes("@privy-io/react-auth") && loaded.includes("@zerodev/sdk"),
    "the page's Privy and root account functions are recorded",
    loaded,
  );
  check(
    calls.length === 0,
    `${expectation}: zero calls that initialize or sign through Privy or the root account`,
    calls,
  );
  check(
    !tracked.includes("wallet_gas_sponsored"),
    `${expectation}: zero wallet_gas_sponsored events`,
    tracked,
  );
  const requests = env.external.filter((entry) => ROOT_AND_SPONSORSHIP.test(entry.url));
  check(requests.length === 0, `${expectation}: zero root and sponsorship requests`, requests);
  const frames = page.frames().filter((frame) => ROOT_AND_SPONSORSHIP.test(frame.url()));
  const entries = await page.evaluate(() => [
    ...Object.keys(localStorage),
    ...Object.keys(sessionStorage),
  ]);
  check(
    frames.length === 0 && !entries.some((key) => /privy/i.test(key)),
    `${expectation}: zero Privy initializations`,
    { frames: frames.map((frame) => frame.url()), entries },
  );
  const timings = [
    ...(await logged(page, "[fluent execution")),
    ...(await logged(page, "[fluent inclusion")),
  ];
  check(timings.length === 0, `${expectation}: zero execution timing diagnostics`, timings);
  const executed = (await read<Settled[]>(page, "clicks")).filter((click) => click.ok);
  check(executed.length === 0, `${expectation}: zero executed operations`, executed);
}

function expectUserRejected(result: Settled, expectation: string) {
  expectCode(result, ["user_rejected"], expectation);
  check(result.cause === 4001, `${expectation}, with the rejection 4001 as its cause`, result);
}

/** Deletes every IndexedDB database of the App's origin, as a browser evicting site data does. */
async function evictKeys(page: Page) {
  await page.evaluate(async () => {
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const name = info.name;
      await new Promise((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve(null);
      });
    }
  });
}

const ROOT_AND_SPONSORSHIP = /privy|zerodev|bundler|paymaster|sponsor/i;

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

  async "expired-login-reported-then-cleared"(env) {
    const context = await env.newContext();
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openConsentApp(env, context, 0, {
      hook: {
        module: env.coreModule("../widget/hooks/useSessionKeyAuth.ts"),
        logger: env.coreModule("debugLogger.ts"),
        settings: {
          appId: APP_A,
          publicApiUrl: env.serviceBase,
          renewalOffsetSeconds: 60,
          chainId: CHAIN_ID,
          redirectUri: `${env.baseUrl}/`,
          walletLoginUrl: env.walletLoginUrl,
        },
      },
    });
    // A 204 from the wallet cancels the navigation, so the tab stays on the App page.
    await page.route(`${env.walletLoginUrl}**`, (route) => route.fulfill({ status: 204 }));
    const attempt = async () =>
      await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("fluent:session-login:v1") ?? "{}"),
      );
    const loginError = async () => await read<string | null>(page, "loginError");
    const started = await read<Promise<Settled>>(page, "startLogin");
    check(started.ok, "the first login attempt starts", started);
    const { state, verifier } = await attempt();
    check(
      typeof state === "string" && typeof verifier === "string" && verifier.length >= 43,
      "the App page holds the attempt's state and verifier",
    );
    const keysBefore = (await scanKeys(page)).length;
    await context.clock.setSystemTime(start + 600_001 + 5_000);
    await page.goto(`${env.baseUrl}/?code=expired-code&state=${state}`);
    await waitReady(page);
    await until(
      async () => (await loginError()) === "Your login took too long. Log in again to continue.",
      10_000,
      "an expired callback sets loginError to say the login took too long",
      () => page.url(),
    );
    check(
      (await read(page, "status")) === "disconnected" &&
        (await scanKeys(page)).length <= keysBefore,
      "an expired callback without a stored session makes no session key",
    );
    const message = String(await loginError());
    check(
      !["expired-code", state, verifier].some((secret) => message.includes(secret)),
      "the message names no code, state or verifier",
    );
    check(
      env.service.requests("POST /auth/token").length === 0,
      "the expired code is not redeemed",
    );
    // The second navigation is cancelled too, so the cleared message is read on the App page.
    const again = await read<Promise<Settled>>(page, "startLogin");
    check(again.ok, "a new login attempt starts", again);
    await until(
      async () => (await loginError()) === null,
      5_000,
      "a new attempt clears the message before the tab leaves for the wallet",
      () => loginError(),
    );
    check((await attempt()).state !== state, "the new attempt stores a fresh state");
  },

  async "expired-login-repairs-stored-key"(env) {
    // source-core: the stored session is made through the core modules, then the hook restores it.
    const context = await env.newContext();
    const start = Date.now();
    await context.clock.install({ time: start });
    const core = await corePage(env, context);
    const stored = await coreLogin(env, core, CHAIN_ID);
    check(stored, "a completed login stores the App's credentials", stored);
    await core.close();
    const page = await openConsentApp(env, context, 0, {
      hook: {
        module: env.coreModule("../widget/hooks/useSessionKeyAuth.ts"),
        logger: env.coreModule("debugLogger.ts"),
        settings: {
          appId: APP_A,
          publicApiUrl: env.serviceBase,
          renewalOffsetSeconds: 60,
          chainId: CHAIN_ID,
          redirectUri: `${env.baseUrl}/`,
          walletLoginUrl: env.walletLoginUrl,
        },
      },
    });
    await waitStatus(page, "connected", "the hook restores the stored session");
    // A 204 from the wallet cancels the navigation, so the tab stays on the App page.
    await page.route(`${env.walletLoginUrl}**`, (route) => route.fulfill({ status: 204 }));
    const started = await read<Promise<Settled>>(page, "startLogin");
    check(started.ok, "a new login attempt starts", started);
    const { state } = await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("fluent:session-login:v1") ?? "{}"),
    );
    await loseKeys(env, context);
    await context.clock.setSystemTime(start + 600_001 + 5_000);
    await page.goto(`${env.baseUrl}/?code=expired-code&state=${state}`);
    await waitReady(page);
    await until(
      async () =>
        (await read<string | null>(page, "loginError")) ===
        "Your login took too long. Log in again to continue.",
      10_000,
      "an expired callback sets loginError to say the login took too long",
    );
    await waitStatus(page, "connected", "the stored session stays restored");
    await until(
      async () => (await scanKeys(page)).length > 0,
      10_000,
      "an expired callback still repairs the stored session's lost key",
    );
    expectOneDurableKey(await scanKeys(page), "after the expired callback");
    check(
      (await read<string | null>(page, "loginError")) ===
        "Your login took too long. Log in again to continue.",
      "the repair keeps the expiry message",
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
  async "consent-bind-opens-in-the-click"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const appUrl = page.url();
    const traced = (await read<TraceEvent[]>(page, "trace")).length;
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    check(popup, "a covered call with no live grant opens a window from the click");
    const events = (await read<TraceEvent[]>(page, "trace")).slice(traced);
    const start = events.indexOf("click:start");
    const end = events.indexOf("click:end");
    const open = events.findIndex((event) => typeof event === "object" && event.event === "open");
    check(
      start >= 0 && start < open && open < end,
      "window.open is called inside the click, before the click handler returns",
      events,
    );
    check(
      !events
        .slice(start, open)
        .some((event) => typeof event === "object" && event.event === "fetch"),
      "nothing is fetched between the click and window.open",
      events,
    );
    const opened = new URL((events[open] as { url: string }).url, env.baseUrl);
    check(
      opened.origin === env.walletOrigin && opened.pathname === "/consent",
      "the window opens the wallet's /consent",
      opened.href,
    );
    const secrets = [pubkey.slice(4), pubkey.slice(4, 68), pubkey.slice(68), accountId.slice(2)];
    const urls = [opened.href, ...env.wallet.consentVisits, (popup as Page).url()];
    check(
      urls.every((url) => secrets.every((secret) => !url.toLowerCase().includes(secret))),
      "no URL of the consent window names the session key or the account",
      urls,
    );
    check(page.url() === appUrl, "the App page is not navigated by a covered call", page.url());
    await (popup as Page).close();
    await clickResult(page, 0);
    const again = await popupFrom(context, () => clickButton(page, "covered-deposit"));
    check(again, "another call the policy covers opens the consent window too");
  },

  async "consent-bind-uncovered-call-opens-review-not-consent"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await login(env, page);
    await policyRead(env);
    check(
      opens(await read<TraceEvent[]>(page, "trace")).length === 0 &&
        env.wallet.consentVisits.length === 0,
      "a login opens no consent window",
      await read(page, "trace"),
    );
    const index = await clickCount(page);
    const popup = await popupFrom(context, () => clickButton(page, "uncovered"));
    if (!popup) fail("a call the policy does not cover opens the wallet's Review window");
    check(
      new URL(popup.url()).pathname === "/review" && env.wallet.consentVisits.length === 0,
      "a call the policy does not cover opens /review in the click and never the consent page",
      { url: popup.url(), consentVisits: env.wallet.consentVisits },
    );
    const request = await reviewThroughWindow(popup, {
      v: 1,
      type: "reviewed",
      user_op_hash: `0x${"aa".repeat(32)}`,
      transaction_hash: `0x${"bb".repeat(32)}`,
    });
    const calls = request.data.calls as Array<{ to: string; value: string; data: string }>;
    check(
      request.fromPeer &&
        String(request.data.account).toLowerCase() === (await account(page)) &&
        calls.length === 1 &&
        calls[0].to.toLowerCase() === "0x000000000000000000000000000000000000dead" &&
        calls[0].value === "0x0" &&
        calls[0].data === "0x",
      "the review_request names the App account and the call, its value as a hex quantity",
      request,
    );
    const result = await clickResult(page, index);
    check(result.ok, "the call resolves with the operation the wallet's Review sent", result);
  },

  async "consent-bind-request-to-opened-wallet-window"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("a covered call opens the consent window");
    await roundTrip(popup);
    check(
      (await consentRequests(popup)).length === 0,
      "the App sends no consent_request before the window's ready",
      await received(popup),
    );
    const request = await readyAndRequest(popup);
    check(
      request.origin === env.baseUrl && request.fromPeer,
      "the consent_request comes from the App window that opened it",
      request,
    );
    const data = request.data as Record<string, unknown>;
    check(
      Object.keys(data).sort().join() ===
        ["account", "app_id", "chain_id", "session_pubkey", "type", "v"].join() &&
        data.v === 1 &&
        data.app_id === APP_A &&
        data.chain_id === CHAIN_ID &&
        String(data.account).toLowerCase() === accountId &&
        /^0x04[0-9a-f]{128}$/.test(requestedKey(request)),
      "the consent_request names exactly the App, chain, account and session key",
      data,
    );
    const keys = pubkeys(await scanKeys(page));
    check(
      requestedKey(request) !== pubkey &&
        keys.includes(pubkey) &&
        keys.includes(requestedKey(request)),
      "the consent_request names a new session key, kept beside the current one until its grant is",
      { requested: requestedKey(request), keys },
    );
    await roundTrip(popup);
    check(
      (await consentRequests(popup)).length === 1,
      "the App sends one consent_request for one ready",
      await received(popup),
    );
  },

  async "consent-bind-ignores-forged-responses"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("a covered call opens the consent window");
    await readyAndRequest(popup);
    const grant = await walletGrant(env, accountId, pubkey);
    for (const source of [`${env.hostileOrigin}/frame`, `${env.walletOrigin}/consent`]) {
      await page.evaluate(
        (src) =>
          new Promise((resolve) => {
            const frame = document.createElement("iframe");
            frame.src = src;
            frame.onload = () => resolve(null);
            document.body.append(frame);
          }),
        source,
      );
      const frame = page.frames().find((candidate) => candidate.url() === source);
      if (!frame) fail(`the forging frame ${source} loads`);
      await frame.waitForFunction("typeof window.__post === 'function'");
      await post(frame, { v: 1, type: "granted", grant });
      await post(frame, { v: 1, type: "refused", code: 4001 });
      await roundTrip(frame);
    }
    check(
      (await knownGrant(page, accountId)) === null,
      "a grant posted by a hostile frame or another wallet-origin frame is not kept",
    );
    check(
      (await read<Settled[]>(page, "clicks"))[0]?.pending === true,
      "a refusal posted by another frame does not settle the covered call",
      await read(page, "clicks"),
    );
    await popup.goto(`${env.hostileOrigin}/consent`);
    await popup.waitForFunction("typeof window.__post === 'function'");
    await post(popup, { v: 1, type: "granted", grant });
    await roundTrip(popup);
    check(
      (await knownGrant(page, accountId)) === null,
      "a grant posted by the window after it left the wallet origin is not kept",
    );
  },

  async "consent-bind-ignores-replaced-and-stale-windows"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const first = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!first) fail("a covered call opens the consent window");
    const late = await walletGrant(env, accountId, requestedKey(await readyAndRequest(first)));
    await postOnLeave(env, first, { v: 1, type: "granted", grant: late });
    // A second covered call while the window is open shares it: one page-local consent prompt.
    const opened = opens(await read<TraceEvent[]>(page, "trace")).length;
    const joined = await popupFrom(context, () => clickButton(page, "covered-deposit"));
    check(
      !joined && opens(await read<TraceEvent[]>(page, "trace")).length === opened,
      "a second covered click while the window is open opens no other window",
      await read(page, "trace"),
    );
    check(
      (await read<Settled[]>(page, "clicks")).every((click) => click.pending === true),
      "both covered calls wait on the one window",
      await read(page, "clicks"),
    );
    await roundTrip(first);
    check(
      (await consentRequests(first)).length === 1,
      "the shared window receives no second consent_request",
      await received(first),
    );
    // Away and back: the open request ends and a later click replaces its window.
    const setConfig = (change: Record<string, unknown>) =>
      page.evaluate((value) => {
        (window as never as { __harness: { setConfig(v: unknown): void } }).__harness.setConfig(
          value,
        );
      }, change);
    await setConfig({ appId: APP_B });
    await setConfig({ appId: APP_A });
    for (const index of [0, 1]) {
      expectCode(
        await clickResult(page, index),
        ["consent_required"],
        `away and back settles shared covered call ${index + 1} without success`,
      );
    }
    await resultArrived(page, late, "the replaced window's answer arrives as it closes");
    await waitStatus(page, "connected", "the App account is restored after away and back");
    await awaitPolicyRead(env);
    const second = await popupFrom(context, () => clickButton(page, "covered-deposit"));
    if (!second) fail("a covered click after away and back opens a new consent window");
    await roundTrip(second);
    check(
      (await knownGrant(page, accountId)) === null,
      "a grant from a window a later request replaced is not kept",
    );
    const replacing = requestedKey(await readyAndRequest(second));
    check(replacing !== pubkey, "the replacing window asks for a new session key");
    const grant = await walletGrant(env, accountId, replacing);
    await post(second, { v: 1, type: "granted", grant }, env.baseUrl);
    await until(
      async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === replacing,
      10_000,
      "a grant from the window that replaced it is kept",
    );

    const staleContext = await env.newContext();
    const stalePage = await openConsentApp(env, staleContext);
    await connectWithPolicy(env, stalePage);
    const staleAccount = String(await account(stalePage));
    const staleKey = await currentKey(stalePage, "after opt-in login");
    const stale = await popupFrom(staleContext, () => clickButton(stalePage, "covered-transfer"));
    if (!stale) fail("a covered call opens the consent window");
    const staleRequested = requestedKey(await readyAndRequest(stale));
    check(staleRequested !== staleKey, "the stale window asks for a new session key");
    const staleGrant = await walletGrant(env, staleAccount, staleRequested);
    await postOnLeave(env, stale, { v: 1, type: "granted", grant: staleGrant });
    const out = await call(stalePage, "disconnect");
    check(out.ok, "the logout succeeds while the consent window is open", out);
    await resultArrived(stalePage, staleGrant, "the window of the ended session still answers");
    await clickResult(stalePage, 0);
    await keepsNoGrant(stalePage, "a grant from the window of a session that ended is not kept");
  },

  async "consent-bind-drops-answer-after-app-change"(env) {
    await pendingConsentDropped(env, "app");
  },

  async "consent-bind-drops-answer-after-network-change"(env) {
    await pendingConsentDropped(env, "network");
  },

  async "consent-bind-drops-answer-after-chain-change"(env) {
    await pendingConsentDropped(env, "chain");
  },

  async "consent-bind-drops-answer-after-service-change"(env) {
    await pendingConsentDropped(env, "service");
  },

  async "consent-bind-drops-answer-after-key-change"(env) {
    const { context, page, accountId, pubkey } = await pendingConsentDropped(env, "key");
    const fresh = await currentKey(page, "after the key was replaced");
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("the next covered call asks consent for the new key");
    const request = await readyAndRequest(popup);
    const asked = requestedKey(request);
    check(
      asked !== fresh && asked !== pubkey,
      "the next consent_request names a new session key, neither the replaced nor the current one",
      request.data,
    );
    const old = await walletGrant(env, accountId, pubkey);
    await post(popup, { v: 1, type: "granted", grant: old }, env.baseUrl);
    await roundTrip(popup);
    await keepsNoGrant(page, "a grant for the replaced key is not kept from the new window");
    await post(
      popup,
      { v: 1, type: "granted", grant: await walletGrant(env, accountId, asked) },
      env.baseUrl,
    );
    await until(
      async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === asked,
      10_000,
      "a grant for the new key is kept",
    );
  },

  async "consent-settle-refusal-and-close-are-user-rejected"(env) {
    const context = await env.newContext();
    await context.clock.install({ time: Date.now() });
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const mark = fallbackMark(env, page);
    const refusing = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!refusing) fail("a covered call opens the consent window");
    await readyAndRequest(refusing);
    await post(refusing, { v: 1, type: "refused", code: 4001 }, env.baseUrl);
    expectUserRejected(
      await clickResult(page, 0),
      "a refusal from the consent window rejects the covered call with user_rejected",
    );
    const closing = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!closing) fail("the next covered call opens the consent window again");
    await readyAndRequest(closing);
    await closing.close();
    await openedReadsClosed(page);
    await context.clock.runFor(2_000);
    expectUserRejected(
      await clickResult(page, 1),
      "closing the consent window rejects the covered call with user_rejected within 2 s",
    );
    const early = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!early) fail("the next covered call opens the consent window again");
    // The person closes it by hand, seconds after it opened, before the wallet page sent ready.
    await context.clock.runFor(3_000);
    await early.close();
    await openedReadsClosed(page);
    await context.clock.runFor(2_000);
    expectUserRejected(
      await clickResult(page, 2),
      "closing the consent window before its ready rejects the covered call with user_rejected",
    );
    check(
      (await knownGrant(page, accountId)) === null,
      "a refused or closed consent keeps no grant",
    );
    await expectNoFallback(env, page, mark, "after a refused and a closed consent window");
  },

  async "consent-settle-blocked-window-click-to-continue"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context, 1);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const mark = fallbackMark(env, page);
    await clickButton(page, "covered-transfer");
    expectCode(
      await clickResult(page, 0),
      ["window_blocked"],
      "a covered call whose window is blocked rejects with window_blocked",
    );
    check(
      env.wallet.consentVisits.length === 0 && context.pages().length === 1,
      "the blocked window does not open",
      env.wallet.consentVisits,
    );
    await expectNoFallback(env, page, mark, "after a blocked consent window");
    const popup = await popupFrom(context, async () => {
      try {
        await page
          .getByRole("button", { name: "Click to continue", exact: true })
          .click({ timeout: 10_000 });
      } catch {
        fail('a blocked consent window offers "Click to continue"');
      }
    });
    if (!popup) fail('"Click to continue" opens the consent window from its own click');
    const asked = requestedKey(await readyAndRequest(popup));
    check(asked !== pubkey, '"Click to continue" asks consent for a new session key');
    const grant = await walletGrant(env, accountId, asked);
    await post(popup, { v: 1, type: "granted", grant }, env.baseUrl);
    await until(
      async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === asked,
      10_000,
      'the grant from the window "Click to continue" opened is kept',
    );
  },

  async "consent-settle-coop-opener-lost"(env) {
    const context = await env.newContext();
    const start = Date.now();
    await context.clock.install({ time: start });
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const mark = fallbackMark(env, page);
    env.wallet.consentPlan.push("coop");
    // The page's time stands still while the window loads, so only its checks of it pass time.
    await context.clock.pauseAt(start + 120_000);
    await popupFrom(context, () => clickButton(page, "covered-transfer"));
    await openedReadsClosed(page);
    await context.clock.runFor(1_000);
    const result = await clickResult(page, 0);
    expectCode(
      result,
      ["opener_lost"],
      "a consent window whose opener is cut rejects with opener_lost",
    );
    check(
      String(result.message).includes("same-origin-allow-popups"),
      "the opener_lost message names same-origin-allow-popups",
      result,
    );
    await expectNoFallback(env, page, mark, "after a cut opener");
  },

  async "consent-settle-ends-on-session-change"(env) {
    env.service.accounts.push(ACCOUNT("5"), ACCOUNT("6"));
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("a covered call opens the consent window");
    await readyAndRequest(popup);
    const other = await openConsentApp(env, context);
    await waitSettled(other, "a second tab finishes restoring");
    await login(env, other);
    check((await account(other)) === ACCOUNT("6"), "the second tab connects another account");
    await until(
      async () => (await account(page)) !== accountId,
      10_000,
      "the first tab follows the account change",
    );
    const changed = await clickResult(page, 0, 5_000);
    check(
      !changed.ok,
      "a consent request open across an account change settles without success",
      changed,
    );
    await until(
      () => popup.isClosed(),
      5_000,
      "the consent window of an account that changed is closed",
    );
    check(
      (await knownGrant(page, accountId)) === null,
      "a consent request open across an account change keeps no grant",
    );

    const leaving = await env.newContext();
    const leavingPage = await openConsentApp(env, leaving);
    await connectWithPolicy(env, leavingPage);
    const leavingPopup = await popupFrom(leaving, () =>
      clickButton(leavingPage, "covered-transfer"),
    );
    if (!leavingPopup) fail("a covered call opens the consent window");
    await readyAndRequest(leavingPopup);
    await call(leavingPage, "disconnect");
    const ended = await clickResult(leavingPage, 0, 5_000);
    check(!ended.ok, "a consent request open across a logout settles without success", ended);
    await until(
      () => leavingPopup.isClosed(),
      5_000,
      "the consent window of a session that ended is closed",
    );
  },

  async "consent-settle-key-change-ends-retry-and-captured-call"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context, 1);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    await read(page, "captureTransfer");
    await clickButton(page, "covered-transfer");
    expectCode(
      await clickResult(page, 0),
      ["window_blocked"],
      "a covered call whose window is blocked rejects with window_blocked",
    );
    const offered = () =>
      page.evaluate(() => (document.body.textContent ?? "").includes("Click to continue"));
    await until(offered, 10_000, 'a blocked consent window offers "Click to continue"');
    await loseKeys(env, context);
    const other = await openConsentApp(env, context);
    await waitStatus(other, "connected", "another tab restores the same account");
    const fresh = await currentKey(other, "after the key was replaced");
    check(fresh !== pubkey, "the other tab records a new session key under the same account");
    await until(
      async () => !(await offered()),
      10_000,
      'a key change takes back the "Click to continue" of the old key',
    );
    const opened = opens(await read<TraceEvent[]>(page, "trace")).length;
    expectCode(
      await call(page, "executeCaptured"),
      ["consent_required"],
      "a call captured under the old key rejects with consent_required",
    );
    check(
      opens(await read<TraceEvent[]>(page, "trace")).length === opened,
      "a call captured under the old key opens no window",
    );
    check((await account(page)) === accountId, "the App account stays connected");
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("a call made under the new key opens the consent window");
    await readyAndRequest(popup);
    await post(popup, { v: 1, type: "refused", code: 4001 }, env.baseUrl);
    expectUserRejected(await clickResult(page, 1), "the new key's refusal settles its own call");
    await keepsNoGrant(page, "nothing is kept for either key");
  },

  async "consent-settle-close-races-verification"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const mark = fallbackMark(env, page);
    // The window answers and closes in one task, so the App verifies the grant of a closed window.
    // `make` builds the answer for the session key the window's consent_request names.
    const answerAndClose = async (make: (key: string) => Promise<Grant>) => {
      const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
      if (!popup) fail("a covered call opens the consent window");
      const key = requestedKey(await readyAndRequest(popup));
      const grant = await make(key);
      await postOnLeave(env, popup, { v: 1, type: "granted", grant });
      await popup.close();
      await resultArrived(page, grant, "the answer of the closing window arrives");
      return { key, grant };
    };
    await answerAndClose(async (key) => ({
      ...(await walletGrant(env, accountId, key)),
      permission_id: "0xdeadbeef",
    }));
    expectUserRejected(
      await clickResult(page, 0),
      "a window closed with a grant that does not verify settles as its refusal",
    );
    await keepsNoGrant(page, "the grant that does not verify is not kept");
    const { key: asked, grant: valid } = await answerAndClose((key) =>
      walletGrant(env, accountId, key),
    );
    check(asked !== pubkey, "the window asks consent for a new session key");
    expectCode(
      await clickResult(page, 1),
      ["consent_required"],
      "a window closed while its valid grant verifies settles as granted, not as a refusal",
    );
    check(
      (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === asked &&
        (await storageText(page)).includes(valid.enable_signature),
      "the valid grant of the closed window is kept",
    );
    await expectNoFallback(env, page, mark, "after windows closed during verification");
  },

  async "consent-verify-refuses-changed-grants"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const mark = fallbackMark(env, page);
    const grant = await walletGrant(env, accountId, pubkey);
    type Policy = {
      rules: Array<{
        target: string;
        selector: string;
        arguments: Array<{ equals: string }>;
        native_value_per_call: string;
      }>;
      paymaster?: string;
      permission_flag: string;
      valid_until: number;
    };
    const changed = (change: (copy: Grant, policy: Policy) => void): Grant => {
      const copy = structuredClone(grant);
      change(copy, copy.policy as Policy);
      return copy;
    };
    const rule = (policy: Policy) => policy.rules[0] as Policy["rules"][number];
    const variants: Array<[string, unknown]> = [
      [
        "another rule target",
        changed((_, policy) => {
          rule(policy).target = "0x1111111111111111111111111111111111111111";
        }),
      ],
      [
        "another rule selector",
        changed((_, policy) => {
          rule(policy).selector = "0x23b872dd";
        }),
      ],
      [
        "another argument value",
        changed((_, policy) => {
          (rule(policy).arguments[1] as { equals: string }).equals = "1";
        }),
      ],
      [
        "a native value",
        changed((_, policy) => {
          rule(policy).native_value_per_call = "1";
        }),
      ],
      ["a rule removed", changed((_, policy) => void policy.rules.pop())],
      [
        "a later expiry",
        changed((copy, policy) => {
          policy.valid_until += 1;
          copy.validity.valid_until += 1;
        }),
      ],
      [
        "another paymaster",
        changed((_, policy) => {
          policy.paymaster = "0x0000000000000000000000000000000000000001";
        }),
      ],
      [
        "no paymaster pin",
        changed((_, policy) => {
          delete policy.paymaster;
        }),
      ],
      [
        "another flag under the same id",
        changed((_, policy) => {
          policy.permission_flag = "0x0000";
        }),
      ],
      [
        "another permission id",
        changed((copy) => {
          copy.permission_id = "0xdeadbeef";
        }),
      ],
      [
        "a serialized permission account beside the fields",
        { ...grant, permission_account: Buffer.from(JSON.stringify(grant)).toString("base64") },
      ],
      [
        "a self-consistent grant for another session key",
        await walletGrant(
          env,
          accountId,
          "0x046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
        ),
      ],
      ["a self-consistent grant for another account", await walletGrant(env, ACCOUNT("9"), pubkey)],
      [
        "a self-consistent grant without NOT_FOR_VALIDATE_SIG",
        await walletGrant(env, accountId, pubkey, undefined, "0x0000"),
      ],
    ];
    for (const [what, view] of variants) {
      env.service.grants.set(grantKey(pubkey), liveGrant(view as Grant));
      const before = env.service.requests("GET /me/grant").length;
      await page.reload();
      await waitReady(page);
      await waitStatus(
        page,
        "connected",
        `the App account is restored with ${what} at the service`,
      );
      await until(
        () => env.service.requests("GET /me/grant").length > before,
        10_000,
        `a restored session reads GET /me/grant with ${what} at the service`,
      );
      await recoveryFinished(page);
      check(
        (await knownGrant(page, accountId)) === null,
        `a recovered grant with ${what} is not kept`,
      );
    }
    env.service.grants.delete(grantKey(pubkey));
    const popup = await popupFrom(context, () => clickButton(page, "covered-transfer"));
    if (!popup) fail("a covered call with no kept grant opens the consent window");
    const asked = requestedKey(await readyAndRequest(popup));
    await post(
      popup,
      {
        v: 1,
        type: "granted",
        grant: await walletGrant(env, accountId, asked, undefined, "0x0000"),
      },
      env.baseUrl,
    );
    await until(
      async () => (await logged(page, "the consent window's Session grant does not")).length === 1,
      10_000,
      "the widget finishes verifying the granted result",
    );
    check(
      (await knownGrant(page, accountId)) === null,
      "a granted result whose id was derived without NOT_FOR_VALIDATE_SIG is not kept",
    );
    await post(
      popup,
      { v: 1, type: "granted", grant: await walletGrant(env, accountId, asked) },
      env.baseUrl,
    );
    await until(
      async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === asked,
      10_000,
      "the unchanged grant from the same window is kept",
    );
    await expectNoFallback(env, page, mark, "while changed grants are refused");
  },

  async "consent-recovery-restores-same-grant"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const grant = await walletGrant(env, accountId, pubkey);
    env.service.grants.set(grantKey(pubkey), liveGrant(grant));
    const before = env.service.requests("GET /me/grant").length;
    await page.reload();
    await waitReady(page);
    await waitStatus(page, "connected", "the App account is restored after a reload");
    await until(
      () => env.service.requests("GET /me/grant").length > before,
      10_000,
      "a restored session with no kept grant reads GET /me/grant",
    );
    const lookup = env.service.requests("GET /me/grant")[before];
    const query = new URL(lookup.url).searchParams;
    const family = familyOf(env, accountId);
    check(
      query.get("chain_id") === String(CHAIN_ID) &&
        query.get("pubkey")?.toLowerCase() === pubkey &&
        [...query.keys()].length === 2,
      "the lookup names exactly the chain and the surviving session key",
      lookup.url,
    );
    check(
      family.tokens.some((token) => lookup.authorization === `Bearer ${token}`),
      "the lookup carries the App's Auth token",
      lookup.authorization,
    );
    await until(
      async () => (await knownGrant(page, accountId))?.pubkey?.toLowerCase() === pubkey,
      10_000,
      "a verified grant read from GET /me/grant is kept for the session key",
    );
    await expectNoWindowAndConsentRequired(
      context,
      page,
      "covered-transfer",
      "with the recovered grant kept, a covered call",
    );
  },

  async "consent-recovery-refuses-unusable-grants"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    const now = Math.floor(Date.now() / 1000);
    const grant = await walletGrant(env, accountId, pubkey);
    const old = await walletGrant(env, accountId, pubkey, now - 7_200);
    const variants: Array<[string, unknown]> = [
      [
        "an ended grant",
        liveGrant(grant, {
          status: "ended",
          end_reason: "revoked",
          usable: false,
          unusable_reason: "grant_ended",
        }),
      ],
      [
        "a grant of a disabled App",
        liveGrant(grant, { usable: false, unusable_reason: "app_disabled" }),
      ],
      ["an absent grant", undefined],
      ["a grant whose validity ended", liveGrant(old)],
      [
        "a grant whose permission id does not match",
        liveGrant(grant, { permission_id: "0xdeadbeef" }),
      ],
    ];
    for (const [what, view] of variants) {
      if (view) env.service.grants.set(grantKey(pubkey), view);
      else env.service.grants.delete(grantKey(pubkey));
      const before = env.service.requests("GET /me/grant").length;
      await page.reload();
      await waitReady(page);
      await waitStatus(page, "connected", `the App account is restored with ${what}`);
      await until(
        () => env.service.requests("GET /me/grant").length > before,
        10_000,
        `a restored session reads GET /me/grant with ${what}`,
      );
      await recoveryFinished(page);
      check((await knownGrant(page, accountId)) === null, `${what} is not kept`);
      const popup = await expectConsentAskedAgain(
        context,
        page,
        `with ${what} at the service, the next covered call opens the consent window`,
      );
      await popup.close();
    }
  },

  async "consent-recovery-storage-failure-not-ready"(env) {
    const context = await env.newContext({ storageFault: "grantRecordWritesFail" });
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    env.service.grants.set(grantKey(pubkey), liveGrant(await walletGrant(env, accountId, pubkey)));
    const before = env.service.requests("GET /me/grant").length;
    await page.reload();
    await waitReady(page);
    await waitStatus(page, "connected", "the App account is restored after a reload");
    await until(
      () => env.service.requests("GET /me/grant").length > before,
      10_000,
      "a restored session reads GET /me/grant",
    );
    await recoveryFinished(page);
    check(
      (await knownGrant(page, accountId)) === null,
      "a grant whose record storage refuses is not kept",
    );
    const popup = await expectConsentAskedAgain(
      context,
      page,
      "a grant storage could not keep is not treated as ready: the next covered call asks again",
    );
    await popup.close();
  },

  async "consent-recovery-key-loss-asks-again"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const lost = await currentKey(page, "after opt-in login");
    env.service.grants.set(grantKey(lost), liveGrant(await walletGrant(env, accountId, lost)));
    await onBlankPage(env, context, evictKeys);
    const before = env.service.requests("GET /me/grant").length;
    const reopened = await openConsentApp(env, context);
    await waitSettled(reopened, "the App finishes restoring after its keys were evicted");
    if ((await read(reopened, "status")) !== "connected") await login(env, reopened);
    await recoveryFinished(reopened);
    check(
      !env.service
        .requests("GET /me/grant")
        .slice(before)
        .some((entry) => new URL(entry.url).searchParams.get("pubkey")?.toLowerCase() === lost),
      "no grant is read for a session key the browser lost",
    );
    const fresh = await currentKey(reopened, "after the key was lost");
    check(fresh !== lost, "a new session key replaces the lost one", { lost, fresh });
    const popup = await expectConsentAskedAgain(
      context,
      reopened,
      "with the key lost, the next covered call opens the consent window",
    );
    const request = await readyAndRequest(popup);
    const asked = requestedKey(request);
    check(
      asked !== lost && asked !== fresh && pubkeys(await scanKeys(reopened)).includes(asked),
      "the new consent_request names a new session key the browser holds, never the lost one",
      request.data,
    );
  },

  async "consent-recovery-dropped-on-logout"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    await recoveryFinished(page);
    const accountId = String(await account(page));
    const pubkey = await currentKey(page, "after opt-in login");
    env.service.grants.set(grantKey(pubkey), liveGrant(await walletGrant(env, accountId, pubkey)));
    const before = env.service.requests("GET /me/grant").length;
    env.service.grantLookupPlan.push("hold");
    await page.reload();
    await waitReady(page);
    await until(
      () => env.service.requests("GET /me/grant").length > before,
      10_000,
      "a restored session reads GET /me/grant",
    );
    const out = await call(page, "disconnect");
    check(out.ok || out.name === "FluentAuthError", "the logout settles during the lookup", out);
    env.service.release();
    await recoveryFinished(page);
    await keepsNoGrant(page, "a grant read during a logout is not kept");
  },

  async "consent-recovery-dropped-on-account-change"(env) {
    env.service.accounts.push(ACCOUNT("5"), ACCOUNT("6"));
    const context = await env.newContext();
    const tabA = await openConsentApp(env, context);
    await connectWithPolicy(env, tabA);
    await recoveryFinished(tabA);
    const accountId = String(await account(tabA));
    const pubkey = await currentKey(tabA, "after opt-in login");
    env.service.grants.set(grantKey(pubkey), liveGrant(await walletGrant(env, accountId, pubkey)));
    const before = env.service.requests("GET /me/grant").length;
    env.service.grantLookupPlan.push("hold");
    await tabA.reload();
    await waitReady(tabA);
    await until(
      () => env.service.requests("GET /me/grant").length > before,
      10_000,
      "a restored session reads GET /me/grant",
    );
    const tabB = await openConsentApp(env, context);
    await waitSettled(tabB, "the second tab finishes restoring");
    await login(env, tabB);
    check((await account(tabB)) === ACCOUNT("6"), "the second tab connects another account");
    env.service.release();
    await recoveryFinished(tabA);
    check(
      (await knownGrant(tabA, accountId)) === null &&
        !(await storageText(tabA)).includes(`fluent:session-grant:v1:${APP_A}:${accountId}`),
      "a grant read for an account another tab replaced is not kept",
    );
  },

  async "consent-recovery-dropped-on-app-change"(env) {
    await pendingRecoveryDropped(env, "app");
  },

  async "consent-recovery-dropped-on-network-change"(env) {
    await pendingRecoveryDropped(env, "network");
  },

  async "consent-recovery-dropped-on-chain-change"(env) {
    await pendingRecoveryDropped(env, "chain");
  },

  async "consent-recovery-dropped-on-service-change"(env) {
    await pendingRecoveryDropped(env, "service");
  },

  async "consent-recovery-dropped-on-key-change"(env) {
    await pendingRecoveryDropped(env, "key");
  },

  async "consent-recovery-dropped-on-key-loss"(env) {
    await pendingRecoveryDropped(env, "key-loss");
  },

  async "consent-recovery-logout-ends-grant"(env) {
    const context = await env.newContext();
    const page = await openConsentApp(env, context);
    await connectWithPolicy(env, page);
    const { pubkey, accountId } = await grantThroughWindow(env, context, page);
    const family = familyOf(env, accountId);
    const out = await call(page, "disconnect");
    check(out.ok, "the logout of a session with a kept grant succeeds", out);
    const deletes = env.service.requests("DELETE /me/grant");
    const query = deletes.length ? new URL(deletes[0].url).searchParams : null;
    check(
      deletes.length === 1 &&
        query?.get("chain_id") === String(CHAIN_ID) &&
        query?.get("pubkey")?.toLowerCase() === pubkey &&
        family.tokens.some((token) => deletes[0].authorization === `Bearer ${token}`),
      "the logout ends the kept grant with DELETE /me/grant for its chain and key",
      deletes.map((entry) => entry.url),
    );
    check(
      (env.service.grants.get(grantKey(pubkey)) as { status?: string })?.status === "ended",
      "the kept grant is ended at the service",
    );

    const failing = await env.newContext();
    const second = await openConsentApp(env, failing);
    await connectWithPolicy(env, second);
    const kept = await grantThroughWindow(env, failing, second);
    env.service.grantPlan.push({ status: 503, code: "service_unavailable" });
    const refused = await call(second, "disconnect");
    check(
      !refused.ok && !refused.pending && refused.name === "FluentAuthError",
      "a logout whose grant deletion fails reports that failure",
      refused,
    );
    check(
      (await read(second, "status")) === "disconnected" &&
        (await scanKeys(second)).length === 0 &&
        (await knownGrant(second, kept.accountId)) === null,
      "the failed grant deletion is reported after the local cleanup",
      { status: await read(second, "status"), keys: pubkeys(await scanKeys(second)) },
    );
  },

  async "consent-gate-granted-execution-stays-closed"(env) {
    // The default widget first, on a page of its own: the recorder notes the Privy calls it
    // makes, so zero on the opt-in page below means none was made.
    const legacy = await openConsentApp(env, await env.newContext(), 0, {
      config: { ...optIn(env).config, sessionKeys: false },
    });
    const { calls: started } = await boundaryCalls(legacy);
    check(
      started.includes("PrivyProvider") && started.includes("usePrivy"),
      "the default widget's Privy initialization is recorded",
      started,
    );
    await legacy.close();
    env.external.length = 0;
    const context = await env.newContext();
    const page = await openConsentApp(env, context, 0, {
      config: { ...optIn(env).config, disableAnalytics: false },
    });
    await connectWithPolicy(env, page);
    // Captured before the grant, as an App keeps an operation it built earlier.
    await read(page, "captureTransfer");
    await grantThroughWindow(env, context, page);
    const mark = fallbackMark(env, page);
    const consentLoads = env.wallet.consentVisits.length;
    for (const button of ["covered-transfer", "covered-transfer-silent"]) {
      await expectNoWindowAndConsentRequired(
        context,
        page,
        button,
        `with a grant kept, the ${button} call`,
      );
    }
    check(
      (await read<number>(page, "dialogs")) === 0,
      "with a grant kept, no Review dialog opens",
      await read(page, "dialogs"),
    );
    // A Review and both signatures go to the wallet's Review, which the person refuses here.
    const index = await clickCount(page);
    const review = await popupFrom(context, () => clickButton(page, "covered-transfer-prompt"));
    if (!review)
      fail("with a grant kept, an operation asking for a Review opens the wallet's Review");
    await reviewThroughWindow(review, REVIEW_REFUSED);
    expectUserRejected(
      await clickResult(page, index),
      "with a grant kept, an operation refused in the wallet's Review",
    );
    for (const [name, field] of [
      ["signMessage", "message"],
      ["signTypedData", "typed_data"],
    ]) {
      const next = context.waitForEvent("page", { timeout: 10_000 });
      const signing = call(page, name);
      const popup = await next;
      await popup.waitForFunction("typeof window.__post === 'function'", undefined, {
        timeout: 10_000,
      });
      const request = await reviewThroughWindow(popup, REVIEW_REFUSED);
      check(
        field in request.data && !("calls" in request.data),
        `with a grant kept, ${name} sends a review_request with ${field}`,
        request,
      );
      expectUserRejected(
        await signing,
        `with a grant kept, ${name} refused in the wallet's Review`,
      );
    }
    await until(
      async () => (await boundaryCalls(page)).tracked.includes("widget_loaded"),
      10_000,
      "the page's analytics are live, so a sponsored execution would be tracked",
    );
    expectCode(
      await call(page, "executeCaptured"),
      ["consent_required"],
      "with a grant kept, a covered operation captured before the grant rejects with consent_required",
    );
    check(
      env.wallet.consentVisits.length === consentLoads,
      "with a grant kept, no call loads the consent page",
      env.wallet.consentVisits,
    );
    await expectNoFallback(env, page, mark, "with a grant kept");
  },
};
