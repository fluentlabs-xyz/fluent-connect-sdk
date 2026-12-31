/**
 * What an operation of the App account leaves for the next one: the record of a submission nobody
 * answered, and the Session grant a refused Sponsorship request ends.
 *
 * Fakes, offline:
 * - `fetch`: the chain's JSON-RPC, where the EntryPoint's `UserOperationEvent` of an included
 *   operation is a log, the ZeroDev bundler as `viem@2.52.0` asks it, and
 *   `POST /paymaster/{app_id}` of fluent-connect-service at `9467e6d2`, which answers a busy or
 *   timed-out estimate with HTTP 503 and `-32603`;
 * - `localStorage` and Web Locks, which Node lacks;
 * - the clock and the timers, so that an inclusion window passes at once.
 */
import {
  type Chain,
  concat,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  type Hex,
  hexToBigInt,
  numberToHex,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  slice,
  zeroAddress,
} from "viem";
import { entryPoint07Address } from "viem/account-abstraction";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FluentAuthError } from "./authToken";
import {
  executeSessionCalls,
  forgetSessionOperations,
  OutsideSessionError,
} from "./sessionExecution";
import { readSessionGrant, storeSessionGrant } from "./sessionGrant";
import type { SessionGrant } from "./sessionGrantPolicy";

const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const WEBAUTHN_SIGNER = "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3";
const X = `0x${"6b".repeat(32)}` as const;
const Y = `0x${"4f".repeat(32)}` as const;
const PUBKEY = `0x04${X.slice(2)}${Y.slice(2)}` as const;
const NOW = 1_800_000_100;

const GRANT = {
  app_id: "app_test",
  app_origin: "https://app.test",
  chain_id: 20994,
  account: ACCOUNT,
  session_pubkey: { x: X, y: Y },
  revision: 1,
  policy: {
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
    ],
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [],
    period: "utc_day",
    paymaster: PAYMASTER,
    permission_flag: "0x0002",
    valid_after: NOW - 100,
    valid_until: NOW + 86_400,
  },
  permission_id: "0xd41134e3",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: zeroAddress, selector: "0xe9ae5c53" },
  validity: { valid_after: NOW - 100, valid_until: NOW + 86_400 },
} as unknown as SessionGrant;

const CALL = {
  to: BLEND,
  value: 0n,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ACCOUNT, 0n] }),
} as const;

const chain = {
  id: 20994,
  name: "Fluent Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.test"] } },
} as const satisfies Chain;

const accountAbi = parseAbi([
  "struct PermissionConfig { bytes2 permissionFlag; address signer; bytes22[] policyData; }",
  "function permissionConfig(bytes4 pId) view returns (PermissionConfig)",
]);

type Operation = Record<string, Hex>;
/** The gas an estimate and an approval state. */
const GAS = {
  callGasLimit: "0x1000",
  verificationGasLimit: "0x2000",
  preVerificationGas: "0x3000",
  paymasterVerificationGasLimit: "0xea60",
  paymasterPostOpGasLimit: "0x0",
};

const TRANSACTION_HASH = `0x${"cd".repeat(32)}`;
const BLOCK_HASH = `0x${"ef".repeat(32)}`;
const REVERT_REASON = "0x08c379a0 at https://key:secret@bundler.test";
const SLOW = "The network was slow to estimate the operation, so it was not sent. Try again.";

const userOperationEvent = parseAbiItem(
  "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
);

/** The EntryPoint's `UserOperationEvent` of the included operation `userOpHash`. */
const eventLog = (userOpHash: Hex) => ({
  address: entryPoint07Address,
  topics: encodeEventTopics({
    abi: [userOperationEvent],
    args: { userOpHash, sender: ACCOUNT, paymaster: PAYMASTER },
  }),
  data: encodeAbiParameters(parseAbiParameters("uint256, bool, uint256, uint256"), [
    0n,
    world.included === "succeeded",
    1n,
    1n,
  ]),
  blockNumber: "0x1f4",
  blockHash: BLOCK_HASH,
  transactionHash: TRANSACTION_HASH,
  transactionIndex: "0x0",
  logIndex: "0x0",
  removed: false,
});

/** The transaction that included `userOpHash`, as `eth_getTransactionReceipt` answers it. */
const transactionReceipt = (userOpHash: Hex) => ({
  transactionHash: TRANSACTION_HASH,
  transactionIndex: "0x0",
  blockHash: BLOCK_HASH,
  blockNumber: "0x1f4",
  from: PAYMASTER,
  to: entryPoint07Address,
  status: "0x1",
  type: "0x2",
  contractAddress: null,
  cumulativeGasUsed: "0x1",
  gasUsed: "0x1",
  effectiveGasPrice: "0x1",
  logs: [eventLog(userOpHash)],
  logsBloom: `0x${"00".repeat(256)}`,
});

/** What the chain, the bundler and the service hold in one case. */
let world: {
  /** The JSON-RPC error the service gives every request, or `null` while it approves. */
  refusal: { code: number; message: string; data?: unknown } | null;
  /** What an approval states instead of `GAS`. */
  approval: Partial<typeof GAS>;
  /** The JSON-RPC error the bundler answers a submission with, or `null` when its answer is lost. */
  rejection: { code: number; message: string } | null;
  /** The next EntryPoint sequence of every nonce key. */
  sequence: bigint;
  /** Whether the App account has code, and whether Kernel holds the permission or cannot say. */
  deployed: boolean;
  installed: boolean | "unreadable";
  /** How many of the next Sponsorship requests the service answers busy, with HTTP 503. */
  busy: number;
  storageFull: boolean;
  estimates: Operation[];
  sponsored: Operation[];
  sent: Operation[];
  /** The bundler's `eth_getUserOperationReceipt` requests. */
  receiptsAsked: number;
  /** The chain's `eth_getLogs` requests, and whether it fails them. */
  logsAsked: number;
  logsFail: boolean;
  /**
   * Whether the chain's `eth_getLogs` and the bundler's `eth_getUserOperationReceipt` go
   * unanswered until the transport gives up on them, as from a network that has gone quiet.
   */
  silent: boolean;
  /** Whether the chain included what was submitted, and whether its calls succeeded there. */
  included: "no" | "succeeded" | "reverted";
};
let stored: Map<string, string>;
/** The operation whose `UserOperationEvent` the chain last showed. */
let loggedHash: Hex;

async function fakeFetch(url: string | URL, init: RequestInit): Promise<Response> {
  const { id, method, params } = JSON.parse(String(init.body)) as {
    id: number;
    method: string;
    params: unknown[];
  };
  const answer = (result: unknown) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
      headers: { "content-type": "application/json" },
    });
  const failure = (error: { code: number; message: string }, status = 200) =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id, error }), {
      status,
      headers: { "content-type": "application/json", "retry-after": "1" },
    });
  // Settles as `fetch` does when the transport's deadline aborts the request: never answered.
  const unanswered = () =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError")),
      );
    });
  switch (method) {
    case "eth_getCode":
      return answer(world.deployed ? "0x60" : "0x");
    case "eth_gasPrice":
      return answer("0x3b9aca00");
    case "eth_blockNumber":
      return answer("0x1f4");
    case "eth_getLogs": {
      world.logsAsked += 1;
      if (world.logsFail) return failure({ code: -32000, message: "query timeout" });
      if (world.silent) return unanswered();
      const [userOpHash] = ((params[0] as { topics: Hex[] }).topics ?? []).slice(1);
      if (world.included === "no" || world.sent.length === 0 || !userOpHash) return answer([]);
      loggedHash = userOpHash;
      return answer([eventLog(userOpHash)]);
    }
    case "eth_getTransactionReceipt":
      return answer(transactionReceipt(loggedHash));
    case "eth_call": {
      const { to, data } = params[0] as { to: string; data: Hex };
      if (to.toLowerCase() === ACCOUNT.toLowerCase()) {
        // A call to an address with no code returns nothing, which does not decode.
        if (!world.deployed) return answer("0x");
        if (world.installed === "unreadable") {
          return failure({ code: -32000, message: "execution reverted" });
        }
        return answer(
          encodeFunctionResult({
            abi: accountAbi,
            result: {
              permissionFlag: "0x0002",
              signer: world.installed ? WEBAUTHN_SIGNER : zeroAddress,
              policyData: [],
            },
          }),
        );
      }
      // `getNonce(address,uint192)`: the key fills the nonce's first 24 bytes.
      const nonceKey = hexToBigInt(slice(data, 36, 68));
      return answer(
        encodeAbiParameters([{ type: "uint256" }], [(nonceKey << 64n) + world.sequence]),
      );
    }
    case "eth_estimateUserOperationGas":
      world.estimates.push(params[0] as Operation);
      return answer(GAS);
    case "eth_sendUserOperation":
      world.sent.push(params[0] as Operation);
      if (world.rejection !== null) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: world.rejection }));
      }
      // The bundler's answer never reaches the browser.
      throw new TypeError("Failed to fetch");
    case "eth_getUserOperationReceipt":
      world.receiptsAsked += 1;
      if (world.silent) return unanswered();
      return answer(
        world.included !== "no" && world.sent.length > 0
          ? {
              userOpHash: params[0],
              entryPoint: entryPoint07Address,
              sender: ACCOUNT,
              success: world.included === "succeeded",
              reason: REVERT_REASON,
              paymaster: PAYMASTER,
              nonce: "0x0",
              actualGasCost: "0x1",
              actualGasUsed: "0x1",
              logs: [],
              receipt: transactionReceipt(params[0] as Hex),
            }
          : null,
      );
    case "zd_sponsorUserOperation": {
      world.sponsored.push((params[0] as { userOp: Operation }).userOp);
      if (world.busy > 0) {
        world.busy -= 1;
        return failure({ code: -32603, message: "call gas estimate timed out, retry" }, 503);
      }
      if (world.refusal !== null) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: world.refusal }));
      }
      const paymasterData = `0x01${"00".repeat(12)}${"7b".repeat(65)}`;
      return answer({ ...GAS, ...world.approval, paymaster: PAYMASTER, paymasterData });
    }
    default:
      throw new Error(`no fake answers ${method} at ${url}`);
  }
}

let key: CryptoKeyPair;

const held = async () => ({
  grant: GRANT,
  key: { ...key, pubkey: PUBKEY },
  authToken: "token",
  operationGasCeiling: 600_000n,
});

const execute = (current = held) =>
  executeSessionCalls({
    calls: [CALL],
    current,
    environment: { chain, sponsorshipUrl: "https://service.test" },
  });

/** Executes an operation whose submission nobody answers, until its inclusion window passes. */
async function executeUnanswered() {
  world.silent = true;
  const run = execute().catch((error: unknown) => error);
  const asked = world.logsAsked + world.receiptsAsked;
  await vi.waitFor(() => expect(world.logsAsked + world.receiptsAsked).toBeGreaterThan(asked));
  await vi.advanceTimersByTimeAsync(151_000);
  world.silent = false;
  return run;
}

/** Runs `operation` to its end, moving the clock past each delay it waits through. */
async function throughDelays<T>(operation: Promise<T>): Promise<T> {
  let ended = false;
  const run = operation.finally(() => {
    ended = true;
  });
  run.catch(() => {});
  while (!ended) await vi.advanceTimersByTimeAsync(100);
  return run;
}

/** What each request asks for: its JSON-RPC method, or which contract read an `eth_call` is. */
function readOf(init: RequestInit) {
  const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
  if (method !== "eth_call") return method;
  const { to } = params[0] as { to: string };
  return to.toLowerCase() === ACCOUNT.toLowerCase() ? "permissionConfig" : "getNonce";
}

/** The nonce mode byte of an operation: `0x01` enables the permission, `0x00` uses it. */
const nonceModeOf = (operation: Operation | undefined) => slice(nonceKeyOf(operation), 0, 1);

/** The nonce key of a sponsored operation: Kernel's 24 bytes, the last two the App's own. */
const nonceKeyOf = (operation: Operation | undefined) =>
  slice(numberToHex(BigInt(operation?.nonce ?? 0), { size: 32 }), 0, 24);

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW * 1000 });
  world = {
    refusal: null,
    approval: {},
    rejection: null,
    sequence: 0n,
    deployed: true,
    installed: true,
    busy: 0,
    storageFull: false,
    estimates: [],
    sponsored: [],
    sent: [],
    receiptsAsked: 0,
    logsAsked: 0,
    logsFail: false,
    silent: false,
    included: "no",
  };
  loggedHash = "0x";
  stored = new Map();
  key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if (world.storageFull) throw new DOMException("full", "QuotaExceededError");
      stored.set(name, value);
    },
    removeItem: (name: string) => stored.delete(name),
  });
  vi.stubGlobal("navigator", {
    locks: { request: (_name: string, work: () => Promise<unknown>) => work() },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("executeSessionCalls", () => {
  it("estimates with the paymaster the grant pins and asks Sponsorship without one", async () => {
    await executeUnanswered();
    expect(world.estimates[0]?.paymaster).toBe(PAYMASTER);
    // The mode byte, two 6-byte times and a 65-byte signature.
    expect(world.estimates[0]?.paymasterData).toHaveLength(2 + 2 * 78);
    expect(world.sponsored[0]).not.toHaveProperty("paymaster");
    expect(world.sponsored[0]?.verificationGasLimit).toBe(GAS.verificationGasLimit);
  });

  it("names the operation when it cannot tell whether the chain included it", async () => {
    expect(await executeUnanswered()).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      message: expect.stringMatching(/^User operation 0x[0-9a-f]{64} was sent/),
    });
  });

  it("rejects an operation that reverted with its transaction and not the bundler's words", async () => {
    world.included = "reverted";
    const error = await execute().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      message: expect.stringMatching(/^User operation 0x[0-9a-f]{64} reverted on the chain/),
      cause: { transactionHash: TRANSACTION_HASH },
    });
    expect(`${(error as Error).message}${JSON.stringify((error as Error).cause)}`).not.toContain(
      "secret",
    );
    expect(world.sent).toHaveLength(1);
  });

  it("moves to a fresh nonce key after a submission the chain never included", async () => {
    await executeUnanswered();
    await executeUnanswered();
    const [lost, next] = world.sponsored.map(nonceKeyOf);
    expect(slice(next as Hex, 0, 22)).toBe(slice(lost as Hex, 0, 22));
    expect(next).not.toBe(lost);
  });

  it("keeps the nonce key when the chain used the nonce of an unanswered submission", async () => {
    await executeUnanswered();
    world.sequence = 1n;
    await executeUnanswered();
    const [included, next] = world.sponsored;
    expect(nonceKeyOf(next)).toBe(nonceKeyOf(included));
    expect(BigInt(next?.nonce ?? 0)).toBe(BigInt(included?.nonce ?? 0) + 1n);
  });

  it("sends nothing when the browser cannot keep the record of the operation", async () => {
    world.storageFull = true;
    await expect(execute()).rejects.toMatchObject({ code: "unsupported_host" });
    // Nor is the service asked for a Hold that no operation would use.
    expect(world.sponsored).toEqual([]);
    expect(world.sent).toEqual([]);
  });

  it("sends nothing when the session ends while its key signs", async () => {
    let ended = false;
    const sign = crypto.subtle.sign.bind(crypto.subtle);
    const signing = vi.spyOn(crypto.subtle, "sign").mockImplementation(async (...args) => {
      const signature = await sign(...args);
      ended = true;
      return signature;
    });
    const current = async () => {
      if (ended) throw new FluentAuthError("consent_required", "The session ended.");
      return held();
    };
    await expect(execute(current)).rejects.toMatchObject({ code: "consent_required" });
    expect(signing).toHaveBeenCalledOnce();
    expect(world.sent).toEqual([]);
  });

  it("leaves no record of an operation whose session ends while Sponsorship is asked", async () => {
    const answer = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (String(init.body).includes("zd_sponsorUserOperation")) {
        forgetSessionOperations(GRANT.app_id, ACCOUNT, chain.id);
      }
      return answer(url, init);
    });
    world.refusal = { code: -32000, message: "session_spend_cap_exceeded" };
    await expect(execute()).rejects.toMatchObject({ code: "budget_exhausted" });
    expect(stored.size).toBe(0);
  });

  it("uses a fresh nonce key after a conflict whose record the storage refused", async () => {
    world.refusal = { code: -32000, message: "session_nonce_conflict" };
    const answer = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      // The storage fills up once the service is asked.
      if (String(init.body).includes("zd_sponsorUserOperation")) world.storageFull = true;
      return answer(url, init);
    });
    await expect(execute()).rejects.toMatchObject({ code: "request_failed" });
    world.storageFull = false;
    await expect(execute()).rejects.toMatchObject({ code: "request_failed" });
    const [conflicted, fresh] = world.sponsored.map(nonceKeyOf);
    expect(fresh).not.toBe(conflicted);
  });

  it("keeps the nonce key of an operation above the gas ceiling", async () => {
    world.approval = { callGasLimit: "0x927c0" };
    for (let run = 0; run < 2; run += 1) {
      await expect(execute()).rejects.toMatchObject({ code: "out_of_policy" });
    }
    const [first, second] = world.sponsored.map(nonceKeyOf);
    expect(second).toBe(first);
    expect(world.sent).toEqual([]);
  });

  it("sends a call the service refuses for gas to the Review once, keeping the grant", async () => {
    storeSessionGrant(GRANT);
    world.refusal = { code: -32000, message: "session_gas_limit_exceeded" };
    await expect(execute()).rejects.toBeInstanceOf(OutsideSessionError);
    expect(world.sponsored).toHaveLength(1);
    const kept = readSessionGrant({
      appId: "app_test",
      account: ACCOUNT,
      chainId: 20994,
      pubkey: PUBKEY,
      now: NOW,
    });
    expect(kept?.permission_id).toBe(GRANT.permission_id);
    expect(world.sent).toEqual([]);
    // The next call is tried with the session key again, on the nonce key the refusal freed.
    world.refusal = null;
    await executeUnanswered();
    const [refused, next] = world.sponsored.map(nonceKeyOf);
    expect(next).toBe(refused);
    expect(world.sent).toHaveLength(1);
  });

  it.each([
    [-32500, "AA23 reverted"],
    [-32507, "AA24 signature error"],
    [-32508, "AA31 paymaster deposit too low"],
  ])("takes the bundler's %i for a rejection and frees the nonce", async (code, message) => {
    world.rejection = { code, message };
    for (let run = 0; run < 2; run += 1) {
      await expect(execute()).rejects.toMatchObject({ code: "request_failed" });
    }
    expect(world.receiptsAsked).toBe(0);
    const [first, second] = world.sponsored;
    expect(second?.nonce).toBe(first?.nonce);
  });

  it.each([
    [-32602, "Already known"],
    [-32603, "internal error"],
    [-32005, "rate limit exceeded"],
    [-32000, "already known"],
  ])("lets the receipt decide after the bundler's %i %s", async (code, message) => {
    world.rejection = { code, message };
    expect(await executeUnanswered()).toMatchObject({
      code: "request_failed",
      message: expect.stringMatching(/^User operation 0x[0-9a-f]{64} was sent/),
    });
    expect(world.sent).toHaveLength(1);
  });

  it.each([
    ["grant_ended", false],
    ["grant_absent", false],
    ["revision_invalid", false],
    ["session_keys_disabled", true],
    ["session_spend_cap_exceeded", true],
  ])("after the refusal %s, keeps the Session grant: %s", async (refusal, kept) => {
    storeSessionGrant(GRANT);
    world.refusal = { code: -32000, message: refusal };
    await expect(execute()).rejects.toMatchObject({ name: "FluentAuthError" });
    const grant = readSessionGrant({
      appId: "app_test",
      account: ACCOUNT,
      chainId: 20994,
      pubkey: PUBKEY,
      now: NOW,
    });
    expect(grant !== null).toBe(kept);
    expect(world.sent).toEqual([]);
  });

  it.each([
    ["another code", { code: -32603 }],
    ["a rule's reason", { code: -32000, data: { code: "app_limit" } }],
    ["data that names no reason", { code: -32000, data: { code: 7 } }],
  ])("acts on no reason that comes with %s", async (_name, rest) => {
    storeSessionGrant(GRANT);
    for (const message of [
      "call gas estimate unavailable",
      "session_nonce_conflict",
      "grant_ended",
    ]) {
      world.refusal = { message, ...rest };
      await expect(execute()).rejects.toMatchObject({ code: "request_failed" });
    }
    // Neither asked again, nor moved to another nonce key, nor was the grant dropped.
    expect(world.sponsored).toHaveLength(3);
    expect(new Set(world.sponsored.map(nonceKeyOf)).size).toBe(1);
    expect([...stored.keys()].some((name) => name.startsWith("fluent:session-grant:"))).toBe(true);
  });
});

describe("executeSessionCalls waiting for inclusion", () => {
  it("resolves from the EntryPoint's event on the chain, asking the bundler for no receipt", async () => {
    world.included = "succeeded";
    const result = await execute();
    expect(result).toMatchObject({
      hash: TRANSACTION_HASH,
      hashes: [TRANSACTION_HASH],
      receipt: { transactionHash: TRANSACTION_HASH, blockHash: BLOCK_HASH, status: "success" },
      userOpHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      atomic: true,
      sponsored: true,
      paymaster: PAYMASTER,
    });
    expect(world.logsAsked).toBeGreaterThan(0);
    expect(world.receiptsAsked).toBe(0);
  });

  it("resolves with what the bundler's receipt gives when the chain's logs fail", async () => {
    world.included = "succeeded";
    const fromChain = await execute();
    // The same operation again, with no record of the first.
    stored.clear();
    world.logsFail = true;
    const fromBundler = await execute();
    expect(world.receiptsAsked).toBeGreaterThan(0);
    expect(fromBundler).toEqual(fromChain);
  });

  it("resolves when the bundler shows the receipt after 120 seconds but inside the operation's window", async () => {
    world.logsFail = true;
    const run = execute().catch((error: unknown) => error);
    await vi.waitFor(() => expect(world.receiptsAsked).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(125_000);
    world.included = "succeeded";
    expect(await throughDelays(run)).toMatchObject({ hash: TRANSACTION_HASH });
  });

  it("names the operation when neither the chain nor the bundler shows it in time", async () => {
    world.logsFail = true;
    expect(await executeUnanswered()).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      message: expect.stringMatching(
        /^User operation 0x[0-9a-f]{64} was sent, and whether the chain included it is not known\.$/,
      ),
    });
    expect(world.receiptsAsked).toBeGreaterThan(0);
  });
});

describe("executeSessionCalls reading the account", () => {
  it("asks for the code, the permission, the nonce and the gas price together", async () => {
    world.included = "succeeded";
    const together = new Set(["eth_getCode", "permissionConfig", "getNonce", "eth_gasPrice"]);
    const arrived = new Set<string>();
    let release = () => {};
    const allArrived = new Promise<void>((done) => {
      release = done;
    });
    const answer = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const read = readOf(init);
      if (together.has(read)) {
        arrived.add(read);
        if (arrived.size === together.size) release();
        // Each answer waits until all four were asked.
        await allArrived;
      }
      return answer(url, init);
    });
    await expect(execute()).resolves.toMatchObject({ hash: TRANSACTION_HASH });
    expect(nonceModeOf(world.sent[0])).toBe("0x00");
  });

  it("reads the account only once the last operation sent has its receipt", async () => {
    // A first operation is sent and not yet included: its record holds it.
    const first = execute().catch((error: unknown) => error);
    await vi.waitFor(() => expect(world.logsAsked).toBeGreaterThan(0));
    const order: string[] = [];
    let release = () => {};
    const receipt = new Promise<void>((done) => {
      release = done;
    });
    const answer = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const read = readOf(init);
      order.push(read);
      if (read === "eth_getUserOperationReceipt") await receipt;
      return answer(url, init);
    });
    world.included = "succeeded";
    const second = execute();
    await vi.waitFor(() => expect(order).toContain("eth_getUserOperationReceipt"));
    await vi.advanceTimersByTimeAsync(50);
    for (const read of ["eth_getCode", "permissionConfig", "getNonce"]) {
      expect(order).not.toContain(read);
    }
    release();
    await expect(throughDelays(second)).resolves.toMatchObject({ hash: TRANSACTION_HASH });
    for (const read of ["eth_getCode", "permissionConfig", "getNonce"]) {
      expect(order.indexOf(read)).toBeGreaterThan(order.indexOf("eth_getUserOperationReceipt"));
    }
    await throughDelays(first);
  });

  it("keeps the record a later operation wrote when an earlier one failed to read the gas price", async () => {
    // Web Locks as browsers grant them: one holder per name, in request order.
    const tails = new Map<string, Promise<unknown>>();
    let holders = 0;
    vi.stubGlobal("navigator", {
      locks: {
        request: (name: string, work: () => Promise<unknown>) => {
          const turn = (tails.get(name) ?? Promise.resolve()).then(() => {
            holders += 1;
            return work();
          });
          tails.set(
            name,
            turn.catch(() => {}),
          );
          return turn;
        },
      },
    });
    const recordName = `fluent:session-operation:v1:${GRANT.app_id}:${ACCOUNT.toLowerCase()}:${chain.id}`;
    const sentHash = () =>
      (JSON.parse(stored.get(recordName) ?? "{}") as { sent?: { hash: string } }).sent?.hash;
    // A first operation is sent and not yet included: its record holds it.
    const first = execute().catch((error: unknown) => error);
    await vi.waitFor(() => expect(world.logsAsked).toBeGreaterThan(0));
    const firstHash = sentHash();
    expect(firstHash).toBeDefined();
    // The chain used its nonce, so the next operation's hash differs.
    world.sequence = 1n;
    let releaseReceipt = () => {};
    const heldReceipt = new Promise<void>((done) => {
      releaseReceipt = done;
    });
    let receipts = 0;
    let gasPrices = 0;
    const answer = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const read = readOf(init);
      if (read === "eth_getUserOperationReceipt") {
        receipts += 1;
        // The second operation's wait for the first one's receipt is held.
        if (receipts === 1) await heldReceipt;
        world.included = "succeeded";
        const response = answer(url, init);
        world.included = "no";
        return response;
      }
      if (read === "eth_gasPrice") {
        gasPrices += 1;
        if (gasPrices === 1) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: (JSON.parse(String(init.body)) as { id: number }).id,
              error: { code: -32000, message: "gas price unavailable" },
            }),
          );
        }
      }
      return answer(url, init);
    });
    const second = execute().catch((error: unknown) => error);
    await vi.waitFor(() => expect(receipts).toBe(1));
    const third = execute().catch((error: unknown) => error);
    // A lock the second operation gave up early lets the third one in, and it goes on to record
    // its submission while the second one's settlement is still pending.
    for (let step = 0; step < 40 && holders < 3; step += 1) {
      await vi.advanceTimersByTimeAsync(50);
    }
    if (holders === 3) await vi.waitFor(() => expect(world.sent).toHaveLength(2));
    releaseReceipt();
    expect(await throughDelays(second)).toMatchObject({ code: "request_failed" });
    await vi.waitFor(() => expect(world.sent).toHaveLength(2));
    // Whatever the first operation's settlement wrote, the third one's submission is recorded.
    const thirdHash = sentHash();
    expect(thirdHash).toBeDefined();
    expect(thirdHash).not.toBe(firstHash);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentHash()).toBe(thirdHash);
    // Neither operation is included: they end once their inclusion windows pass.
    world.silent = true;
    await vi.advanceTimersByTimeAsync(151_000);
    await Promise.all([first, third]);
  });

  it("enables the permission on an account the grant deploys", async () => {
    world.deployed = false;
    world.included = "succeeded";
    const factory = "0xd703aaE79538628d27099B8c4f621bE4CCd142d5";
    const grant = { ...GRANT, init_code: concat([factory, "0xc5265d5d"]) };
    await execute(async () => ({ ...(await held()), grant }));
    const [sent] = world.sent;
    expect(nonceModeOf(sent)).toBe("0x01");
    expect(sent?.factory?.toLowerCase()).toBe(factory.toLowerCase());
    expect(sent?.factoryData).toBe("0xc5265d5d");
    // An undeployed account's call is the bundler's estimate, stated.
    expect(world.sponsored[0]?.callGasLimit).toBe(GAS.callGasLimit);
  });

  it("enables the permission on a deployed account that does not hold it", async () => {
    world.installed = false;
    world.included = "succeeded";
    await execute();
    const [sent] = world.sent;
    expect(nonceModeOf(sent)).toBe("0x01");
    expect(sent?.factory ?? null).toBeNull();
    expect(world.sponsored[0]).not.toHaveProperty("callGasLimit");
  });

  it("rejects when a deployed account's permission cannot be read", async () => {
    world.installed = "unreadable";
    await expect(execute()).rejects.toMatchObject({ code: "request_failed" });
    expect(world.sponsored).toEqual([]);
    expect(world.sent).toEqual([]);
  });
});

describe("executeSessionCalls asking a slow estimate again", () => {
  it("resolves on the third Sponsorship request after two busy answers", async () => {
    world.busy = 2;
    world.included = "succeeded";
    await expect(throughDelays(execute())).resolves.toMatchObject({ hash: TRANSACTION_HASH });
    expect(world.sponsored).toHaveLength(3);
    expect(new Set(world.sponsored.map(nonceKeyOf)).size).toBe(1);
  });

  it("waits 500 ms between two Sponsorship requests", async () => {
    world.busy = 1;
    world.included = "succeeded";
    const askedAt: number[] = [];
    const answer = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (readOf(init) === "zd_sponsorUserOperation") askedAt.push(Date.now());
      return answer(url, init);
    });
    await throughDelays(execute());
    const [first = 0, second = 0] = askedAt;
    expect(askedAt).toHaveLength(2);
    expect(second - first).toBeGreaterThanOrEqual(500);
    expect(second - first).toBeLessThan(600);
  });

  it.each([
    [
      "three busy answers",
      () => {
        world.busy = 3;
      },
      503,
      -32603,
    ],
    [
      "an estimate that stays unavailable",
      () => {
        world.refusal = { code: -32000, message: "call gas estimate unavailable" };
      },
      200,
      -32000,
    ],
  ])(
    "after %s, rejects as a slow network and frees the nonce key",
    async (_name, slow, status, rpcCode) => {
      slow();
      const error = await throughDelays(execute()).catch((thrown: unknown) => thrown);
      expect(error).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
        message: SLOW,
        cause: { status, rpcCode },
      });
      expect(world.sponsored).toHaveLength(3);
      expect(world.sent).toEqual([]);
      world.busy = 0;
      world.refusal = null;
      world.included = "succeeded";
      await execute();
      expect(nonceKeyOf(world.sponsored[3])).toBe(nonceKeyOf(world.sponsored[0]));
    },
  );

  it("stops asking again once the session ends", async () => {
    world.busy = 3;
    const current = async () => {
      if (world.sponsored.length > 0) {
        throw new FluentAuthError("consent_required", "The session ended.");
      }
      return held();
    };
    await expect(throughDelays(execute(current))).rejects.toMatchObject({
      code: "consent_required",
    });
    expect(world.sponsored).toHaveLength(1);
  });
});
