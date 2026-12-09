#!/usr/bin/env node
/**
 * Runs the session key lifecycle scenarios (`sessionKeys.lifecycle.test.ts`) in real Chromium and
 * prints a report of what ran.
 *
 *   node packages/connect/test/browser/sessionKeys.lifecycle.runner.mjs
 *
 * It is test infrastructure only: it serves the existing harness page (`index.html`,
 * `sessionKeysHarness.tsx`, the built package entry) and, for the scenarios labelled
 * `source-core`, the package's own core modules from an isolated local Vite server; it answers
 * the external HTTP boundaries (fluent-connect-service and a wallet login page, see `Service`
 * and `Wallet` below), blocks every other host, launches Chromium and runs every scenario of
 * `MANIFEST`. It implements no SDK behaviour.
 *
 * Exit codes: 0 when every manifest scenario is registered, ran and passed; 1 when one failed or
 * was skipped (a required skip fails); 2 when the setup failed (a tool, the build or the browser
 * is missing), which is never a behavioural result.
 *
 * Fakes, and what each mirrors:
 * - fluent-connect-service at 0cb9f1087c (`internal/auth/login_code.go`, `refresh.go`,
 *   `errors.go`): `POST /auth/token` takes `{ code, code_verifier }` and answers
 *   `{ account, token, refresh }`; `POST /auth/refresh` takes `{ refreshToken }` and answers
 *   `{ token, refreshToken, refreshExpiresAt }`; `POST /auth/revoke` takes `{ refreshToken }`;
 *   errors are `{ code, message }` with the HTTP status outside the body. `DELETE /me/grant` has
 *   no route at that commit; it is answered as the cleanup seam the scenarios define.
 * - the wallet's `/login` page: it validates the exact registered `redirect_uri` and redirects
 *   back with a one-time `code` and the App's `state` in the query.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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

const SERVICE_ORIGIN = "https://api.fluent-connect.dev.gblend.xyz";
const WALLET_ORIGIN = "https://wallet.fixture.test";

const TOOL_VERSIONS = { playwright: "1.65.1", vite: "6.4.3" };
const BROWSER_VERSION = "159.0.8154.6";
const SCENARIO_TIMEOUT_MS = 90_000;

/**
 * The scenarios this runner must run, by name. The scenario module has to register exactly
 * these, so a scenario that is renamed, dropped or never registered fails the run.
 */
const MANIFEST = [
  "late-token-after-logout-stays-cleared",
  "late-token-after-newer-login-is-dropped",
  "expired-grant-logout-clears-before-renewal",
  "logout-shares-in-flight-renewal",
  "pending-login-keeps-live-key",
  "account-change-without-logout-revokes-old-session",
  "overlapping-pending-attempts-keep-own-keys",
  "core-chain-isolated-session",
  "core-account-change-gets-new-key",
  "extractable-persisted-key-replaced",
  "wrong-curve-persisted-key-replaced",
  "mismatched-public-key-replaced",
  "callback-removal-failure-refused",
  "core-callback-removal-failure-explicit-error",
  "logout-with-refused-removal-retires-credentials",
  "logout-with-aborted-key-deletion-reports-failure",
  "renewal-with-refused-marker-write-presents-nothing",
  "renewal-with-refused-credential-write-ends-session",
  "login-with-refused-credential-write-opens-nothing",
  "pending-login-refused-after-other-tab-logout",
  "no-web-locks-refuses-renewal-and-login",
  "logout-with-dropped-end-mark-reports-failure",
];

class SetupError extends Error {}

class SkipSignal extends Error {}

function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

/** `BASE64URL(SHA256(verifier))`, the S256 transform of RFC 7636 the service checks. */
function s256(verifier) {
  return base64url(createHash("sha256").update(verifier).digest());
}

/** An ES256-shaped token whose payload carries the claims the service puts in an Auth token. */
function authToken({ appId, subject, ttlSeconds }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "ES256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ aud: appId, sub: subject, iat: now, exp: now + ttlSeconds }),
  );
  return `${header}.${payload}.${base64url(randomBytes(64))}`;
}

/** A refusal in the service's `{ code, message }` shape. */
function refusal(status, code) {
  return { status, body: { code, message: code.replaceAll("_", " ") } };
}

/**
 * fluent-connect-service, as far as the App's credentials reach it. A scenario reads `log`,
 * scripts `accounts` and the plans, and releases what it holds; everything else answers the way
 * the commit named above does.
 */
class Service {
  constructor() {
    this.log = [];
    this.codes = new Map();
    this.families = [];
    this.reuses = 0;
    this.tokenTtlSeconds = 300;
    this.accounts = [];
    this.accountCount = 0;
    /** One override per `POST /auth/token`, in order: `"hold"` or `{ status, code }`. */
    this.tokenPlan = [];
    /** One override per `POST /auth/refresh`: `"hold"` or `{ status, code, hold? }`. */
    this.refreshPlan = [];
    /** One override per `DELETE /me/grant`: `{ status, code }`. */
    this.grantPlan = [];
    this.held = [];
  }

  nextAccount() {
    this.accountCount += 1;
    return this.accounts.shift() ?? `0x${this.accountCount.toString(16).padStart(40, "c")}`;
  }

  /** A code the wallet issues for one login attempt. */
  issueCode({ appId, redirectUri, challenge }) {
    const code = base64url(randomBytes(24));
    this.codes.set(code, {
      appId,
      challenge,
      origin: new URL(redirectUri).origin,
      issuedAt: Date.now(),
      spent: false,
    });
    return code;
  }

  requests(route) {
    return this.log.filter((entry) => entry.route === route);
  }

  /** Releases every held answer, in order. */
  release() {
    for (const resolve of this.held.splice(0)) resolve();
  }

  hold() {
    return new Promise((resolve) => this.held.push(resolve));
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
    if (method === "OPTIONS") return { status: 204, body: null, origin };
    const entry = { route, url: url.toString(), origin, authorization, body, at: Date.now() };
    this.log.push(entry);
    if (route === "POST /auth/token") return { ...(await this.redeem(entry)), origin };
    if (route === "POST /auth/refresh") return { ...(await this.refresh(entry)), origin };
    if (route === "POST /auth/revoke") return { ...this.revoke(entry), origin };
    if (route === "DELETE /me/grant") {
      const plan = this.grantPlan.shift();
      if (plan) return { ...refusal(plan.status, plan.code), origin };
      return { status: 200, body: {}, origin };
    }
    return { ...refusal(404, "not_found"), origin };
  }

  async redeem(entry) {
    const plan = this.tokenPlan.shift();
    if (plan && plan !== "hold") return refusal(plan.status, plan.code);
    const body = entry.body;
    if (!body || typeof body.code !== "string" || typeof body.code_verifier !== "string") {
      return refusal(400, "bad_request");
    }
    if (!entry.origin) return refusal(400, "origin_missing");
    const code = this.codes.get(body.code);
    if (!code || code.spent || Date.now() >= code.issuedAt + 60_000) {
      return refusal(401, "invalid_login_code");
    }
    if (entry.origin !== code.origin) return refusal(403, "origin_not_allowed");
    if (s256(body.code_verifier) !== code.challenge) return refusal(401, "invalid_login_code");
    code.spent = true;
    // The family exists from here: a held answer is one the service already committed.
    const family = {
      appId: code.appId,
      origin: code.origin,
      account: this.nextAccount(),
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
    entry.family = family;
    if (plan === "hold") await this.hold();
    return { status: 200, body: { account: family.account, token, refresh: family.current } };
  }

  async refresh(entry) {
    const plan = this.refreshPlan.shift();
    if (plan === "hold" || plan?.hold) await this.hold();
    if (plan && plan !== "hold") return refusal(plan.status, plan.code);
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
    return {
      status: 200,
      body: { token, refreshToken: family.current, refreshExpiresAt: family.expiresAt },
    };
  }

  revoke(entry) {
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
class Wallet {
  constructor(service, registered) {
    this.service = service;
    this.registered = registered;
    this.visits = [];
    /** One plan per visit: `"redirect"` (default) or `"hold"`. */
    this.plan = [];
  }

  answer(request) {
    const url = new URL(request.url());
    const query = Object.fromEntries(url.searchParams.entries());
    const visit = { query, code: null };
    this.visits.push(visit);
    const allowed = this.registered[query.app_id] ?? [];
    if (!allowed.includes(query.redirect_uri)) {
      return { status: 403, contentType: "text/plain", body: "redirect_uri_not_allowed" };
    }
    visit.code = this.service.issueCode({
      appId: query.app_id,
      redirectUri: query.redirect_uri,
      challenge: query.code_challenge,
    });
    if ((this.plan.shift() ?? "redirect") === "hold") {
      return { status: 200, contentType: "text/html", body: "<p>wallet login held</p>" };
    }
    const target = new URL(query.redirect_uri);
    target.searchParams.set("code", visit.code);
    target.searchParams.set("state", query.state);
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

/** Storage faults installed before any page script, at the browser's own storage API. */
const STORAGE_FAULTS = {
  /** `sessionStorage` reads and writes, but refuses every removal. */
  sessionRemoveFails: () => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (this === window.sessionStorage) {
        throw new DOMException("The removal was refused.", "SecurityError");
      }
      return original.call(this, key);
    };
  },
  /**
   * Once a scenario arms it in the tab's `sessionStorage` (`"remove"` or `"remove-and-write"`),
   * `localStorage` refuses every removal, and with `"remove-and-write"` also every write of App
   * credentials; reads keep working.
   */
  /**
   * Once a scenario arms it in the tab's `sessionStorage`, every IndexedDB `delete` request is
   * let succeed and its transaction is then aborted, so nothing it deleted is committed.
   */
  idbDeleteAbortsWhenArmed: () => {
    const { delete: remove } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.delete = function (query) {
      const request = remove.call(this, query);
      if (window.sessionStorage.getItem("fixture:idb-delete-fault")) {
        const transaction = this.transaction;
        request.addEventListener("success", () => transaction.abort());
      }
      return request;
    };
  },
  localRemoveFailsWhenArmed: () => {
    const armed = () => window.sessionStorage.getItem("fixture:local-storage-fault");
    const refuse = () => {
      throw new DOMException("The storage operation was refused.", "SecurityError");
    };
    const { removeItem, setItem } = Storage.prototype;
    Storage.prototype.removeItem = function (key) {
      if (this === window.localStorage && armed()) refuse();
      return removeItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (
        this === window.localStorage &&
        armed() === "remove-and-write" &&
        /^fluent:app-session:v2:[^:]+:\d+$/.test(key)
      )
        refuse();
      return setItem.call(this, key, value);
    };
  },
  /**
   * Once a scenario arms it in the tab's `sessionStorage`, `localStorage` refuses writes with a
   * full quota: every write with `"all"`, only writes of App credentials with `"credentials"`;
   * reads and removals keep working.
   */
  localWritesFailWhenArmed: () => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      const armed = window.sessionStorage.getItem("fixture:local-write-fault");
      if (
        this === window.localStorage &&
        (armed === "all" ||
          (armed === "credentials" && /^fluent:app-session:v2:[^:]+:\d+$/.test(key)))
      ) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      return setItem.call(this, key, value);
    };
  },
  /**
   * Once a scenario arms it in the tab's `sessionStorage`, `localStorage` accepts every write of
   * a key ending in `:ended` without keeping it; every other read and write works.
   */
  localEndMarkDroppedWhenArmed: () => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      if (
        this === window.localStorage &&
        key.endsWith(":ended") &&
        window.sessionStorage.getItem("fixture:end-mark-fault")
      )
        return;
      return setItem.call(this, key, value);
    };
  },
  /**
   * Once a scenario arms it in the origin's `localStorage`, every page of the context loaded
   * afterwards sees a browser without Web Locks: `navigator.locks` is `undefined`.
   */
  noWebLocksWhenArmed: () => {
    if (window.localStorage.getItem("fixture:no-web-locks")) {
      Object.defineProperty(Navigator.prototype, "locks", {
        configurable: true,
        get: () => undefined,
      });
    }
  },
};

/**
 * What a scenario receives: the browser, the fixture service and wallet, contexts whose every
 * request is answered by them or blocked, and the URL of a core source module.
 */
function makeEnv({ browser, baseUrl, service, contexts }) {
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
        const headers = {
          "access-control-allow-origin": answer.origin ?? "*",
          "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
          "access-control-allow-headers": "Authorization, Content-Type",
          vary: "Origin",
        };
        if (answer.body === null) return route.fulfill({ status: answer.status, headers });
        return route
          .fulfill({
            status: answer.status,
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify(answer.body),
          })
          .catch(() => {});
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
      external.push({ url: request.url(), method: request.method() });
      return route.abort("blockedbyclient");
    });
    return context;
  }

  return {
    baseUrl,
    serviceBase: `${SERVICE_ORIGIN}/api/v1`,
    walletLoginUrl: `${WALLET_ORIGIN}/login`,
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
    /** The URL the page imports a core module of this package from, by file name. */
    coreModule(name) {
      return `/@fs${path.join(PACKAGE_DIR, "src/core", name)}`;
    },
    skip(reason) {
      throw new SkipSignal(reason);
    },
  };
}

async function main() {
  if (process.argv.length > 2) {
    throw new SetupError(`no arguments are accepted, got ${process.argv.slice(2).join(" ")}`);
  }
  if (!existsSync(DIST_ENTRY) || !existsSync(DIST_CSS)) {
    throw new SetupError(`the built entry is missing (${DIST_ENTRY}); run the package build first`);
  }
  const playwrightTool = resolveTool("playwright");
  const viteTool = resolveTool("vite");
  const { chromium } = playwrightTool.require("playwright");
  const vite = await import(pathToFileURL(viteTool.entry).href);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const cacheDir = mkdtempSync(path.join(tmpdir(), "session-keys-lifecycle-vite-"));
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
    optimizeDeps: {
      entries: [
        path.join(HERE, "sessionKeysHarness.tsx"),
        path.join(PACKAGE_DIR, "src/core/sessionCredentials.ts"),
        path.join(PACKAGE_DIR, "src/core/sessionLogin.ts"),
      ],
    },
  });
  await server.listen();

  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  const report = {
    browser: `chromium ${browserVersion}`,
    requiredBrowser: `chromium ${BROWSER_VERSION}`,
    playwright: playwrightTool.version,
    vite: viteTool.version,
    node: process.version,
    expected: MANIFEST,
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

    const module = await server.ssrLoadModule("/sessionKeys.lifecycle.test.ts");
    const scenarios = module.SCENARIOS;
    if (!scenarios || typeof scenarios !== "object") {
      throw new SetupError("sessionKeys.lifecycle.test.ts registers no SCENARIOS");
    }
    report.discovered = Object.keys(scenarios).filter((name) => MANIFEST.includes(name));
    const unregistered = MANIFEST.filter((name) => typeof scenarios[name] !== "function");
    const unlisted = Object.keys(scenarios).filter((name) => !MANIFEST.includes(name));
    if (unregistered.length || unlisted.length) {
      throw new SetupError(
        `scenario manifest mismatch: unregistered ${JSON.stringify(unregistered)}, ` +
          `unlisted ${JSON.stringify(unlisted)}`,
      );
    }

    for (const name of MANIFEST) {
      const service = new Service();
      const contexts = [];
      const env = makeEnv({ browser, baseUrl, service, contexts });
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
    rmSync(cacheDir, { recursive: true, force: true });
  }

  console.log(`REPORT ${JSON.stringify(report, null, 2)}`);
  const complete =
    report.executed.length === MANIFEST.length &&
    report.passed.length + report.failed.length + report.skipped.length === MANIFEST.length;
  if (!complete) {
    console.log("RESULT incomplete: not every manifest scenario ran");
    return 1;
  }
  if (report.failed.length || report.skipped.length) {
    console.log(
      `RESULT ${report.failed.length} failed, ${report.skipped.length} skipped (a required skip fails) ` +
        `of ${MANIFEST.length}`,
    );
    return 1;
  }
  console.log(`RESULT all ${MANIFEST.length} scenarios passed`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(
      `SETUP FAILURE: ${error instanceof SetupError ? error.message : (error?.stack ?? error)}`,
    );
    process.exit(2);
  },
);
