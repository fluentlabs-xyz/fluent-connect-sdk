/**
 * What an operation of the App account leaves for the next one: the record of a submission nobody
 * answered, and the Session grant a refused Sponsorship request ends.
 *
 * Fakes, offline:
 * - `fetch`: the chain's JSON-RPC, the ZeroDev bundler as `viem@2.52.0` asks it, and
 *   `POST /paymaster/{app_id}` of fluent-connect-service at `9467e6d2`;
 * - `localStorage` and Web Locks, which Node lacks;
 * - the clock and the timers, so that an inclusion window passes at once.
 */
import {
  type Chain,
  encodeAbiParameters,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  type Hex,
  hexToBigInt,
  numberToHex,
  parseAbi,
  slice,
  zeroAddress,
} from "viem";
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
const REVERT_REASON = "0x08c379a0 at https://key:secret@bundler.test";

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
  storageFull: boolean;
  estimates: Operation[];
  sponsored: Operation[];
  sent: Operation[];
  receiptsAsked: number;
  /** Whether the chain included the submission, where its calls reverted. */
  reverted: boolean;
};
let stored: Map<string, string>;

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
  switch (method) {
    case "eth_getCode":
      return answer("0x60");
    case "eth_gasPrice":
      return answer("0x3b9aca00");
    case "eth_call": {
      const { to, data } = params[0] as { to: string; data: Hex };
      if (to.toLowerCase() === ACCOUNT.toLowerCase()) {
        return answer(
          encodeFunctionResult({
            abi: accountAbi,
            result: { permissionFlag: "0x0002", signer: WEBAUTHN_SIGNER, policyData: [] },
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
      return answer(
        world.reverted
          ? {
              userOpHash: params[0],
              success: false,
              reason: REVERT_REASON,
              nonce: "0x0",
              actualGasCost: "0x1",
              actualGasUsed: "0x1",
              logs: [],
              receipt: { transactionHash: TRANSACTION_HASH, status: "0x1", logs: [] },
            }
          : null,
      );
    case "zd_sponsorUserOperation": {
      world.sponsored.push((params[0] as { userOp: Operation }).userOp);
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
  const run = execute().catch((error: unknown) => error);
  const asked = world.receiptsAsked;
  await vi.waitFor(() => expect(world.receiptsAsked).toBeGreaterThan(asked));
  await vi.advanceTimersByTimeAsync(151_000);
  return run;
}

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
    storageFull: false,
    estimates: [],
    sponsored: [],
    sent: [],
    receiptsAsked: 0,
    reverted: false,
  };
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
    world.reverted = true;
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
