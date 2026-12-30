#!/usr/bin/env node
/**
 * Runs the session key browser scenarios (`sessionKeys.browser.test.ts`) in real Chromium against
 * the built package entry, and prints a report of what ran.
 *
 *   node packages/connect/test/browser/sessionKeys.runner.mjs --group <name>
 *
 * It is test infrastructure only: it serves the harness page (`index.html`,
 * `sessionKeysHarness.tsx`) from an isolated local Vite server, answers the external HTTP
 * boundaries the widget reaches (fluent-connect-service and a wallet login page, see `Service`
 * and `Wallet` below), blocks every other host, launches Chromium and runs each scenario of the
 * group. It implements no SDK behaviour.
 *
 * Exit codes: 0 when every scenario of the group's manifest is registered, ran and passed; 1
 * when one failed or was skipped (a skip of a required scenario is a failure); 2 when the setup
 * failed (a tool, the build or the browser is missing), which is never a behavioural result.
 *
 * Fakes, and what each mirrors:
 * - fluent-connect-service at 0cb9f1087c (`internal/auth/login_code.go`, `refresh.go`,
 *   `errors.go`): `POST /auth/token` takes `{ code, code_verifier }` and answers
 *   `{ account, token, refresh }`; `POST /auth/refresh` takes `{ refreshToken }` and answers
 *   `{ token, refreshToken, refreshExpiresAt }`; `POST /auth/revoke` takes `{ refreshToken }`;
 *   errors are `{ code, message }` with the HTTP status outside the body. `DELETE /me/grant` has
 *   no route at that commit; it is answered as the cleanup seam the scenarios define.
 * - the wallet's `/review` page, which answers nothing, so that only the person's close ends it;
 * - the wallet's `/login` page: it validates the exact registered `redirect_uri` and redirects
 *   back with a one-time `code` and the App's `state` in the query.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(HERE, "../..");
const REPO_ROOT = path.resolve(PACKAGE_DIR, "../..");
const DIST_ENTRY = path.join(PACKAGE_DIR, "dist/index.js");
const DIST_CSS = path.join(PACKAGE_DIR, "dist/fluent-connect.css");

export const SERVICE_ORIGIN = "https://api.fluent-connect.dev.gblend.xyz";
export const SERVICE_BASE = `${SERVICE_ORIGIN}/api/v1`;
export const WALLET_ORIGIN = "https://wallet.fixture.test";
export const WALLET_LOGIN_URL = `${WALLET_ORIGIN}/login`;

const TOOL_VERSIONS = { playwright: "1.65.1", vite: "6.4.3" };
const BROWSER_VERSION = "159.0.8154.6";
const SCENARIO_TIMEOUT_MS = 90_000;

/**
 * The scenarios each group must run, by name. The runner checks the scenario module registers
 * exactly these, so a scenario that is renamed, dropped or never registered fails the group
 * instead of shrinking it.
 */
export const MANIFEST = {
  durable: [
    "persistent-reload-keeps-key",
    "process-restart-keeps-key",
    "transaction-abort-is-not-persistence",
    "transaction-failure-is-not-persistence",
  ],
  isolation: [
    "reload-reuses-matching-key",
    "app-isolation",
    "pending-attempt-bound-to-app",
    "account-switch-new-key",
    "evicted-key-new-key-path",
    "unusable-key-new-key-path",
    "private-context-loss",
    "logout-clears-key-and-credentials",
  ],
  login: [
    "redirect-query-and-pkce",
    "callback-preserves-unrelated-params",
    "callback-path-mismatch-refused",
    "missing-state-refused",
    "stale-state-refused",
    "replayed-state-refused",
    "duplicate-callback-single-exchange",
    "rejected-code-refused",
    "wrong-verifier-refused",
    "fragment-bearer-refused",
  ],
  credentials: [
    "rotation-success",
    "refresh-rejected-ends-session",
    "refresh-reused-ends-session",
    "refresh-transient-keeps-credential",
    "refresh-lost-response-no-replay",
    "concurrent-renewal-single-refresh",
    "cross-tab-renewal-single-refresh",
    "logout-during-refresh-stays-cleared",
    "account-change-during-refresh-stays-cleared",
    "logout-revokes-without-grant",
    "logout-remote-failure-reported",
    "logout-known-grant-delete",
  ],
  "fail-closed": [
    "opt-in-no-privy-initialization",
    "opt-in-execution-consent-required",
    "opt-in-quick-sign-consent-required",
    "captured-operation-consent-required",
    "default-mode-unchanged",
  ],
  matrix: [
    "persistent-reload-keeps-key",
    "process-restart-keeps-key",
    "private-context-loss",
    "context-isolation",
    "storage-refused-explicit-error",
    "transaction-abort-is-not-persistence",
    "transaction-failure-is-not-persistence",
    "evicted-key-new-key-path",
    "unusable-key-new-key-path",
    "cross-tab-renewal-single-refresh",
  ],
};

class SetupError extends Error {}

class SkipSignal extends Error {}

function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

/** `BASE64URL(SHA256(verifier))`, the S256 transform of RFC 7636 the service checks. */
export function s256(verifier) {
  return base64url(createHash("sha256").update(verifier).digest());
}

/** An ES256-shaped token whose payload carries the claims the service puts in an Auth token. */
function authToken({ appId, subject, ttlSeconds }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "ES256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      aud: appId,
      sub: subject,
      iat: now,
      exp: now + ttlSeconds,
      jti: base64url(randomBytes(8)),
    }),
  );
  return `${header}.${payload}.${base64url(randomBytes(64))}`;
}

/** A refusal in the service's `{ code, message }` shape. */
function refusal(status, code) {
  return { status, body: { code, message: code.replaceAll("_", " ") } };
}

/**
 * fluent-connect-service, as far as the App's credentials reach it. Each scenario reads `log`
 * and scripts the plans; everything else answers the way the commit named above does.
 */
export class Service {
  constructor() {
    this.log = [];
    this.codes = new Map();
    this.families = [];
    this.reuses = 0;
    this.tokenTtlSeconds = 300;
    this.accounts = [];
    this.accountCount = 0;
    /** One override per `POST /auth/token`, in order: `{ status, code }`. */
    this.tokenPlan = [];
    /** One override per `POST /auth/refresh`: `{ status, code }`, `"hold"` or `"lose"`. */
    this.refreshPlan = [];
    /** One override per `POST /auth/revoke`: `{ status, code }`. */
    this.revokePlan = [];
    /** One override per `DELETE /me/grant`: `{ status, code }`. */
    this.grantPlan = [];
    this.held = [];
    /** The person's User settings `GET /me/settings` answers, or `null` for a 404. */
    this.settings = null;
  }

  nextAccount() {
    this.accountCount += 1;
    const scripted = this.accounts.shift();
    if (scripted) return scripted;
    return `0x${this.accountCount.toString(16).padStart(40, "a")}`;
  }

  /** A code the wallet issues for one login attempt. */
  issueCode({ appId, redirectUri, challenge, method }) {
    const code = base64url(randomBytes(24));
    this.codes.set(code, {
      appId,
      redirectUri,
      challenge,
      method,
      origin: new URL(redirectUri).origin,
      issuedAt: Date.now(),
      spent: false,
      expired: false,
    });
    return code;
  }

  requests(route) {
    return this.log.filter((entry) => entry.route === route);
  }

  /** Releases every held refresh, in order. */
  release() {
    const held = this.held.splice(0);
    for (const resolve of held) resolve();
  }

  async answer(request) {
    const url = new URL(request.url());
    const method = request.method();
    const origin = (await request.headerValue("origin")) ?? null;
    const authorization = (await request.headerValue("authorization")) ?? null;
    const route = `${method} ${url.pathname.replace("/api/v1", "")}`;
    let body;
    try {
      body = request.postData() ? JSON.parse(request.postData()) : undefined;
    } catch {
      body = request.postData();
    }
    const entry = { route, url: url.toString(), origin, authorization, body, at: Date.now() };
    if (method === "OPTIONS") {
      return { status: 204, body: null, origin };
    }
    this.log.push(entry);
    if (route === "POST /auth/token") return { ...this.redeem(entry), origin };
    if (route === "POST /auth/refresh") return { ...(await this.refresh(entry)), origin };
    if (route === "POST /auth/revoke") return { ...this.revoke(entry), origin };
    if (route === "GET /me/settings" && this.settings) {
      return {
        status: 200,
        body: { quick_sign: this.settings.quickSign, gas_token_symbol: null, tokens: [] },
        origin,
      };
    }
    if (route === "DELETE /me/grant") {
      const plan = this.grantPlan.shift();
      if (plan) return { ...refusal(plan.status, plan.code), origin };
      return { status: 200, body: {}, origin };
    }
    return { ...refusal(404, "not_found"), origin };
  }

  redeem(entry) {
    const plan = this.tokenPlan.shift();
    if (plan) return refusal(plan.status, plan.code);
    const body = entry.body;
    if (!body || typeof body.code !== "string" || typeof body.code_verifier !== "string") {
      return refusal(400, "bad_request");
    }
    if (!entry.origin) return refusal(400, "origin_missing");
    const code = this.codes.get(body.code);
    if (!code || code.spent || code.expired || Date.now() >= code.issuedAt + 60_000) {
      return refusal(401, "invalid_login_code");
    }
    if (entry.origin !== code.origin) return refusal(403, "origin_not_allowed");
    if (s256(body.code_verifier) !== code.challenge) return refusal(401, "invalid_login_code");
    code.spent = true;
    const account = this.nextAccount();
    const family = {
      appId: code.appId,
      origin: code.origin,
      account,
      subject: `sub-${base64url(randomBytes(6))}`,
      current: `refresh-${base64url(randomBytes(18))}`,
      spent: [],
      revoked: false,
      expiresAt: Math.floor(Date.now() / 1000) + 30 * 24 * 3600,
      tokens: [],
    };
    const token = authToken({
      appId: code.appId,
      subject: family.subject,
      ttlSeconds: this.tokenTtlSeconds,
    });
    family.tokens.push(token);
    this.families.push(family);
    return { status: 200, body: { account, token, refresh: family.current } };
  }

  async refresh(entry) {
    const plan = this.refreshPlan.shift();
    if (plan === "hold") await new Promise((resolve) => this.held.push(resolve));
    else if (plan && plan !== "lose") return refusal(plan.status, plan.code);
    const presented = entry.body?.refreshToken;
    if (typeof presented !== "string") return refusal(400, "bad_request");
    const family = this.families.find(
      (candidate) => candidate.current === presented || candidate.spent.includes(presented),
    );
    if (!family || family.revoked) return refusal(401, "invalid_refresh_token");
    if (family.origin !== entry.origin) return refusal(403, "origin_not_allowed");
    if (family.spent.includes(presented)) {
      family.revoked = true;
      this.reuses += 1;
      return refusal(401, "refresh_token_reused");
    }
    family.spent.push(presented);
    family.current = `refresh-${base64url(randomBytes(18))}`;
    const token = authToken({ appId: family.appId, subject: family.subject, ttlSeconds: 300 });
    family.tokens.push(token);
    const answer = {
      status: 200,
      body: { token, refreshToken: family.current, refreshExpiresAt: family.expiresAt },
    };
    return plan === "lose" ? { ...answer, lose: true } : answer;
  }

  revoke(entry) {
    const plan = this.revokePlan.shift();
    if (plan) return refusal(plan.status, plan.code);
    const presented = entry.body?.refreshToken;
    const family = this.families.find((candidate) => candidate.current === presented);
    if (family) family.revoked = true;
    return { status: 200, body: {} };
  }

  /** Every credential string this service has issued. */
  issuedSecrets() {
    return this.families.flatMap((family) => [family.current, ...family.spent, ...family.tokens]);
  }
}

/**
 * The wallet's login page. It records each visit's query, refuses a `redirect_uri` that is not
 * registered exactly for the App, and otherwise redirects back with a code and the App's state,
 * unless the scenario holds it.
 */
export class Wallet {
  constructor(service, registered) {
    this.service = service;
    this.registered = registered;
    this.visits = [];
    /** One plan per visit: `"redirect"` (default), `"hold"` or `"fragment"`. */
    this.plan = [];
    /** Every URL a window loaded the Review page from; the page answers nothing. */
    this.reviewVisits = [];
  }

  answer(request) {
    const url = new URL(request.url());
    if (url.pathname === "/review") {
      this.reviewVisits.push(url.toString());
      return { status: 200, contentType: "text/html", body: "<p>wallet review</p>" };
    }
    const query = Object.fromEntries(url.searchParams.entries());
    const visit = { query, keys: [...url.searchParams.keys()], url: url.toString(), code: null };
    this.visits.push(visit);
    const allowed = this.registered[query.app_id] ?? [];
    if (!allowed.includes(query.redirect_uri)) {
      return { status: 403, contentType: "text/plain", body: "redirect_uri_not_allowed" };
    }
    const plan = this.plan.shift() ?? "redirect";
    const code = this.service.issueCode({
      appId: query.app_id,
      redirectUri: query.redirect_uri,
      challenge: query.code_challenge,
      method: query.method,
    });
    visit.code = code;
    if (plan === "hold") {
      return { status: 200, contentType: "text/html", body: "<p>wallet login held</p>" };
    }
    const target = new URL(query.redirect_uri);
    if (plan === "fragment") {
      target.hash = `access_token=fragment-token&refresh=fragment-refresh&state=${query.state}`;
    } else {
      target.searchParams.set("code", code);
      target.searchParams.set("state", query.state);
    }
    return { status: 302, headers: { location: target.toString() }, body: "" };
  }
}

/** Requires `name` by package name: normal resolution, then the workspace's pnpm hoisted store. */
function resolveTool(name) {
  const tries = [
    createRequire(path.join(PACKAGE_DIR, "package.json")),
    createRequire(path.join(REPO_ROOT, "node_modules/.pnpm/node_modules/__resolve__.js")),
  ];
  for (const require of tries) {
    try {
      const manifest = require.resolve(`${name}/package.json`);
      const version = require(manifest).version;
      if (version !== TOOL_VERSIONS[name]) {
        throw new SetupError(`${name} ${version} found, ${TOOL_VERSIONS[name]} required`);
      }
      return { require, version, entry: require.resolve(name) };
    } catch (error) {
      if (error instanceof SetupError) throw error;
    }
  }
  throw new SetupError(`${name} ${TOOL_VERSIONS[name]} is not installed in this workspace`);
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function parseArgs(argv) {
  const index = argv.indexOf("--group");
  const group = index >= 0 ? argv[index + 1] : undefined;
  if (!group || !(group in MANIFEST)) {
    throw new SetupError(`--group must be one of ${Object.keys(MANIFEST).join(", ")}`);
  }
  return { group };
}

async function main() {
  const { group } = parseArgs(process.argv.slice(2));
  if (!existsSync(DIST_ENTRY) || !existsSync(DIST_CSS)) {
    throw new SetupError(`the built entry is missing (${DIST_ENTRY}); run the package build first`);
  }
  const playwrightTool = resolveTool("playwright");
  const viteTool = resolveTool("vite");
  const { chromium } = playwrightTool.require("playwright");
  const vite = await import(pathToFileURL(viteTool.entry).href);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cacheDir = mkdtempSync(path.join(tmpdir(), "session-keys-vite-"));
  const server = await vite.createServer({
    configFile: false,
    root: HERE,
    cacheDir,
    logLevel: "error",
    clearScreen: false,
    server: { host: "127.0.0.1", port, strictPort: true, fs: { allow: [REPO_ROOT] } },
    resolve: {
      alias: [
        { find: /^@fluent\.xyz\/connect\/styles\.css$/, replacement: DIST_CSS },
        { find: /^@fluent\.xyz\/connect$/, replacement: DIST_ENTRY },
      ],
    },
    esbuild: { jsx: "automatic" },
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    optimizeDeps: { entries: [path.join(HERE, "sessionKeysHarness.tsx")] },
  });
  await server.listen();

  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  const profiles = [];
  const report = {
    group,
    browser: `chromium ${browserVersion}`,
    requiredBrowser: `chromium ${BROWSER_VERSION}`,
    playwright: playwrightTool.version,
    vite: viteTool.version,
    node: process.version,
    expected: MANIFEST[group],
    discovered: [],
    executed: [],
    passed: [],
    failed: [],
    skipped: [],
  };
  try {
    if (browserVersion !== BROWSER_VERSION) {
      throw new SetupError(`chromium ${browserVersion} launched, ${BROWSER_VERSION} required`);
    }
    // Smoke: the fixture server answers the harness page before any scenario runs.
    const smoke = await fetch(`${baseUrl}/`);
    if (!smoke.ok) throw new SetupError(`the fixture server answered ${smoke.status}`);

    const module = await server.ssrLoadModule("/sessionKeys.browser.test.ts");
    const scenarios = module.SCENARIOS;
    if (!scenarios || typeof scenarios !== "object") {
      throw new SetupError("sessionKeys.browser.test.ts registers no SCENARIOS");
    }
    report.discovered = MANIFEST[group].filter((name) => typeof scenarios[name] === "function");
    const unregistered = MANIFEST[group].filter((name) => typeof scenarios[name] !== "function");
    const unlisted = Object.keys(scenarios).filter(
      (name) => !Object.values(MANIFEST).some((names) => names.includes(name)),
    );
    if (unregistered.length || unlisted.length) {
      throw new SetupError(
        `scenario manifest mismatch: unregistered ${JSON.stringify(unregistered)}, ` +
          `unlisted ${JSON.stringify(unlisted)}`,
      );
    }

    for (const name of MANIFEST[group]) {
      const service = new Service();
      const contexts = [];
      const env = makeEnv({ chromium, browser, baseUrl, service, contexts, profiles });
      report.executed.push(name);
      const started = Date.now();
      let timer;
      try {
        await Promise.race([
          scenarios[name](env),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`scenario exceeded ${SCENARIO_TIMEOUT_MS} ms`)),
              SCENARIO_TIMEOUT_MS,
            );
          }),
        ]);
        report.passed.push(name);
        console.log(`PASS ${name} (${Date.now() - started} ms)`);
      } catch (error) {
        if (error instanceof SkipSignal) {
          report.skipped.push({ name, reason: error.message });
          console.log(`SKIP ${name}: ${error.message}`);
        } else {
          report.failed.push({
            name,
            error: String(error?.stack ?? error)
              .split("\n")
              .slice(0, 6)
              .join("\n"),
          });
          console.log(`FAIL ${name}: ${error?.message ?? error}`);
        }
      } finally {
        clearTimeout(timer);
        service.release();
        for (const context of contexts.splice(0)) await context.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    for (const dir of [cacheDir, ...profiles]) rmSync(dir, { recursive: true, force: true });
  }

  console.log(`REPORT ${JSON.stringify(report, null, 2)}`);
  const complete =
    report.executed.length === MANIFEST[group].length &&
    report.passed.length + report.failed.length + report.skipped.length === MANIFEST[group].length;
  if (!complete) {
    console.log("RESULT incomplete: not every manifest scenario ran");
    return 1;
  }
  if (report.failed.length || report.skipped.length) {
    console.log(
      `RESULT ${report.failed.length} failed, ${report.skipped.length} skipped (a required skip fails) ` +
        `of ${MANIFEST[group].length}`,
    );
    return 1;
  }
  console.log(`RESULT all ${MANIFEST[group].length} scenarios passed`);
  return 0;
}

/**
 * What a scenario receives: the browser, the fixture service and wallet, and contexts whose
 * every request is answered by them or blocked.
 */
function makeEnv({ chromium, browser, baseUrl, service, contexts, profiles }) {
  const registered = {};
  const wallet = new Wallet(service, registered);
  const external = [];

  async function wire(context, { storageFault } = {}) {
    contexts.push(context);
    if (storageFault) await context.addInitScript(STORAGE_FAULTS[storageFault]);
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === baseUrl) return route.continue();
      if (url.origin === SERVICE_ORIGIN) {
        const answer = await service.answer(request);
        if (answer.lose) return route.abort("connectionreset");
        const headers = {
          "access-control-allow-origin": answer.origin ?? "*",
          "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type",
          vary: "Origin",
        };
        if (answer.body === null) return route.fulfill({ status: answer.status, headers });
        return route.fulfill({
          status: answer.status,
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(answer.body),
        });
      }
      if (url.origin === WALLET_ORIGIN) {
        const answer = wallet.answer(request);
        return route.fulfill({
          status: answer.status,
          headers: { ...(answer.headers ?? {}), "referrer-policy": "no-referrer" },
          contentType: answer.contentType,
          body: answer.body,
        });
      }
      external.push({
        url: request.url(),
        method: request.method(),
        body: request.postData() ?? "",
      });
      return route.abort("blockedbyclient");
    });
    return context;
  }

  return {
    baseUrl,
    service,
    wallet,
    external,
    registerRedirect(appId, redirectUri) {
      registered[appId] = [...(registered[appId] ?? []), redirectUri];
    },
    /** A fresh non-persistent context: an incognito profile. */
    async newContext(options = {}) {
      return await wire(await browser.newContext(), options);
    },
    /** A persistent profile in `dir` (a new one when omitted), in its own browser process. */
    async persistentContext(dir, options = {}) {
      const userDataDir = dir ?? mkdtempSync(path.join(tmpdir(), "session-keys-profile-"));
      if (!dir) profiles.push(userDataDir);
      const context = await chromium.launchPersistentContext(userDataDir, { headless: true });
      await wire(context, options);
      return { context, dir: userDataDir };
    },
    skip(reason) {
      throw new SkipSignal(reason);
    },
  };
}

/** Storage faults installed before any page script, at the browser's own storage API. */
const STORAGE_FAULTS = {
  /** The browser refuses IndexedDB, as a profile that blocks site data does. */
  refused: () => {
    Object.defineProperty(window, "indexedDB", {
      configurable: true,
      get() {
        throw new DOMException(
          "The user denied permission to access the database.",
          "SecurityError",
        );
      },
    });
  },
  /** Every write request succeeds, then its transaction aborts before it commits. */
  abortAfterRequest: () => {
    for (const method of ["put", "add"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        const request = original.apply(this, args);
        const transaction = this.transaction;
        request.addEventListener("success", () => {
          try {
            transaction.abort();
          } catch {}
        });
        return request;
      };
    }
  },
  /** Every read-write transaction fails to start, as on a connection the browser closed. */
  failTransaction: () => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      if (mode === "readwrite") this.close();
      return original.call(this, stores, mode, ...rest);
    };
  },
};

// Runs only as a script, so that the published-SDK steps of `apps/e2e-harness` can import the fakes.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      if (error instanceof SetupError) {
        console.error(`SETUP FAILURE: ${error.message}`);
        process.exit(2);
      }
      console.error(`SETUP FAILURE: ${error?.stack ?? error}`);
      process.exit(2);
    },
  );
}
