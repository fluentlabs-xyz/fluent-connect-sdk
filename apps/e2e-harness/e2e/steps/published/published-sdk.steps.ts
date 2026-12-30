import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer, type Server } from "node:net";
import { extname, join, normalize } from "node:path";
import { expect, type Page } from "@playwright/test";
import { createBdd, test as base } from "playwright-bdd";
import {
  Service,
  Wallet,
} from "../../../../../packages/connect/test/browser/sessionKeys.runner.mjs";
import {
  FIXTURES,
  fileHashes,
  PROJECTS,
  type Project,
  REFERENCE,
  readSetup,
  run,
  type SetupRecord,
} from "../../../../../packages/connect/test/publishedSdkHarness";

// Steps of `features/published/published-sdk.feature`, run by `playwright.published.config.ts`
// against the projects its global setup installed from npm and built.
//
// Fakes, and what each mirrors:
// - fluent-connect-service and the wallet login page: `Service` and `Wallet` of
//   `packages/connect/test/browser/sessionKeys.runner.mjs`, which say what they mirror; the wallet
//   page answers at the `walletLoginUrl` the projects configure;
// - an External wallet: an EIP-1193 provider announced over EIP-6963, which answers the accounts,
//   chain and permission requests wagmi 2's injected connector sends on connect, with one fixed
//   account on chain 20994;
// - every other host, Privy and Reown included, is recorded and refused.
// These steps carry their own fixture rather than `e2e/fixtures.ts`, whose network fake answers
// the service for a Fluent ID and fails a scenario on any host it does not fake.

/** The App and pages the Wallet login projects configure, as the reference shows them. */
const APP_ID = "app_0123456789abcdef0123456789abcdef";
const WALLET_ORIGIN = "https://fluent-connect-wallet.vercel.app";
const SERVICE_ORIGIN = "https://api.fluent-connect.dev.gblend.xyz";
/** The Direct login project's own Privy client. */
const PRIVY_CLIENT_ID = "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1";
const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222";
const ACCOUNT_TEXT = "Your account: ";
/** Upper bound of a wait on a page condition or a server, not a sleep. */
const WAIT = { timeout: 30_000 };

type Running = { origin: string; stop: () => Promise<void> };
type Visit = { query: Record<string, string> };

/** What a scenario holds between its steps, released after it. */
type World = {
  projects: string;
  record: SetupRecord;
  service: Service;
  wallet: Wallet;
  /** The Redirect URIs registered for each App, which the wallet login page accepts exactly. */
  registered: Record<string, string[]>;
  /** What the page sent to a host no fake answers. */
  external: Array<{ url: string; headers: Record<string, string> }>;
  /** The App's origin: the only local origin the page may load. */
  origin: string | null;
  approved: string | null;
  server: Running | null;
  servers: Running[];
  occupier: Server | null;
  visits: Visit[];
  cancelled: Visit | null;
  account: string | null;
  privy: Promise<unknown> | null;
  starterConfig: string;
};

const starterConfigPath = (world: World) => join(world.projects, "starter/vite.config.ts");

export const test = base.extend<{ world: World }>({
  world: async ({ context }, use) => {
    const { projects, record } = readSetup();
    const service = new Service();
    const registered: Record<string, string[]> = {};
    const world: World = {
      projects,
      record,
      service,
      wallet: new Wallet(service, registered),
      registered,
      external: [],
      origin: null,
      approved: null,
      server: null,
      servers: [],
      occupier: null,
      visits: [],
      cancelled: null,
      account: null,
      privy: null,
      starterConfig: "",
    };
    world.starterConfig = readFileSync(starterConfigPath(world), "utf8");
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === world.origin) return route.continue();
      if (url.origin === SERVICE_ORIGIN) {
        const answer = await world.service.answer(request);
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
        const answer = world.wallet.answer(request);
        return route.fulfill({
          status: answer.status,
          headers: answer.headers ?? {},
          contentType: answer.contentType,
          body: answer.body,
        });
      }
      world.external.push({ url: request.url(), headers: request.headers() });
      return route.abort("blockedbyclient");
    });
    await use(world);
    for (const server of world.servers) await server.stop();
    if (world.occupier) await close(world.occupier);
    // The starter's approved port belongs to the scenario that chose it.
    writeFileSync(starterConfigPath(world), world.starterConfig);
  },
});

export const { Given, When, Then } = createBdd(test);

function close(server: Server): Promise<void> {
  return new Promise((done) => server.close(() => done()));
}

/** Holds `port` on `localhost`, as another program holding the developer's preferred port does. */
function hold(port: number): Promise<Server | null> {
  return new Promise((done) => {
    const server = createNetServer();
    server.once("error", () => done(null));
    server.listen(port, "localhost", () => done(server));
  });
}

/** The first port from `from` up that `localhost` can bind, checked by binding it. */
async function freeLoopbackPort(from: number): Promise<number> {
  for (let port = from; port < from + 200; port += 1) {
    const server = await hold(port);
    if (server) {
      await close(server);
      return port;
    }
  }
  throw new Error(`no free loopback port from ${from}`);
}

/**
 * Starts `args` with Node in `cwd` and resolves with the origin it prints as its local URL, or
 * rejects with its output when it exits first.
 */
function serve(cwd: string, args: string[]): Promise<Running> {
  return new Promise((done, fail) => {
    const child: ChildProcess = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", NEXT_TELEMETRY_DISABLED: "1" },
    });
    let output = "";
    let started = false;
    const stop = () =>
      new Promise<void>((stopped) => {
        if (child.exitCode !== null) return stopped();
        child.once("exit", () => stopped());
        child.kill("SIGTERM");
      });
    const read = (chunk: Buffer) => {
      output += chunk;
      const local = output.match(/Local:\s+(http:\/\/[^\s/]+)/);
      if (local && !started) {
        started = true;
        done({ origin: local[1] ?? "", stop });
      }
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("exit", (code) => {
      if (!started) fail(new Error(`exited with ${code} before serving:\n${output}`));
    });
  });
}

async function starterDev(world: World): Promise<Running> {
  const dir = join(world.projects, "starter");
  const running = await serve(dir, [join(dir, "node_modules/vite/bin/vite.js")]);
  world.servers.push(running);
  return running;
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** Serves the static build in `root` on an ephemeral `localhost` port, as a static host does. */
function serveStatic(root: string): Promise<Running> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = normalize(join(root, path === "/" ? "index.html" : path));
    if (!file.startsWith(root) || !existsSync(file)) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((done) => {
    server.listen(0, "localhost", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      done({
        origin: `http://localhost:${port}`,
        stop: () => new Promise((stopped) => server.close(() => stopped())),
      });
    });
  });
}

function preferredPort(world: World): number {
  const port = Number(world.starterConfig.match(/port: (\d+)/)?.[1]);
  expect(port, "the starter's Vite config names its port").toBeGreaterThan(0);
  return port;
}

/** Writes `port` where the starter's dev server reads it, as an approved plan does. */
async function approvePort(world: World): Promise<void> {
  const preferred = preferredPort(world);
  const port = await freeLoopbackPort(preferred + 1);
  writeFileSync(
    starterConfigPath(world),
    world.starterConfig.replace(`port: ${preferred}`, `port: ${port}`),
  );
  world.approved = `http://localhost:${port}`;
  world.registered[APP_ID] = [`${world.approved}/`];
}

/** Uses `running` as the App, registering its root as the App's Redirect URI. */
function useApp(world: World, running: Running): void {
  world.origin = running.origin;
  world.registered[APP_ID] = [`${running.origin}/`];
}

async function openApp(page: Page, world: World): Promise<void> {
  expect(world.origin, "no App is running").not.toBeNull();
  if (new URL(page.url()).origin !== world.origin) await page.goto(`${world.origin}/`);
}

/** Resolves with the account `Account` renders, once it renders one. */
async function shownAccount(page: Page): Promise<string> {
  await page.waitForFunction(
    `document.body.innerText.includes(${JSON.stringify(ACCOUNT_TEXT)})`,
    undefined,
    WAIT,
  );
  const text = (await page.textContent("body")) ?? "";
  return text.slice(text.indexOf(ACCOUNT_TEXT) + ACCOUNT_TEXT.length).slice(0, 42);
}

/** Starts a Wallet login with Google and resolves with the wallet login page's visit. */
async function startLogin(page: Page, world: World): Promise<Visit> {
  await openApp(page, world);
  const before = world.wallet.visits.length;
  await page.getByRole("button", { name: /^connect/i }).click(WAIT);
  await page.getByRole("button", { name: "Continue with Google", exact: true }).click(WAIT);
  await page.waitForURL(
    (url) => url.origin === WALLET_ORIGIN || world.wallet.visits.length > before,
    WAIT,
  );
  const visit = world.wallet.visits[before] as Visit | undefined;
  expect(visit, "the login reached no wallet login page").toBeDefined();
  world.visits.push(visit as Visit);
  return visit as Visit;
}

function lastVisit(world: World): Visit {
  const visit = world.visits.at(-1);
  expect(visit, "no Wallet login started").toBeDefined();
  return visit as Visit;
}

function privyRequests(world: World) {
  return world.external.filter((entry) => /privy/i.test(entry.url));
}

/** An EIP-1193 provider holding `EXTERNAL_WALLET` on chain 20994, announced over EIP-6963. */
const EXTERNAL_WALLET_SCRIPT = `(() => {
  const account = ${JSON.stringify(EXTERNAL_WALLET)};
  const permission = [
    { parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: [account] }] },
  ];
  // The page is not authorized before the person connects, so nothing reconnects on load.
  let authorized = false;
  const provider = {
    async request({ method }) {
      switch (method) {
        case "eth_requestAccounts":
          authorized = true;
          return [account];
        case "eth_accounts":
          return authorized ? [account] : [];
        case "wallet_requestPermissions":
          authorized = true;
          return permission;
        case "wallet_getPermissions":
          return authorized ? permission : [];
        case "eth_chainId":
          return "0x5202";
        case "net_version":
          return "20994";
        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain":
          return null;
        default:
          throw Object.assign(new Error("Unsupported method " + method), { code: 4200 });
      }
    },
    // The account and chain never change, so no event is ever emitted.
    on() { return provider; },
    removeListener() { return provider; },
  };
  const detail = Object.freeze({
    info: Object.freeze({
      uuid: "8a6b3c1e-0f2d-4c5b-9a7e-1d2c3b4a5f60",
      name: "Fixture Wallet",
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>",
      rdns: "test.fixture.wallet",
    }),
    provider,
  });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();`;

Given("the projects installed from npm", ({ world }) => {
  for (const project of PROJECTS) {
    expect(existsSync(join(world.projects, project, "node_modules")), project).toBe(true);
  }
});

Then("every project installs the pinned SDK, resolved from the registry", ({ world }) => {
  const pinned = readFileSync(REFERENCE, "utf8").match(
    /Install exactly the published version: `@fluent\.xyz\/connect@([^`]+)`/,
  )?.[1];
  expect(pinned, "the Wallet login reference pins a version").toBeTruthy();
  const lockfile = readFileSync(join(world.projects, "pnpm-lock.yaml"), "utf8");
  expect(lockfile).toContain(
    `\n  '@fluent.xyz/connect@${pinned}':\n    resolution: {integrity: sha512-`,
  );
  for (const project of PROJECTS) {
    const read = (path: string) =>
      JSON.parse(readFileSync(join(world.projects, project, path), "utf8"));
    expect(read("package.json").dependencies["@fluent.xyz/connect"], project).toBe(pinned);
    expect(read("node_modules/@fluent.xyz/connect/package.json").version, project).toBe(pinned);
  }
});

Then("the build of {string} succeeded", ({ world }, project: string) => {
  const build = world.record.builds[project as Project];
  expect(build, `${project} is one of the projects`).toBeDefined();
  expect(build.code, build.output.slice(-4000)).toBe(0);
});

Then("the starter turns sessionKeys on for testnet with no privyClientId", ({ world }) => {
  const app = readFileSync(join(world.projects, "starter/src/App.tsx"), "utf8");
  expect(app).toMatch(/network: "testnet"/);
  expect(app).toMatch(/sessionKeys: true/);
  expect(app).not.toMatch(/privyClientId/);
});

Given("another program holds the starter's preferred port", async ({ world }) => {
  // A port something else already holds is held all the same.
  world.occupier = await hold(preferredPort(world));
});

Then("the starter's dev server fails rather than move to another port", async ({ world }) => {
  await expect(starterDev(world)).rejects.toThrow(/Port \d+ is already in use/);
});

When("a free loopback port is chosen and written to the starter's config", async ({ world }) => {
  await approvePort(world);
  expect(world.approved).not.toBe(`http://localhost:${preferredPort(world)}`);
});

When("the starter's dev server starts", async ({ world }) => {
  world.server = await starterDev(world);
});

Then("the starter runs on the approved origin", ({ world }) => {
  expect(world.server?.origin).toBe(world.approved);
  world.origin = world.approved;
});

When("the starter's dev server restarts", async ({ world }) => {
  await world.server?.stop();
  world.server = await starterDev(world);
});

When("the person starts a Wallet login", async ({ page, world }) => {
  await startLogin(page, world);
});

Then("the wallet login page receives the approved callback, exactly", ({ world }) => {
  const { query } = lastVisit(world);
  expect(query.redirect_uri).toBe(`${world.approved}/`);
  expect(query.app_id).toBe(APP_ID);
});

Given("the starter runs on an approved loopback port", async ({ page, world }) => {
  await approvePort(world);
  const running = await starterDev(world);
  expect(running.origin).toBe(world.approved);
  useApp(world, running);
  await openApp(page, world);
});

When("the person completes a simulated Wallet login", async ({ page, world }) => {
  await startLogin(page, world);
  await page.waitForURL((url) => url.origin === world.origin, WAIT);
  world.account = await shownAccount(page);
});

Then("the page shows the App account the service redeemed for the App's origin", ({ world }) => {
  const redeemed = world.service.requests("POST /auth/token");
  expect(redeemed.at(-1)?.origin).toBe(world.origin);
  expect(world.account).toBe(world.service.families.at(-1)?.account);
});

Then("the code and state have left the address bar", ({ page, world }) => {
  const here = new URL(page.url());
  expect(`${here.origin}${here.pathname}`).toBe(`${world.origin}/`);
  expect(here.searchParams.has("code")).toBe(false);
  expect(here.searchParams.has("state")).toBe(false);
});

Then("the page never contacted Privy", ({ world }) => {
  expect(privyRequests(world)).toEqual([]);
});

When("the person reloads the page", async ({ page }) => {
  await page.reload();
});

Then("the page shows the same App account, redeemed once", async ({ page, world }) => {
  expect(await shownAccount(page)).toBe(world.account);
  expect(world.service.requests("POST /auth/token")).toHaveLength(1);
});

Given("the wallet login page holds the next login", ({ world }) => {
  world.wallet.plan.push("hold");
});

When("they go back to the App", async ({ page, world }) => {
  world.cancelled = lastVisit(world);
  await page.goBack();
});

Then("the page asks them to connect, with nothing redeemed", async ({ page, world }) => {
  await expect(page.getByText("Connect to continue.")).toBeVisible(WAIT);
  expect(world.service.requests("POST /auth/token")).toEqual([]);
});

Then("the fresh login has a state of its own", ({ world }) => {
  expect(lastVisit(world).query.state).not.toBe(world.cancelled?.query.state);
});

Given("the person's browser has an External wallet", async ({ context }) => {
  await context.addInitScript(EXTERNAL_WALLET_SCRIPT);
});

When("they connect the External wallet", async ({ page, world }) => {
  await page.getByRole("button", { name: /^connect/i }).click(WAIT);
  await page.getByRole("button", { name: "Connect with other wallets" }).click(WAIT);
  await page.getByRole("button", { name: "Fixture Wallet", exact: true }).click(WAIT);
  world.account = await shownAccount(page);
});

Then("the page shows the External wallet's address", ({ world }) => {
  expect(world.account?.toLowerCase()).toBe(EXTERNAL_WALLET);
});

Then("the wallet login page was never opened and nothing was redeemed", ({ world }) => {
  expect(world.wallet.visits).toEqual([]);
  expect(world.service.requests("POST /auth/token")).toEqual([]);
});

Then(
  "the own tests of {string} pass, {int} of them",
  async ({ world }, project: string, count: number) => {
    const tests = await run("pnpm", ["test"], join(world.projects, project));
    expect(tests.code, tests.output.slice(-4000)).toBe(0);
    expect(tests.output).toMatch(new RegExp(`Tests\\s+${count} passed \\(${count}\\)`));
  },
);

Then("every file of {string} is as the fixture holds it", ({ world }, project: string) => {
  const fixture = Object.fromEntries(fileHashes(join(FIXTURES, project)));
  expect(Object.fromEntries(fileHashes(join(world.projects, project)))).toEqual(fixture);
});

Then(
  "the Next.js build serves the routes {string} and {string}",
  ({ world }, first: string, second: string) => {
    const manifest = join(world.projects, "existing-next/.next/app-path-routes-manifest.json");
    const routes = Object.values(JSON.parse(readFileSync(manifest, "utf8")));
    expect(routes).toEqual(expect.arrayContaining([first, second]));
  },
);

When("the Next.js project starts on a free loopback port", async ({ world }) => {
  const dir = join(world.projects, "existing-next");
  const port = await freeLoopbackPort(3000);
  const next = join(dir, "node_modules/next/dist/bin/next");
  const running = await serve(dir, [next, "start", "--hostname", "localhost", "--port", `${port}`]);
  world.servers.push(running);
  expect(running.origin).toBe(`http://localhost:${port}`);
  useApp(world, running);
});

Then("the wallet login page received the App's root as the callback", ({ world }) => {
  expect(lastVisit(world).query.redirect_uri).toBe(`${world.origin}/`);
});

Then(
  "the Direct login project names its own privyClientId and no Wallet login option",
  ({ world }) => {
    const app = readFileSync(join(world.projects, "direct-login/src/App.tsx"), "utf8");
    expect(app).toContain(`privyClientId: "${PRIVY_CLIENT_ID}"`);
    expect(app).not.toMatch(/sessionKeys|walletLoginUrl|redirectUri/);
  },
);

When("the Direct login build is served", async ({ page, world }) => {
  const running = await serveStatic(join(world.projects, "direct-login/dist"));
  world.servers.push(running);
  world.origin = running.origin;
  world.privy = page.waitForRequest(
    (request) => request.headers()["privy-client-id"] === PRIVY_CLIENT_ID,
    WAIT,
  );
  await page.goto(`${running.origin}/`);
});

Then("Privy starts with the project's own client", async ({ world }) => {
  await expect(world.privy).resolves.toBeTruthy();
});
