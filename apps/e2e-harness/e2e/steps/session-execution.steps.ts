/**
 * The App's own execution with a Session grant, on the harness page `/?sessionKeys=<trust>`:
 * `fictional` compares the App's modules with the harness's made-up trust table, `shipped` with
 * the one the SDK ships, which does not trust them. The page shows the button "Run the App
 * action", which executes one covered call, and the status "App action result": `done`, or
 * `refused` and the error's code.
 *
 * Fakes, beside `e2e/fakeNetwork.ts`, all offline:
 * - the browser storage of a person who logged in with the wallet: the App's credentials, its
 *   session key (the P-256 generator point of the service's compiler vector, kept as a
 *   non-extractable `CryptoKey`) and the Session grant;
 * - fluent-connect-service at `9467e6d2`: the App metadata, the Session grant record and
 *   `POST /paymaster/{app_id}`;
 * - the ZeroDev bundler and the reads of the App account, as `viem` 2.52.0 asks for them: a
 *   receipt exists only after a submission.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import type { Page, Route } from "@playwright/test";
import {
  concat,
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  hexToBigInt,
  hexToBytes,
  numberToHex,
  parseAbi,
  parseAbiParameters,
  size,
  slice,
  zeroAddress,
} from "viem";
import { getUserOperationHash } from "viem/account-abstraction";

import { FLUENT_TESTNET_CHAIN_ID, SERVICE_URL } from "../fakeNetwork";
import { expect, Given, Then, When } from "../fixtures";

const APP_ID = "app_e2e00000000000000000000000000000";
const ORIGIN = "http://localhost:5190";
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const ENTRY_POINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const WEBAUTHN_SIGNER = "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3";
const X = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const Y = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const PUBKEY = `0x04${X.slice(2)}${Y.slice(2)}`;
const VALID_AFTER = 1_800_000_000;
const VALID_UNTIL = 1_800_003_600;
const TRANSACTION_HASH = `0x${"cc".repeat(32)}`;
const CREDENTIALS = `fluent:app-session:v2:${APP_ID}:${FLUENT_TESTNET_CHAIN_ID}`;
const GRANT_RECORD = `fluent:session-grant:v1:${APP_ID}:${ACCOUNT.toLowerCase()}:${FLUENT_TESTNET_CHAIN_ID}`;

const base64Url = (value: Uint8Array | string) => Buffer.from(value).toString("base64url");
const AUTH_TOKEN = `${base64Url("{}")}.${base64Url(JSON.stringify({ exp: VALID_UNTIL }))}.sig`;
const KEY = { kty: "EC", crv: "P-256", x: base64Url(hexToBytes(X)), y: base64Url(hexToBytes(Y)) };

const POLICY = {
  rules: [
    {
      target: BLEND,
      signature: "transfer(address,uint256)",
      selector: "0xa9059cbb",
      arguments: [
        { name: "to", type: "address", equals: "account" },
        { name: "amount", type: "uint256", equals: "0" },
      ],
      native_value_per_call: "0",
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
    },
  ],
  native_value_cap: { per_call: "0", per_period: "0" },
  token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
  period: "utc_day",
  paymaster: PAYMASTER,
};

const GRANT = {
  app_id: APP_ID,
  app_origin: ORIGIN,
  chain_id: FLUENT_TESTNET_CHAIN_ID,
  account: ACCOUNT,
  session_pubkey: { x: X, y: Y },
  revision: 1,
  policy: {
    ...POLICY,
    permission_flag: "0x0002",
    valid_after: VALID_AFTER,
    valid_until: VALID_UNTIL,
  },
  permission_id: "0xd41134e3",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: zeroAddress, selector: "0xe9ae5c53" },
  validity: { valid_after: VALID_AFTER, valid_until: VALID_UNTIL },
};

const METADATA = {
  app_id: APP_ID,
  name: "E2E Harness",
  logo_url: null,
  origins: [ORIGIN],
  session_keys: true,
  chain_id: FLUENT_TESTNET_CHAIN_ID,
  policy_revision: {
    ...POLICY,
    status: "active",
    revision: 1,
    max_grant_lifetime_seconds: 86_400,
  },
  module_manifest: {
    chain_id: FLUENT_TESTNET_CHAIN_ID,
    kernel_version: "0.3.3",
    entry_point_version: "0.7",
    // Made-up code hashes and commits, the ones `src/sessionTrustFixture.ts` trusts.
    modules: Object.entries({
      root_validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
      call_policy: "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
      paymaster: PAYMASTER,
      gas_policy: "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
      entry_point: ENTRY_POINT,
      webauthn_signer: WEBAUTHN_SIGNER,
      kernel_implementation: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
      timestamp_policy: "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
      kernel_factory: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
    }).map(([role, address], index) => ({
      role,
      address,
      code_hash: `0x${`f${index + 1}`.repeat(32)}`,
      source_repo: "https://example.invalid/fictional-modules",
      source_commit: `${index + 1}e`.repeat(20),
    })),
  },
};

type Operation = Record<string, Hex> & { sender: Hex; nonce: Hex; callData: Hex; signature: Hex };
type Rpc = { id: number; method: string; params: unknown[] };

/** What left the page for one scenario. */
type Outside = {
  sent: Operation[];
  sponsorAuthorizations: Array<string | undefined>;
  endSessionOnSponsorship: boolean;
  windows: number;
};
const outside = new WeakMap<Page, Outside>();
const outsideOf = (page: Page) => outside.get(page) as Outside;

function hashOf(op: Operation): Hex {
  const { sender, callData, factory, factoryData, paymaster, paymasterData } = op;
  return getUserOperationHash({
    chainId: FLUENT_TESTNET_CHAIN_ID,
    entryPointAddress: ENTRY_POINT,
    entryPointVersion: "0.7",
    userOperation: {
      sender,
      callData,
      factory,
      factoryData,
      paymaster,
      paymasterData,
      nonce: hexToBigInt(op.nonce),
      callGasLimit: hexToBigInt(op.callGasLimit),
      verificationGasLimit: hexToBigInt(op.verificationGasLimit),
      preVerificationGas: hexToBigInt(op.preVerificationGas),
      maxFeePerGas: hexToBigInt(op.maxFeePerGas),
      maxPriorityFeePerGas: hexToBigInt(op.maxPriorityFeePerGas),
      paymasterVerificationGasLimit: hexToBigInt(op.paymasterVerificationGasLimit),
      paymasterPostOpGasLimit: hexToBigInt(op.paymasterPostOpGasLimit),
      signature: op.signature,
    },
  });
}

const accountAbi = parseAbi([
  "struct PermissionConfig { bytes2 permissionFlag; address signer; bytes22[] policyData; }",
  "function permissionConfig(bytes4 pId) view returns (PermissionConfig)",
]);

/** The App account's reads: deployed, the grant's permission installed, its first nonce. */
async function answerChain(route: Route) {
  const { id, method, params } = route.request().postDataJSON() as Rpc;
  const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } });
  if (method === "eth_getCode" && sameAddress(params[0], ACCOUNT)) return reply("0x60");
  if (method !== "eth_call") return route.fallback();
  const { to, data } = params[0] as { to: string; data: Hex };
  if (sameAddress(to, ENTRY_POINT) && data.startsWith("0x35567e1a")) {
    const abi = parseAbi(["function getNonce(address sender, uint192 key) view returns (uint256)"]);
    const { args } = decodeFunctionData({ abi, data });
    return reply(concat([numberToHex(args[1], { size: 24 }), numberToHex(0n, { size: 8 })]));
  }
  if (sameAddress(to, ACCOUNT)) {
    return reply(
      encodeFunctionResult({
        abi: accountAbi,
        result: { permissionFlag: "0x0002", signer: WEBAUTHN_SIGNER, policyData: [] },
      }),
    );
  }
  return route.fallback();
}

const sameAddress = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

function receiptOf(op: Operation) {
  return {
    userOpHash: hashOf(op),
    entryPoint: ENTRY_POINT,
    sender: ACCOUNT,
    nonce: op.nonce,
    success: true,
    paymaster: PAYMASTER,
    actualGasCost: "0x1",
    actualGasUsed: "0x1",
    logs: [],
    receipt: {
      transactionHash: TRANSACTION_HASH,
      transactionIndex: "0x0",
      blockHash: `0x${"dd".repeat(32)}`,
      blockNumber: "0x1",
      from: PAYMASTER,
      to: ENTRY_POINT,
      status: "0x1",
      type: "0x2",
      contractAddress: null,
      cumulativeGasUsed: "0x1",
      gasUsed: "0x1",
      effectiveGasPrice: "0x1",
      logs: [],
      logsBloom: `0x${"00".repeat(256)}`,
    },
  };
}

async function answerBundler(route: Route, world: Outside) {
  const { id, method, params } = route.request().postDataJSON() as Rpc;
  const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } });
  if (method === "eth_chainId") return reply(numberToHex(FLUENT_TESTNET_CHAIN_ID));
  if (method === "eth_estimateUserOperationGas") {
    return reply({
      callGasLimit: numberToHex(91_000),
      verificationGasLimit: numberToHex(143_000),
      preVerificationGas: numberToHex(52_000),
    });
  }
  if (method === "eth_sendUserOperation") {
    const op = params[0] as Operation;
    world.sent.push(op);
    return reply(hashOf(op));
  }
  if (method === "eth_getUserOperationReceipt") {
    const op = world.sent.find((sent) => hashOf(sent) === params[0]);
    return reply(op ? receiptOf(op) : null);
  }
  return route.fulfill({
    json: { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} not faked` } },
  });
}

async function answerSponsorship(route: Route, page: Page, world: Outside) {
  const { id, params } = route.request().postDataJSON() as Rpc;
  const { userOp } = params[0] as { userOp: Operation };
  world.sponsorAuthorizations.push(route.request().headers().authorization);
  if (world.endSessionOnSponsorship) {
    await page.evaluate((key) => localStorage.removeItem(key), CREDENTIALS);
  }
  return route.fulfill({
    json: {
      jsonrpc: "2.0",
      id,
      result: {
        paymaster: PAYMASTER,
        paymasterData: `0x01${"00".repeat(12)}${"7b".repeat(65)}`,
        callGasLimit: userOp.callGasLimit ?? numberToHex(111_000),
        verificationGasLimit: userOp.verificationGasLimit,
        preVerificationGas: numberToHex(77_000),
        paymasterVerificationGasLimit: numberToHex(60_000),
        paymasterPostOpGasLimit: "0x0",
      },
    },
  });
}

/** Opens the App as the person left it: logged in, its session key held, `kept` in storage. */
async function openApp(
  page: Page,
  options: { trust: "fictional" | "shipped"; kept: boolean; recoverable: boolean },
) {
  const world: Outside = {
    sent: [],
    sponsorAuthorizations: [],
    endSessionOnSponsorship: false,
    windows: 0,
  };
  outside.set(page, world);
  page.on("popup", () => {
    world.windows += 1;
  });
  await page.route("https://rpc.testnet.fluent.xyz/", answerChain);
  await page.route("https://rpc.zerodev.app/**", (route) => answerBundler(route, world));
  await page.route("**/paymaster/**", (route) => answerSponsorship(route, page, world));
  await page.route(`${SERVICE_URL}/wallet/apps/**`, (route) => route.fulfill({ json: METADATA }));
  await page.route(`${SERVICE_URL}/me/grant?**`, (route) =>
    options.recoverable
      ? route.fulfill({ json: { ...GRANT, status: "live", usable: true } })
      : route.fulfill({ status: 404, json: { code: "grant_absent", message: "none" } }),
  );
  // The grant's validity is fixed, so the page's clock is set inside it.
  await page.clock.setFixedTime((VALID_AFTER + 100) * 1000);
  // Storage is written on an empty page of the same origin, before the App reads it.
  await page.route(`${ORIGIN}/empty`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>empty</title>" }),
  );
  await page.goto("/empty");
  await page.evaluate(
    async ({ key, privateKey, pubkey, slot, account, records }) => {
      const algorithm = { name: "ECDSA", namedCurve: "P-256" };
      const record = {
        privateKey: await crypto.subtle.importKey("jwk", privateKey, algorithm, false, ["sign"]),
        publicKey: await crypto.subtle.importKey("jwk", key, algorithm, true, ["verify"]),
        pubkey,
        account,
      };
      await new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open("fluent-connect-session-keys", 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const transaction = opening.result.transaction("keys", "readwrite");
          transaction.objectStore("keys").put(record, slot);
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            opening.result.close();
            resolve();
          };
        };
      });
      for (const [name, value] of records) localStorage.setItem(name, value);
    },
    {
      key: KEY,
      privateKey: { ...KEY, d: base64Url(hexToBytes(numberToHex(1, { size: 32 }))) },
      pubkey: PUBKEY,
      slot: `${APP_ID}/${FLUENT_TESTNET_CHAIN_ID}/current`,
      account: ACCOUNT,
      records: [
        [
          CREDENTIALS,
          JSON.stringify({
            v: 2,
            account: ACCOUNT,
            token: AUTH_TOKEN,
            refreshToken: "refresh-1",
            refreshExpiresAt: VALID_UNTIL,
            pubkey: PUBKEY,
          }),
        ],
        ...(options.kept
          ? [
              [
                GRANT_RECORD,
                JSON.stringify({
                  chainId: FLUENT_TESTNET_CHAIN_ID,
                  pubkey: PUBKEY,
                  grant: GRANT,
                }),
              ],
            ]
          : []),
      ] as Array<[string, string]>,
    },
  );
  const policyRead = page.waitForResponse(`${SERVICE_URL}/wallet/apps/**`);
  await page.goto(`/?sessionKeys=${options.trust}`);
  await policyRead;
  // A lost grant is read back, verified and kept before the App can use it.
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key) !== null, GRANT_RECORD))
    .toBe(true);
}

/** Opens an installed permission's signature and verifies it as Kernel's WebAuthn signer does. */
function signedBySessionKey(op: Operation): boolean {
  if (slice(op.signature, 0, 1) !== "0xff") return false;
  const [authenticatorData, clientDataJSON, , r, s, usePrecompiled] = decodeAbiParameters(
    parseAbiParameters("bytes, string, uint256, uint256, uint256, bool"),
    slice(op.signature, 1),
  );
  const challenge = base64Url(hexToBytes(hashOf(op)));
  if (clientDataJSON !== `{"type":"webauthn.get","challenge":"${challenge}"}`) return false;
  if (size(authenticatorData) !== 37 || !usePrecompiled) return false;
  const clientDataHash = createHash("sha256").update(clientDataJSON).digest();
  return verify(
    "sha256",
    Buffer.concat([hexToBytes(authenticatorData), clientDataHash]),
    { key: createPublicKey({ key: KEY, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    hexToBytes(concat([numberToHex(r, { size: 32 }), numberToHex(s, { size: 32 })])),
  );
}

Given("the App holds a Session grant for its session key", async ({ page }) => {
  await openApp(page, { trust: "fictional", kept: true, recoverable: false });
});

Given("the App lost its Session grant and the service still has it", async ({ page }) => {
  await openApp(page, { trust: "fictional", kept: false, recoverable: true });
});

Given(
  "the App holds a Session grant and the SDK does not trust the App's modules",
  async ({ page }) => {
    await openApp(page, { trust: "shipped", kept: true, recoverable: false });
  },
);

Given("the App session ends while Sponsorship is asked for", async ({ page }) => {
  outsideOf(page).endSessionOnSponsorship = true;
});

When("they run the App action", async ({ page }) => {
  await page.getByRole("button", { name: "Run the App action" }).click();
});

Then("the App action is done", async ({ page }) => {
  await expect(page.getByRole("status", { name: "App action result" })).toHaveText("done");
});

Then("the App action is refused with {string}", async ({ page }, code: string) => {
  await expect(page.getByRole("status", { name: "App action result" })).toHaveText(
    `refused ${code}`,
  );
});

Then("the bundler received 1 operation signed by the session key", async ({ page }) => {
  const { sent } = outsideOf(page);
  expect(sent).toHaveLength(1);
  expect(sent.map(signedBySessionKey)).toEqual([true]);
});

Then("the bundler received no operation", async ({ page }) => {
  expect(outsideOf(page).sent).toEqual([]);
});

Then("the App's Sponsorship paid for it with the App's Auth token", async ({ page }) => {
  const { sent, sponsorAuthorizations } = outsideOf(page);
  expect(sponsorAuthorizations).toEqual([`Bearer ${AUTH_TOKEN}`]);
  expect(sent.map((op) => op.paymaster.toLowerCase())).toEqual([PAYMASTER.toLowerCase()]);
});

Then("no wallet window or Review opened", async ({ page }) => {
  expect(outsideOf(page).windows).toBe(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
