/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost:5173/" }
 *
 * Execution with a Session grant under the opt-in (`sessionKeys: true`), from the App's
 * `createBatchOp().execute()` to the requests that leave the browser: what is estimated, what the
 * App's Sponsorship is asked for, what the session key signs and what the bundler receives. The
 * whole repository runs for real, the installed `@zerodev/sdk` 5.5.10, `@zerodev/permissions` 5.6.3
 * and `viem` 2.52.0 included.
 *
 * Fakes, and nothing else:
 * - `fetch`: the widget chain's JSON-RPC and the ZeroDev bundler as `viem` 2.52.0 `http()` calls
 *   them, where a receipt, and the EntryPoint's `UserOperationEvent` on the chain, exist only after
 *   a submission; fluent-connect-service at `9467e6d2`
 *   (`docs/session-sponsorship.md`): the App metadata, the login code, the Session grant record
 *   and `POST /paymaster/{app_id}`;
 * - the clock, and the timers too while `throughRetries` runs an operation, so that no case waits
 *   for the delay between two attempts of `viem` or of the SDK;
 * - the browser storage and locks jsdom lacks: IndexedDB in memory, which keeps a `CryptoKey` as
 *   it is, and Web Locks, one holder per name in request order;
 * - WebCrypto is Node's own, its `sign` wrapped to count session signatures;
 * - `window.open`: the wallet's consent and Review windows, with the version-1 messages they post;
 * - the `wallet` prop: an External wallet the App connects itself, whose client records what it is
 *   asked to sign or send and answers nothing;
 * - `@privy-io/react-auth` 2.25.0 and `@reown/appkit/react` 1.8.20 (`test/fakes/fluentId.ts`),
 *   Privy wrapped to record that it was called;
 * - the table of trusted modules, injected through the third parameter of the real
 *   `isSessionGrantReadyForChain`. Its code hashes and commits are made up, so the table the SDK
 *   ships, which one case reads as it is, does not trust them.
 *
 * Everything here is an offline fixture. The grant is the service's compiler vector, whose session
 * key is the P-256 generator point (private key 1); no result is a chain receipt or says anything
 * about deployed modules.
 */
import { webcrypto } from "node:crypto";

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import {
  concat,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  type Hex,
  hexToBigInt,
  hexToBytes,
  numberToHex,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  size,
  slice,
  zeroAddress,
} from "viem";
import { getUserOperationHash } from "viem/account-abstraction";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluentWidgetConfig } from "../core/config";
import { SESSION_CONSENT_TIMEOUT_MS } from "../core/sessionConsentWindow";
import type { FluentExternalWalletState } from "../core/types";
import { appCredentialsStorageKey } from "../core/sessionCredentials";
import { storeSessionGrant } from "../core/sessionGrant";
import { sessionGrantStorageKey } from "../core/sessionGrantCleanup";
import { buildSessionPermission, type SessionGrant } from "../core/sessionGrantPolicy";
import { sessionKeySlot } from "../core/sessionKeyStore";
import { FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS, prepareWalletLogin } from "../core/sessionLogin";
import { SESSION_POLICY_RETRY_DELAY_MS } from "./hooks/useSessionKeyAuth";

vi.setConfig({ testTimeout: 30_000 });

const privyCalls = vi.hoisted(() => [] as string[]);
/** The trust table the widget compares with; `null` leaves the one the SDK ships. */
const trust = vi.hoisted(() => ({
  table: null as import("../core/sessionGrantManifest").TrustedModules | null,
}));

vi.mock("@privy-io/react-auth", async () => {
  const fake = (await import("../../test/fakes/fluentId")).privyModule();
  return Object.fromEntries(
    Object.entries(fake).map(([name, value]) => [
      name,
      typeof value === "function"
        ? (...args: unknown[]) => {
            privyCalls.push(name);
            return (value as (...inner: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  );
});
vi.mock("@reown/appkit/react", async () =>
  (await import("../../test/fakes/fluentId")).reownAppKitModule(),
);
vi.mock("../core/sessionGrantManifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/sessionGrantManifest")>();
  const ready: typeof actual.isSessionGrantReadyForChain = (grant, metadata) =>
    trust.table === null
      ? actual.isSessionGrantReadyForChain(grant, metadata)
      : actual.isSessionGrantReadyForChain(grant, metadata, trust.table);
  return { ...actual, isSessionGrantReadyForChain: ready };
});

type FluentWidgetRenderContext = import("./FluentWidget").FluentWidgetRenderContext;
type ExecuteOptions = Parameters<
  ReturnType<FluentWidgetRenderContext["widget"]["createBatchOp"]>["execute"]
>[0];

// --- The canonical grant and the App metadata it repeats -----------------------------------------

const CHAIN_ID = 20994;
const APP_ID = "app_8908941315934a06b738c6804ce26132";
const OTHER_APP_ID = "app_00000000000000000000000000000000";
const ORIGIN = "http://localhost:5173";
const WALLET_ORIGIN = "https://wallet.example";
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const OTHER_ACCOUNT = "0x2222222222222222222222222222222222222222";
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const KERNEL_FACTORY = "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9";
const ENTRY_POINT = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const WEBAUTHN_SIGNER = "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3";
const PERMISSION_ID = "0xd41134e3";
const X = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const Y = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const PUBKEY = `0x04${X.slice(2)}${Y.slice(2)}` as const;
const VALID_AFTER = 1_800_000_000;
const VALID_UNTIL = 1_800_003_600;
const NOW_MS = (VALID_AFTER + 100) * 1000;
/** The order of the P-256 group: a signature's `s` is low when it is at most half of it. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const TRANSACTION_HASH = `0x${"cc".repeat(32)}` as const;
const BLOCK_HASH = `0x${"dd".repeat(32)}` as const;
const ENABLE_SIGNATURE = `0x${"ab".repeat(65)}` as const;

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
  ],
  native_value_cap: { per_call: "0", per_period: "0" },
  token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
  period: "utc_day",
  paymaster: PAYMASTER,
};

/** The factory call of an account with no code yet; what it encodes is the wallet's business. */
const FACTORY_DATA = encodeFunctionData({
  abi: parseAbi(["function createAccount(bytes data, bytes32 salt) returns (address)"]),
  args: [`0x${"5a".repeat(200)}`, `0x${"00".repeat(32)}`],
});

function grantOf(initCode: Hex = "0x"): SessionGrant {
  return {
    app_id: APP_ID,
    app_origin: ORIGIN,
    chain_id: CHAIN_ID,
    account: ACCOUNT,
    session_pubkey: { x: X, y: Y },
    revision: 1,
    policy: {
      ...POLICY,
      permission_flag: "0x0002",
      valid_after: VALID_AFTER,
      valid_until: VALID_UNTIL,
    },
    permission_id: PERMISSION_ID,
    enable_signature: ENABLE_SIGNATURE,
    init_code: initCode,
    action: { address: zeroAddress, selector: "0xe9ae5c53" },
    validity: { valid_after: VALID_AFTER, valid_until: VALID_UNTIL },
  } as SessionGrant;
}

const MODULES = Object.entries({
  root_validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
  call_policy: "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
  paymaster: PAYMASTER,
  gas_policy: "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
  entry_point: ENTRY_POINT,
  webauthn_signer: WEBAUTHN_SIGNER,
  kernel_implementation: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
  timestamp_policy: "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
  kernel_factory: KERNEL_FACTORY,
}).map(([role, address], index) => ({
  role,
  address,
  code_hash: `0x${`f${index + 1}`.repeat(32)}`,
  source_repo: "https://example.invalid/fictional-modules",
  source_commit: `${index + 1}e`.repeat(20),
}));

const metadataOf = () => ({
  app_id: APP_ID,
  name: "Demo App",
  logo_url: null,
  origins: [ORIGIN],
  session_keys: true,
  chain_id: CHAIN_ID,
  policy_revision: {
    ...structuredClone(POLICY),
    status: "active",
    revision: 1,
    max_grant_lifetime_seconds: 86_400,
  },
  module_manifest: {
    chain_id: CHAIN_ID,
    kernel_version: "0.3.3",
    entry_point_version: "0.7",
    modules: structuredClone(MODULES),
  },
});

/** The fixture's own made-up provenance as a trust table, with one role changed when asked. */
const fictionalTrust = (change: { role?: string; code_hash?: string } = {}) => ({
  [CHAIN_ID]: Object.fromEntries(
    MODULES.map(({ role, address, code_hash, source_commit }) => [
      role,
      {
        address,
        code_hash: role === change.role ? (change.code_hash ?? code_hash) : code_hash,
        source_commit,
      },
    ]),
  ),
});

// --- The calls an App makes ----------------------------------------------------------------------

const transfer = (to: Hex, amount: bigint) =>
  ({
    to: BLEND,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }),
  }) as const;
const TRANSFER = transfer(ACCOUNT, 0n);
const DEPOSIT = {
  to: ST_BLEND,
  data: encodeFunctionData({
    abi: parseAbi(["function deposit(uint256 assets, address receiver) returns (uint256)"]),
    args: [0n, ACCOUNT],
  }),
} as const;
type Call = { to: Hex; data: Hex; value?: bigint };

// --- The world outside the browser ---------------------------------------------------------------

/** A user operation as it travels in JSON-RPC, EntryPoint 0.7's unpacked form. */
type WireOperation = Record<string, Hex | undefined> & {
  sender: Hex;
  nonce: Hex;
  callData: Hex;
  signature: Hex;
};
type Endpoint = "chain" | "bundler" | "sponsorship" | "service";
type Sent = {
  endpoint: Endpoint;
  method: string;
  path: string;
  authorization: string | null;
  params: unknown[];
  id: unknown;
};
/** An answer of `POST /paymaster/{app_id}`: an HTTP status and its body, or a network failure. */
type SponsorAnswer = { status?: number; headers?: HeadersInit; body: unknown } | "no_response";

/** What the bundler estimates; distinct from every value the service answers by itself. */
const ESTIMATE = { callGasLimit: 91_000n, verificationGasLimit: 143_000n };
/** The gas the service decides alone (`docs/session-sponsorship.md`). */
const SERVICE_GAS = {
  preVerificationGas: 77_000n,
  paymasterVerificationGasLimit: 60_000n,
  paymasterPostOpGasLimit: 0n,
};
const PAYMASTER_DATA = `0x01${"00".repeat(12)}${"7b".repeat(65)}` as const;

type World = {
  deployed: boolean;
  /** Whether the account has the grant's permission installed. */
  installed: boolean;
  /** The next EntryPoint sequence of each 24-byte nonce key. */
  sequences: Map<string, bigint>;
  metadata: ReturnType<typeof metadataOf>;
  /** What `GET /me/grant` answers; `null` for no grant at the service. */
  recoverable: SessionGrant | null;
  /** One answer per sponsorship request; past its end the service approves. */
  sponsorship: Array<SponsorAnswer | ((op: WireOperation) => SponsorAnswer)>;
  /** One answer per submission; past its end the bundler accepts. */
  submissions: Array<"accept" | "reject" | "lost">;
  /** Whether an included operation reverts on the chain. */
  reverts: boolean;
  /** What `POST /auth/refresh` answers. */
  renewal: { status: number; body: unknown };
  /** A chain or bundler request that fails: without an answer, or with a JSON-RPC error. */
  outage: (request: Sent) => "no_response" | { code: number; message: string } | null;
  /** While set, no receipt and no `UserOperationEvent` is answered until it resolves. */
  inclusion: Promise<void> | null;
  requests: Sent[];
  /** Operations the bundler took, by hash, whether or not its answer arrived. */
  accepted: Map<Hex, WireOperation>;
  included: Set<Hex>;
  /** The order of what matters between operations. */
  order: string[];
  /** Runs as a request arrives, before it is answered. */
  onRequest: (request: Sent) => void;
};
let world: World;
/** Answers the receipts a case holds; a case that fails before its own call leaves it to the end. */
let releaseInclusion: () => void;
let sessionSignatures: number;
let highS: boolean;
let keys: Map<string, unknown>;
let context: FluentWidgetRenderContext | null;

const json = (status: number, body: unknown, headers?: HeadersInit) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const result = (id: unknown, value: unknown) => json(200, { jsonrpc: "2.0", id, result: value });
const failure = (id: unknown, error: unknown) => json(200, { jsonrpc: "2.0", id, error });

const big = (value: Hex | undefined) => (value === undefined ? undefined : hexToBigInt(value));

function hashOf(op: WireOperation): Hex {
  return getUserOperationHash({
    chainId: CHAIN_ID,
    entryPointAddress: ENTRY_POINT,
    entryPointVersion: "0.7",
    userOperation: {
      sender: op.sender,
      nonce: hexToBigInt(op.nonce),
      factory: op.factory,
      factoryData: op.factoryData,
      callData: op.callData,
      callGasLimit: big(op.callGasLimit) ?? 0n,
      verificationGasLimit: big(op.verificationGasLimit) ?? 0n,
      preVerificationGas: big(op.preVerificationGas) ?? 0n,
      maxFeePerGas: big(op.maxFeePerGas) ?? 0n,
      maxPriorityFeePerGas: big(op.maxPriorityFeePerGas) ?? 0n,
      paymaster: op.paymaster,
      paymasterData: op.paymasterData,
      paymasterVerificationGasLimit: big(op.paymasterVerificationGasLimit),
      paymasterPostOpGasLimit: big(op.paymasterPostOpGasLimit),
      signature: op.signature,
    },
  });
}

const fullNonce = (op: WireOperation) => numberToHex(hexToBigInt(op.nonce), { size: 32 });
/** Kernel's 24-byte nonce key: mode, type, 20-byte id and the 2-byte key of its own. */
const nonceKey = (op: WireOperation) => slice(fullNonce(op), 0, 24);
const isEnable = (op: WireOperation) => slice(fullNonce(op), 0, 1) === "0x01";

const accountAbi = parseAbi([
  "struct PermissionConfig { bytes2 permissionFlag; address signer; bytes22[] policyData; }",
  "function permissionConfig(bytes4 pId) view returns (PermissionConfig)",
]);
const entryPointAbi = parseAbi([
  "function getNonce(address sender, uint192 key) view returns (uint256)",
]);

function chainCall({ to, data = "0x" }: { to?: string; data?: Hex }): Hex {
  if (to?.toLowerCase() === ENTRY_POINT.toLowerCase()) {
    const { args } = decodeFunctionData({ abi: entryPointAbi, data });
    const key = numberToHex(args[1], { size: 24 });
    const nonce = concat([key, numberToHex(world.sequences.get(key) ?? 0n, { size: 8 })]);
    return nonce;
  }
  if (to?.toLowerCase() === ACCOUNT.toLowerCase() && !world.deployed) return "0x";
  if (data.startsWith("0x") && to?.toLowerCase() === ACCOUNT.toLowerCase()) {
    try {
      decodeFunctionData({ abi: accountAbi, data });
      return encodeFunctionResult({
        abi: accountAbi,
        result: {
          permissionFlag: world.installed ? "0x0002" : "0x0000",
          signer: world.installed ? WEBAUTHN_SIGNER : zeroAddress,
          policyData: [],
        },
      });
    } catch {
      // Another read of the account; none of them is what these cases are about.
    }
  }
  return encodeAbiParameters([{ type: "uint256" }], [0n]);
}

async function answerChain(id: unknown, method: string, params: unknown[]): Promise<Response> {
  if (method === "eth_chainId") return result(id, numberToHex(CHAIN_ID));
  if (method === "eth_gasPrice") return result(id, numberToHex(1_000_000_000n));
  if (method === "eth_blockNumber") return result(id, numberToHex(502n));
  if (method === "eth_getLogs") {
    const [, hash] = (params[0] as { topics?: Hex[] }).topics ?? [];
    const op = hash && world.accepted.get(hash);
    if (!hash || !op) return result(id, []);
    if (world.inclusion) await world.inclusion;
    include(hash);
    return result(id, operationReceipt(hash, op).logs);
  }
  if (method === "eth_getTransactionReceipt") {
    const hash = [...world.included].at(-1);
    const op = hash && world.accepted.get(hash);
    return result(id, hash && op ? operationReceipt(hash, op).receipt : null);
  }
  if (method === "eth_getCode") {
    const [address] = params as [string];
    const code = address.toLowerCase() !== ACCOUNT.toLowerCase() || world.deployed ? "0x60" : "0x";
    return result(id, code);
  }
  if (method === "eth_call") return result(id, chainCall(params[0] as { to?: string; data?: Hex }));
  if (method === "eth_getBlockByNumber") {
    return result(id, {
      number: numberToHex(502n),
      timestamp: numberToHex(BigInt(VALID_AFTER + 100)),
      baseFeePerGas: numberToHex(1_000_000_000n),
    });
  }
  return result(id, "0x0");
}

function include(hash: Hex): void {
  const op = world.accepted.get(hash);
  if (!op || world.included.has(hash)) return;
  world.included.add(hash);
  world.deployed = true;
  if (isEnable(op)) world.installed = true;
  world.sequences.set(nonceKey(op), (world.sequences.get(nonceKey(op)) ?? 0n) + 1n);
  world.order.push(`included ${hash}`);
}

function operationReceipt(hash: Hex, op: WireOperation) {
  const event = parseAbiItem(
    "event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)",
  );
  const logs = [
    {
      address: ENTRY_POINT,
      topics: encodeEventTopics({
        abi: [event],
        args: { userOpHash: hash, sender: ACCOUNT, paymaster: PAYMASTER },
      }),
      data: encodeAbiParameters(parseAbiParameters("uint256, bool, uint256, uint256"), [
        hexToBigInt(op.nonce),
        !world.reverts,
        5_000_000_000_000n,
        120_000n,
      ]),
      blockNumber: numberToHex(502n),
      blockHash: BLOCK_HASH,
      transactionHash: TRANSACTION_HASH,
      transactionIndex: "0x0",
      logIndex: "0x0",
      removed: false,
    },
  ];
  return {
    userOpHash: hash,
    entryPoint: ENTRY_POINT,
    sender: ACCOUNT,
    nonce: op.nonce,
    success: !world.reverts,
    paymaster: PAYMASTER,
    actualGasCost: numberToHex(5_000_000_000_000n),
    actualGasUsed: numberToHex(120_000n),
    logs,
    receipt: {
      transactionHash: TRANSACTION_HASH,
      transactionIndex: "0x0",
      blockHash: BLOCK_HASH,
      blockNumber: numberToHex(502n),
      from: PAYMASTER,
      to: ENTRY_POINT,
      status: "0x1",
      type: "0x2",
      contractAddress: null,
      cumulativeGasUsed: numberToHex(120_000n),
      gasUsed: numberToHex(120_000n),
      effectiveGasPrice: numberToHex(1_000_000_000n),
      logs,
      logsBloom: `0x${"00".repeat(256)}`,
    },
  };
}

async function answerBundler(id: unknown, method: string, params: unknown[]): Promise<Response> {
  if (method === "eth_chainId") return result(id, numberToHex(CHAIN_ID));
  if (method === "eth_supportedEntryPoints") return result(id, [ENTRY_POINT]);
  if (method === "eth_estimateUserOperationGas") {
    return result(id, {
      callGasLimit: numberToHex(ESTIMATE.callGasLimit),
      verificationGasLimit: numberToHex(ESTIMATE.verificationGasLimit),
      preVerificationGas: numberToHex(52_000n),
      paymasterVerificationGasLimit: numberToHex(34_000n),
      paymasterPostOpGasLimit: "0x1",
    });
  }
  if (method === "eth_sendUserOperation") {
    const op = params[0] as WireOperation;
    const hash = hashOf(op);
    if (world.accepted.has(hash)) return result(id, hash);
    const next = world.submissions.shift() ?? "accept";
    if (next === "reject") return failure(id, { code: -32507, message: "AA24 signature error" });
    world.accepted.set(hash, op);
    world.order.push(`sent ${hash}`);
    // The bundler took the operation and its answer never reached the browser.
    if (next === "lost") throw new TypeError("Failed to fetch");
    return result(id, hash);
  }
  if (method === "eth_getUserOperationReceipt" || method === "eth_getUserOperationByHash") {
    const [hash] = params as [Hex];
    const op = world.accepted.get(hash);
    if (!op) return result(id, null);
    if (world.inclusion) await world.inclusion;
    include(hash);
    if (method === "eth_getUserOperationReceipt") return result(id, operationReceipt(hash, op));
    return result(id, {
      userOperation: op,
      entryPoint: ENTRY_POINT,
      transactionHash: TRANSACTION_HASH,
      blockHash: BLOCK_HASH,
      blockNumber: numberToHex(502n),
    });
  }
  throw new Error(`the bundler has no method ${method}`);
}

/** The service's approval of `op`: its stated limits kept, the rest its own. */
function approval(op: WireOperation, change: Record<string, Hex> = {}) {
  return {
    paymaster: PAYMASTER,
    paymasterData: PAYMASTER_DATA,
    callGasLimit: op.callGasLimit ?? numberToHex(111_000n),
    verificationGasLimit: op.verificationGasLimit ?? numberToHex(500_000n),
    preVerificationGas: numberToHex(SERVICE_GAS.preVerificationGas),
    paymasterVerificationGasLimit: numberToHex(SERVICE_GAS.paymasterVerificationGasLimit),
    paymasterPostOpGasLimit: numberToHex(SERVICE_GAS.paymasterPostOpGasLimit),
    ...change,
  };
}

function answerSponsorship(id: unknown, params: unknown[]): Response {
  const op = (params[0] as { userOp: WireOperation }).userOp;
  const next = world.sponsorship.shift();
  const answer = typeof next === "function" ? next(op) : next;
  if (answer === undefined) return result(id, approval(op));
  if (answer === "no_response") throw new TypeError("Failed to fetch");
  const { status = 200, headers, body } = answer;
  const envelope =
    typeof body === "object" && body !== null && ("error" in body || "result" in body);
  return json(status, envelope ? { jsonrpc: "2.0", id, ...body } : body, headers);
}

function answerService(path: string): Response {
  if (path.endsWith(`/wallet/apps/${APP_ID}`)) return json(200, world.metadata);
  if (path.endsWith("/auth/token")) {
    return json(200, { account: ACCOUNT, token: AUTH_TOKEN, refresh: "refresh-1" });
  }
  if (path.endsWith("/auth/refresh")) return json(world.renewal.status, world.renewal.body);
  if (path.endsWith("/me/grant")) {
    if (!world.recoverable) return json(404, { code: "grant_absent", message: "none" });
    return json(200, {
      ...world.recoverable,
      grant_id: "grant-1",
      status: "live",
      end_reason: null,
      usable: true,
      unusable_reason: null,
      expires_at: VALID_UNTIL,
      remaining: null,
    });
  }
  return json(200, {});
}

function endpointOf(url: URL): Endpoint {
  if (url.hostname === "rpc.zerodev.app") return "bundler";
  if (url.pathname.includes("/paymaster/")) return "sponsorship";
  if (/\/(auth|me|wallet)\//.test(url.pathname)) return "service";
  return "chain";
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : undefined;
  const url = new URL(request ? request.url : String(input), ORIGIN);
  const text = typeof init?.body === "string" ? init.body : request ? await request.text() : "";
  const body = (text ? JSON.parse(text) : {}) as { id?: unknown; method?: string };
  const params = (body as { params?: unknown[] }).params ?? [];
  const headers = new Headers(init?.headers ?? request?.headers);
  const endpoint = endpointOf(url);
  const sent: Sent = {
    endpoint,
    method: body.method ?? init?.method ?? "GET",
    path: url.pathname,
    authorization: headers.get("authorization"),
    params,
    id: body.id,
  };
  world.requests.push(sent);
  world.onRequest(sent);
  const outage = world.outage(sent);
  if (outage === "no_response") throw new TypeError("Failed to fetch");
  if (outage) return failure(body.id, outage);
  if (endpoint === "service") return answerService(url.pathname);
  if (endpoint === "sponsorship") return answerSponsorship(body.id, params);
  if (endpoint === "bundler") return answerBundler(body.id, sent.method, params);
  return answerChain(body.id, sent.method, params);
}

const requestsAt = (endpoint: Endpoint, method?: string) =>
  world.requests.filter(
    (request) =>
      request.endpoint === endpoint && (method === undefined || request.method === method),
  );
/** The operations the App's Sponsorship was asked to pay for, in order. */
const sponsorRequests = () =>
  requestsAt("sponsorship").map((request) => {
    const params = request.params[0] as {
      chainId: unknown;
      entryPointAddress: string;
      userOp: WireOperation;
    };
    return { ...request, ...params };
  });
const estimated = () =>
  requestsAt("bundler", "eth_estimateUserOperationGas").map(
    (request) => request.params[0] as WireOperation,
  );
/** The distinct operations the bundler took, in order. */
const submitted = () => [...world.accepted.values()];

/** The item at `index`, which every case here names by position. */
function at<T>(items: readonly T[], index: number): T {
  const item = items.at(index);
  expect(item, `item ${index} of ${items.length}`).toBeDefined();
  return item as T;
}

// --- The browser jsdom does not have -------------------------------------------------------------

/** IndexedDB as `core/sessionKeyStore.ts` uses it: a result first, its transaction's end after. */
function fakeIndexedDb() {
  const inRange = (key: string, query: string | { lower: string; upper: string }) =>
    typeof query === "string" ? key === query : key >= query.lower && key <= query.upper;
  const store = (later: (value: unknown) => unknown) => ({
    get: (key: string) => later(keys.get(key)),
    put: (value: unknown, key: string) => later(void keys.set(key, value)),
    delete: (query: string | { lower: string; upper: string }) => {
      for (const key of [...keys.keys()]) if (inRange(key, query)) keys.delete(key);
      return later(undefined);
    },
  });
  const database = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      const transaction: { oncomplete?: () => void; objectStore: () => unknown } = {
        objectStore: () =>
          store((value) => {
            const request: { result: unknown; onsuccess?: () => void } = { result: value };
            queueMicrotask(() => request.onsuccess?.());
            return request;
          }),
      };
      setTimeout(() => transaction.oncomplete?.(), 0);
      return transaction;
    },
  };
  return {
    open: () => {
      const request: { result: unknown; onsuccess?: () => void } = { result: database };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };
}

/** Web Locks with exclusive holders only, granted per name in the order asked. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request: (name: string, ...rest: unknown[]) => {
      const work = rest.at(-1) as (lock: { name: string }) => unknown;
      const run = (tails.get(name) ?? Promise.resolve()).then(() => work({ name }));
      tails.set(
        name,
        run.catch(() => {}),
      );
      return run;
    },
  };
}

const base64Url = (value: Uint8Array | string) => Buffer.from(value).toString("base64url");
const tokenOf = (id: string, exp = VALID_UNTIL) =>
  `${base64Url("{}")}.${base64Url(JSON.stringify({ jti: id, exp }))}.sig`;
const AUTH_TOKEN = tokenOf("app-token");
const RENEWED_TOKEN = tokenOf("renewed-token");
const EXPIRED_TOKEN = tokenOf("expired-token", VALID_AFTER);

/** The private key 1 of the canonical grant, as the browser keeps it: not extractable. */
async function sessionKeyRecord(account?: string) {
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const point = {
    kty: "EC",
    crv: "P-256",
    x: base64Url(hexToBytes(X)),
    y: base64Url(hexToBytes(Y)),
  };
  const { subtle } = webcrypto;
  const d = base64Url(hexToBytes(numberToHex(1n, { size: 32 })));
  return {
    privateKey: await subtle.importKey("jwk", { ...point, d }, algorithm, false, ["sign"]),
    publicKey: await subtle.importKey("jwk", point, algorithm, true, ["verify"]),
    pubkey: PUBKEY,
    ...(account === undefined ? {} : { account }),
  };
}

const CREDENTIALS = appCredentialsStorageKey(APP_ID, CHAIN_ID);
const GRANT_RECORD = sessionGrantStorageKey(APP_ID, ACCOUNT, CHAIN_ID);

function writeCredentials(change: Record<string, unknown> = {}) {
  window.localStorage.setItem(
    CREDENTIALS,
    JSON.stringify({
      v: 2,
      account: ACCOUNT,
      token: AUTH_TOKEN,
      refreshToken: "refresh-1",
      refreshExpiresAt: VALID_UNTIL,
      pubkey: PUBKEY,
      ...change,
    }),
  );
}

/** The public key of the App's current session key in IndexedDB, lowercase, or `undefined`. */
const currentKeyPubkey = () =>
  (
    keys.get(sessionKeySlot(APP_ID, CHAIN_ID)) as { pubkey?: string } | undefined
  )?.pubkey?.toLowerCase();

/** The session key the stored App session names, lowercase. */
const credentialsPubkey = () =>
  (
    JSON.parse(window.localStorage.getItem(CREDENTIALS) ?? "{}") as { pubkey?: string }
  ).pubkey?.toLowerCase();

/** The kept Session grant record: the key it was granted to and the grant, or `null`. */
const keptGrantRecord = () =>
  JSON.parse(window.localStorage.getItem(GRANT_RECORD) ?? "null") as {
    pubkey: string;
    grant: SessionGrant;
  } | null;

// --- The App -------------------------------------------------------------------------------------

/** The App's config; the opt-in options are not part of the type the default widget declares. */
const configOf = (change: object = {}) =>
  ({
    appId: APP_ID,
    network: "testnet",
    reputationEnabled: false,
    disableAnalytics: true,
    sessionKeys: true,
    redirectUri: `${ORIGIN}/`,
    walletLoginUrl: `${WALLET_ORIGIN}/login`,
    ...change,
  }) as unknown as FluentWidgetConfig;

async function widgetElement(config: FluentWidgetConfig, wallet?: FluentExternalWalletState) {
  const { FluentWidget } = await import("./FluentWidget");
  return (
    <FluentWidget
      config={config}
      wallet={wallet}
      renderHome={(next) => {
        context = next;
        return null;
      }}
    />
  );
}

/** Lets every answer already on its way reach the widget. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

/** Waits until the App account is connected and the App's policy has been read. */
async function connected() {
  await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
  await waitFor(() =>
    expect(requestsAt("service").map(({ path }) => path.split("/").at(-1))).toContain(APP_ID),
  );
  await settle();
}

/**
 * Opens the App with its stored session and key, and with `grant` kept unless it is `null`.
 * `account` says what the chain holds of the App account.
 */
async function openApp(
  account: "undeployed" | "deployed" | "installed",
  grant: SessionGrant | null = grantOf(
    account === "undeployed" ? concat([KERNEL_FACTORY, FACTORY_DATA]) : "0x",
  ),
  wallet?: FluentExternalWalletState,
) {
  world.deployed = account !== "undeployed";
  world.installed = account === "installed";
  keys.set(sessionKeySlot(APP_ID, CHAIN_ID), await sessionKeyRecord(ACCOUNT));
  writeCredentials();
  if (grant) storeSessionGrant(grant);
  const view = render(await widgetElement(configOf(), wallet));
  await connected();
  return view;
}

function execute(calls: readonly Call[] = [TRANSFER], options?: ExecuteOptions) {
  expect(context).not.toBeNull();
  return (context as FluentWidgetRenderContext).widget.createBatchOp({ calls }).execute(options);
}

/** Executes and returns the result; a refusal fails the case as an assertion. */
async function executed(calls?: readonly Call[], options?: ExecuteOptions) {
  const run = execute(calls, options);
  await expect(run).resolves.toBeDefined();
  return run;
}

/** Fakes `toFake` from the present moment of the case on; a running fake takes no other list. */
function fakeClock(
  ...toFake: Array<"Date" | "setTimeout" | "clearTimeout" | "setInterval" | "clearInterval">
) {
  const now = Date.now();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake, now });
}

/**
 * Runs an operation to its end with `setTimeout` faked, and advances the clock past each delay
 * between two attempts once the answers already on their way have arrived.
 */
async function throughRetries<T>(operation: () => Promise<T>, intervals = false): Promise<T> {
  // A consent window is polled for being closed on an interval of its own.
  if (intervals) fakeClock("Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval");
  else fakeClock("Date", "setTimeout", "clearTimeout");
  let ended = false;
  const run = operation().finally(() => {
    ended = true;
  });
  try {
    while (!ended) {
      // WebCrypto answers from a thread of its own, which no fake timer waits for.
      await Promise.race([run, new Promise((done) => setImmediate(done))]);
      await vi.advanceTimersByTimeAsync(100);
    }
    return await run;
  } finally {
    fakeClock("Date");
  }
}

type Refusal = { name?: string; code?: unknown; status?: unknown; cause?: unknown };

/** What `run` rejected with; a resolved one is named so that each case fails on its assertion. */
async function refusalOf(run: Promise<unknown>): Promise<Refusal> {
  try {
    await run;
  } catch (error) {
    return error as Refusal;
  }
  return { name: "resolved" };
}

/** No root, legacy Signer, Review, consent window or paymaster but the App's own took part. */
function expectNoFallback() {
  expect(privyCalls).toEqual([]);
  expect(window.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requestsAt("bundler").map(({ method }) => method)).not.toContain(
    "zd_sponsorUserOperation",
  );
  for (const { path } of requestsAt("sponsorship")) {
    expect(path.endsWith(`/paymaster/${APP_ID}`)).toBe(true);
  }
  // An operation that pays its own gas would reach the bundler without the App's paymaster.
  const sends = requestsAt("bundler", "eth_sendUserOperation").map(
    ({ params }) => params[0] as WireOperation,
  );
  for (const op of sends) expect(op.paymaster?.toLowerCase()).toBe(PAYMASTER.toLowerCase());
  // The root and every legacy Signer validate under another nonce type than the grant's permission.
  for (const op of [...estimated(), ...sponsorRequests().map(({ userOp }) => userOp), ...sends]) {
    expect(slice(fullNonce(op), 1, 6)).toBe(`0x02${PERMISSION_ID.slice(2)}`);
  }
}

/** Nothing was signed with the session key and nothing was sent. */
function expectNothingSent() {
  expect(sessionSignatures).toBe(0);
  expect(submitted()).toEqual([]);
  expect(requestsAt("bundler", "eth_sendUserOperation")).toEqual([]);
  expectNoFallback();
}

/** Each way the context an operation started in stops being the current one. */
/** Changes of the session that a running operation finds before its next step. */
const CHANGES: Array<[string, (view: ReturnType<typeof render>) => void]> = [
  ["the App session ends", () => window.localStorage.removeItem(CREDENTIALS)],
  ["the account changes", () => writeCredentials({ account: OTHER_ACCOUNT })],
  ["the session key changes", () => writeCredentials({ pubkey: `0x04${"12".repeat(64)}` })],
  ["the grant is dropped", () => window.localStorage.removeItem(GRANT_RECORD)],
  ["the grant expires", () => void vi.setSystemTime(VALID_UNTIL * 1000)],
];

/**
 * Changes of the App's metadata, which an operation reads once: the next operation finds them,
 * and the service still checks the grant's revision on every Sponsorship request.
 */
const METADATA_CHANGES: Array<[string, () => void]> = [
  ["the App moves to another chain", () => (world.metadata.chain_id = 1)],
  ["the policy revision changes", () => (world.metadata.policy_revision.revision = 2)],
  [
    "a module address changes",
    () => (at(world.metadata.module_manifest.modules, 0).address = OTHER_ACCOUNT),
  ],
  [
    "a module code hash changes",
    () => (at(world.metadata.module_manifest.modules, 1).code_hash = `0x${"e7".repeat(32)}`),
  ],
  [
    "a module commit changes",
    () => (at(world.metadata.module_manifest.modules, 5).source_commit = "9a".repeat(20)),
  ],
];

/** A Session grant kept by this browser that ended before the present moment of every case. */
function endedGrant(): SessionGrant {
  const grant = grantOf();
  const ended = { valid_after: VALID_AFTER - 3_600, valid_until: VALID_AFTER };
  return { ...grant, policy: { ...grant.policy, ...ended }, validity: ended } as SessionGrant;
}

/** The calls an operation's `execute(mode, executionCalldata)` carries, as the chain reads them. */
function sentCalls(op: WireOperation) {
  const { args } = decodeFunctionData({
    abi: parseAbi(["function execute(bytes32 mode, bytes executionCalldata)"]),
    data: op.callData,
  });
  // A single call (0x00) is packed: its target, its value and its data.
  if (slice(args[0], 0, 1) === "0x00") {
    const [to, value, data] = [slice(args[1], 0, 20), slice(args[1], 20, 52), slice(args[1], 52)];
    return [{ to: getAddress(to), value: hexToBigInt(value), data }];
  }
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address to, uint256 value, bytes data)[]"),
    args[1],
  );
  return calls;
}
const asSent = (calls: readonly Call[]) =>
  calls.map(({ to, data, value = 0n }) => ({ to, value, data }));

/** The `consent_request` messages the wallet's consent windows received, in order. */
let consentRequests: ConsentRequestMessage[];
type ConsentRequestMessage = { type: string; session_pubkey: { x: Hex; y: Hex } };

/** The session key a consent request names, as `0x04…` in lowercase. */
const pubkeyOfRequest = ({ session_pubkey: { x, y } }: ConsentRequestMessage) =>
  `0x04${x.slice(2)}${y.slice(2)}`.toLowerCase();

/**
 * The wallet's grant of `base` to the session key `request` names, as the wallet signs one: its
 * `session_pubkey` is the requested key and its `permission_id` the one ZeroDev derives from that
 * key and the policy. For the canonical key this is the canonical grant.
 */
async function grantTo(request: ConsentRequestMessage, base: SessionGrant): Promise<SessionGrant> {
  const grant = { ...base, session_pubkey: request.session_pubkey } as SessionGrant;
  const permission = await buildSessionPermission(grant);
  if (!permission) throw new Error("the fixture's policy builds no permission");
  return { ...grant, permission_id: permission.getIdentifier() } as SessionGrant;
}

/**
 * The wallet's consent window as `window.open` returns it: it posts `ready`, and answers the
 * `consent_request` it gets with `answer`, granting `base` to the session key the request names.
 * `"hold"` answers only once `allow()` is called, `"close"` is closed by the person, and `"cut"`
 * reads closed at once, as a cut opener does.
 */
function walletWindow(
  answer: "allow" | "refuse" | "close" | "hold" | "cut" = "allow",
  base: SessionGrant = grantOf(),
) {
  let allow = () => {};
  vi.mocked(window.open).mockImplementation(() => {
    let allowed = answer === "allow";
    let granted: Promise<SessionGrant> | null = null;
    const grant = () => {
      if (allowed && granted)
        void granted.then((value) => post({ v: 1, type: "granted", grant: value }));
    };
    const popup = {
      closed: answer === "cut",
      close: () => {
        popup.closed = true;
      },
      postMessage: (message: ConsentRequestMessage) => {
        if (message.type !== "consent_request") return;
        consentRequests.push(message);
        granted = grantTo(message, base);
        grant();
        if (answer === "refuse") post({ v: 1, type: "refused", code: 4001 });
        if (answer === "close") popup.closed = true;
      },
    };
    const post = (data: object) =>
      setTimeout(() => {
        const event = new MessageEvent("message", { data, origin: WALLET_ORIGIN });
        Object.defineProperty(event, "source", { value: popup });
        window.dispatchEvent(event);
      }, 0);
    if (answer !== "cut") post({ v: 1, type: "ready" });
    allow = () => {
      allowed = true;
      grant();
    };
    return popup as unknown as Window;
  });
  return { allow: () => allow() };
}

/** The `review_request` messages the wallet's Review windows received, in order. */
let reviewRequests: Array<Record<string, unknown>>;
const REVIEW_USER_OP_HASH = `0x${"ee".repeat(32)}` as const;
/** The wallet's answer to a Review whose operation was included and whose calls succeeded. */
const REVIEWED = {
  type: "reviewed",
  user_op_hash: REVIEW_USER_OP_HASH,
  transaction_hash: TRANSACTION_HASH,
};
/** What `execute()` resolves with for the operation of `REVIEWED`. */
const REVIEWED_RESULT = {
  hash: TRANSACTION_HASH,
  hashes: [TRANSACTION_HASH],
  userOpHash: REVIEW_USER_OP_HASH,
  atomic: true,
  sponsored: true,
};

/**
 * The wallet's Review window as `window.open` returns it for `/review`: it posts `ready` and
 * answers the `review_request` it gets with `reply`, or never with `null`. The first `blocked`
 * windows, and every window of another page, are refused as a popup blocker refuses them.
 */
function reviewWindow(reply: object | null = REVIEWED, blocked = 0) {
  let blocks = blocked;
  vi.mocked(window.open).mockImplementation((url) => {
    if (String(url) !== `${WALLET_ORIGIN}/review` || blocks-- > 0) return null;
    const popup = {
      closed: false,
      close: () => {
        popup.closed = true;
      },
      postMessage: (message: Record<string, unknown>) => {
        if (message.type !== "review_request") return;
        reviewRequests.push(message);
        if (reply) post({ v: 1, ...reply });
      },
    };
    const post = (data: object) =>
      setTimeout(() => {
        const event = new MessageEvent("message", { data, origin: WALLET_ORIGIN });
        Object.defineProperty(event, "source", { value: popup });
        window.dispatchEvent(event);
      }, 0);
    post({ v: 1, type: "ready" });
    return popup as unknown as Window;
  });
}

/** The `review_request` the wallet gets for `calls` of the App account. */
const reviewRequestOf = (calls: readonly Call[]) => ({
  v: 1,
  type: "review_request",
  app_id: APP_ID,
  chain_id: CHAIN_ID,
  account: ACCOUNT,
  calls: calls.map(({ to, data, value = 0n }) => ({ to, value: numberToHex(value), data })),
});

/** The session key signed nothing, sent nothing, and nothing fell back to Privy or a dialog. */
function expectOnlyReviewed() {
  expect(sessionSignatures).toBe(0);
  expect(submitted()).toEqual([]);
  expect(requestsAt("bundler", "eth_sendUserOperation")).toEqual([]);
  expect(privyCalls).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
  for (const [url] of vi.mocked(window.open).mock.calls) {
    expect(String(url)).toBe(`${WALLET_ORIGIN}/review`);
  }
}

/** Writes the stored App session as another tab would, and tells this page as the browser does. */
function storeFromAnotherTab(write: () => void) {
  act(() => {
    write();
    window.dispatchEvent(new StorageEvent("storage", { key: CREDENTIALS }));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS });
  world = {
    deployed: true,
    installed: true,
    sequences: new Map(),
    metadata: metadataOf(),
    recoverable: null,
    sponsorship: [],
    submissions: [],
    reverts: false,
    renewal: {
      status: 200,
      body: {
        token: RENEWED_TOKEN,
        refreshToken: "refresh-2",
        refreshExpiresAt: VALID_UNTIL,
      },
    },
    outage: () => null,
    inclusion: null,
    requests: [],
    accepted: new Map(),
    included: new Set(),
    order: [],
    onRequest: () => {},
  };
  releaseInclusion = () => {};
  sessionSignatures = 0;
  highS = false;
  keys = new Map();
  consentRequests = [];
  reviewRequests = [];
  context = null;
  trust.table = fictionalTrust();
  privyCalls.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", fakeIndexedDb());
  vi.stubGlobal("IDBKeyRange", { bound: (lower: string, upper: string) => ({ lower, upper }) });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  Object.defineProperty(navigator, "locks", { configurable: true, value: fakeLocks() });
  vi.spyOn(window, "open").mockReturnValue(null);
  const sign = webcrypto.subtle.sign.bind(webcrypto.subtle);
  vi.spyOn(webcrypto.subtle, "sign").mockImplementation(async (algorithm, key, data) => {
    const signature = new Uint8Array(await sign(algorithm, key, data));
    // A loaded key proves itself over 32 random bytes; a WebAuthn assertion signs 37 and 32.
    if (data.byteLength !== 69) return signature.buffer;
    sessionSignatures += 1;
    const s = BigInt(`0x${Buffer.from(signature.slice(32)).toString("hex")}`);
    if (highS && s <= P256_N / 2n) {
      signature.set(hexToBytes(numberToHex(P256_N - s, { size: 32 })), 32);
    }
    return signature.buffer;
  });
});

afterEach(async () => {
  // An operation still waiting would hold up every later one of the same permission.
  releaseInclusion();
  await settle();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "locks");
});

// --- Reading an operation back -------------------------------------------------------------------

const ENABLE_FIELDS = parseAbiParameters(
  "bytes validatorData, bytes hookData, bytes selectorData, bytes enableSig, bytes userOpSig",
);
const ENVELOPE_FIELDS = parseAbiParameters(
  "bytes authenticatorData, string clientDataJSON, uint256 responseTypeLocation, uint256 r, uint256 s, bool usePrecompiled",
);

/** Opens an operation's account signature, its Enable wrapper included when it has one. */
function openSignature(op: WireOperation) {
  let signature = op.signature;
  let enableSignature: Hex | null = null;
  if (isEnable(op)) {
    expect(slice(signature, 0, 20)).toBe(zeroAddress);
    const [, , , enabled, inner] = decodeAbiParameters(ENABLE_FIELDS, slice(signature, 20));
    enableSignature = enabled;
    signature = inner;
  }
  // `0xff` marks the signer's own part in a Kernel permission signature.
  expect(slice(signature, 0, 1)).toBe("0xff");
  const [authenticatorData, clientDataJSON, responseTypeLocation, r, s, usePrecompiled] =
    decodeAbiParameters(ENVELOPE_FIELDS, slice(signature, 1));
  return {
    enableSignature,
    authenticatorData,
    clientDataJSON,
    responseTypeLocation,
    r,
    s,
    usePrecompiled,
  };
}

type Envelope = ReturnType<typeof openSignature>;

const clientDataOf = (hash: Hex) =>
  `{"type":"webauthn.get","challenge":"${base64Url(hexToBytes(hash))}"}`;

/** Verifies the envelope's P-256 signature over the bytes WebAuthn signs, as Kernel's signer does. */
async function verifies(
  envelope: Pick<Envelope, "authenticatorData" | "clientDataJSON" | "r" | "s">,
) {
  const { subtle } = webcrypto;
  const { publicKey } = await sessionKeyRecord();
  const clientDataHash = await subtle.digest("SHA-256", Buffer.from(envelope.clientDataJSON));
  const signed = Buffer.concat([
    hexToBytes(envelope.authenticatorData),
    new Uint8Array(clientDataHash),
  ]);
  const signature = hexToBytes(
    concat([numberToHex(envelope.r, { size: 32 }), numberToHex(envelope.s, { size: 32 })]),
  );
  return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, signature, signed);
}

const ACCOUNTS = ["undeployed", "deployed", "installed"] as const;

// -------------------------------------------------------------------------------------------------

describe("session signature", () => {
  it.each(ACCOUNTS)(
    "encodes and verifies the complete WebAuthn authorization of an account that is %s",
    async (account) => {
      await openApp(account);
      await executed();
      const op = at(submitted(), 0);
      const envelope = openSignature(op);
      expect(envelope.enableSignature).toBe(account === "installed" ? null : ENABLE_SIGNATURE);
      expect(size(envelope.authenticatorData)).toBe(37);
      expect(slice(envelope.authenticatorData, 32, 33)).toBe("0x05");
      expect(envelope.clientDataJSON).toBe(clientDataOf(hashOf(op)));
      expect(envelope.clientDataJSON.indexOf('"challenge"')).toBe(23);
      expect(envelope.clientDataJSON.indexOf('"type"')).toBe(1);
      expect(envelope.responseTypeLocation).toBe(1n);
      expect(envelope.usePrecompiled).toBe(true);
      expect(await verifies(envelope)).toBe(true);
      // One operation, one signature; any other signed byte makes it another message.
      expect(sessionSignatures).toBe(1);
      const otherChallenge = { ...envelope, clientDataJSON: clientDataOf(`0x${"11".repeat(32)}`) };
      expect(await verifies(otherChallenge)).toBe(false);
      const otherFlags = concat([
        slice(envelope.authenticatorData, 0, 32),
        "0x01",
        slice(envelope.authenticatorData, 33),
      ]);
      expect(await verifies({ ...envelope, authenticatorData: otherFlags })).toBe(false);
    },
  );

  it("normalizes high s without changing verification", async () => {
    highS = true;
    await openApp("installed");
    await executed();
    const envelope = openSignature(at(submitted(), 0));
    expect(envelope.s <= P256_N / 2n).toBe(true);
    expect(envelope.s).toBeGreaterThan(0n);
    expect(await verifies(envelope)).toBe(true);
  });

  it.each(ACCOUNTS)(
    "keeps the stub length equal to the real signature of an account that is %s",
    async (account) => {
      await openApp(account);
      await executed();
      const real = at(submitted(), 0).signature;
      expect(size(real)).toBeGreaterThan(65);
      const stubs = [...estimated(), ...sponsorRequests().map(({ userOp }) => userOp)];
      expect(stubs.length).toBeGreaterThanOrEqual(2);
      for (const stub of stubs) {
        expect(size(stub.signature)).toBe(size(real));
        // A stub decodes as the same structure: the whole wrapper, not the inner signature alone.
        const opened = openSignature(stub);
        expect(opened.enableSignature).toBe(account === "installed" ? null : ENABLE_SIGNATURE);
        expect(size(opened.authenticatorData)).toBe(37);
        expect(opened.usePrecompiled).toBe(true);
      }
    },
  );

  it("signs a message and typed data in the Wallet Review, never with the session key", async () => {
    await openApp("installed");
    reviewWindow({ type: "reviewed", signature: "0xabcdef" });
    const { widget } = context as FluentWidgetRenderContext;
    const message = widget.signMessage({ message: "hello" });
    // Opened in the call itself, before anything is awaited.
    expect(window.open).toHaveBeenCalledTimes(1);
    await expect(message).resolves.toBe("0xabcdef");
    await expect(
      widget.signTypedData({
        domain: { name: "Test", version: "1", chainId: CHAIN_ID },
        types: { Note: [{ name: "amount", type: "uint256" }] },
        primaryType: "Note",
        message: { amount: 10n ** 30n },
      }),
    ).resolves.toBe("0xabcdef");
    const base = {
      v: 1,
      type: "review_request",
      app_id: APP_ID,
      chain_id: CHAIN_ID,
      account: ACCOUNT,
    };
    expect(reviewRequests).toEqual([
      { ...base, message: "hello" },
      {
        ...base,
        typed_data: {
          domain: { name: "Test", version: "1", chainId: String(CHAIN_ID) },
          types: { Note: [{ name: "amount", type: "uint256" }] },
          primaryType: "Note",
          message: { amount: (10n ** 30n).toString() },
        },
      },
    ]);
    expectOnlyReviewed();
    expect(sponsorRequests()).toEqual([]);
  });
});

describe("sponsored session operation", () => {
  it.each(ACCOUNTS)(
    "sponsors the current grant permission nonce of an account that is %s with the App token",
    async (account) => {
      await openApp(account);
      await executed();
      const sponsored = at(sponsorRequests(), -1);
      expect(sponsored.method).toBe("zd_sponsorUserOperation");
      expect(sponsored.path.endsWith(`/paymaster/${APP_ID}`)).toBe(true);
      expect(sponsored.authorization).toBe(`Bearer ${AUTH_TOKEN}`);
      expect(Number(sponsored.chainId)).toBe(CHAIN_ID);
      expect(sponsored.entryPointAddress.toLowerCase()).toBe(ENTRY_POINT.toLowerCase());
      const op = sponsored.userOp;
      expect(op.sender.toLowerCase()).toBe(ACCOUNT.toLowerCase());
      const { args } = decodeFunctionData({
        abi: parseAbi(["function execute(bytes32 mode, bytes executionCalldata)"]),
        data: op.callData,
      });
      // One call that reverts the operation when it fails: target, value and data, packed.
      expect(slice(args[0], 0, 2)).toBe("0x0000");
      expect(args[1].toLowerCase()).toBe(
        concat([TRANSFER.to, numberToHex(0n, { size: 32 }), TRANSFER.data]).toLowerCase(),
      );
      const nonce = fullNonce(op);
      expect(slice(nonce, 0, 1)).toBe(account === "installed" ? "0x00" : "0x01");
      expect(slice(nonce, 1, 2)).toBe("0x02");
      expect(slice(nonce, 2, 22)).toBe(`${PERMISSION_ID}${"00".repeat(16)}`);
      expect(hexToBigInt(slice(nonce, 24, 32))).toBe(0n);
      if (account === "undeployed") {
        expect(op.factory?.toLowerCase()).toBe(KERNEL_FACTORY.toLowerCase());
        expect(op.factoryData).toBe(FACTORY_DATA);
      } else {
        expect(op.factory ?? null).toBeNull();
      }
      // What was sponsored is what is sent, under the grant's own paymaster.
      const sent = at(submitted(), 0);
      expect(sent).toMatchObject({
        callData: op.callData,
        paymasterData: PAYMASTER_DATA,
      });
      expect(fullNonce(sent)).toBe(nonce);
      expect(submitted()).toHaveLength(1);
      expect(sessionSignatures).toBe(1);
      expectNoFallback();
    },
  );

  it("encodes all batch calls in default execution mode", async () => {
    await openApp("installed");
    await executed([TRANSFER, DEPOSIT]);
    const { args } = decodeFunctionData({
      abi: parseAbi(["function execute(bytes32 mode, bytes executionCalldata)"]),
      data: at(submitted(), 0).callData,
    });
    // A batch (0x01) that reverts as a whole (0x00), not one that tries each call (0x01).
    expect(slice(args[0], 0, 2)).toBe("0x0100");
    const [calls] = decodeAbiParameters(
      parseAbiParameters("(address to, uint256 value, bytes data)[]"),
      args[1],
    );
    expect(calls).toEqual([TRANSFER, DEPOSIT].map(({ to, data }) => ({ to, value: 0n, data })));
  });

  it("sends a whole batch with one call outside the grant to the Wallet Review", async () => {
    await openApp("installed");
    reviewWindow();
    const calls = [TRANSFER, transfer(OTHER_ACCOUNT, 0n)];
    await expect(execute(calls)).resolves.toEqual(REVIEWED_RESULT);
    expect(reviewRequests).toEqual([reviewRequestOf(calls)]);
    expect(sponsorRequests()).toEqual([]);
    expectOnlyReviewed();
  });

  it.each(CHANGES)("drops execution before sponsorship when %s", async (_name, change) => {
    const view = await openApp("installed");
    let changed = false;
    world.onRequest = ({ method }) => {
      if (changed || method !== "eth_estimateUserOperationGas") return;
      changed = true;
      change(view);
    };
    const refusal = await refusalOf(execute());
    expect(changed, "the operation was estimated").toBe(true);
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expect(sponsorRequests()).toEqual([]);
    expectNothingSent();
  });

  it.each(METADATA_CHANGES)(
    "sends the running operation and drops the next one when %s",
    async (_name, change) => {
      await openApp("installed");
      let changed = false;
      world.onRequest = ({ method }) => {
        if (changed || method !== "eth_estimateUserOperationGas") return;
        changed = true;
        change();
      };
      await executed();
      expect(changed, "the operation was estimated").toBe(true);
      const refusal = await refusalOf(execute([DEPOSIT]));
      expect(refusal.name).toBe("FluentAuthError");
      expect(sponsorRequests()).toHaveLength(1);
      expect(submitted()).toHaveLength(1);
    },
  );

  it.each(CHANGES)("drops execution before signing when %s", async (_name, change) => {
    const view = await openApp("installed");
    let changed = false;
    world.onRequest = ({ endpoint }) => {
      if (changed || endpoint !== "sponsorship") return;
      changed = true;
      change(view);
    };
    const refusal = await refusalOf(execute());
    expect(changed, "the operation was sponsored").toBe(true);
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expectNothingSent();
  });

  it("drops execution when the page moves to another App", async () => {
    const view = await openApp("installed");
    const otherApp = await widgetElement(configOf({ appId: OTHER_APP_ID }));
    let changed = false;
    world.onRequest = ({ method }) => {
      if (changed || method !== "eth_estimateUserOperationGas") return;
      changed = true;
      act(() => view.rerender(otherApp));
    };
    const refusal = await refusalOf(execute());
    expect(changed, "the operation was estimated").toBe(true);
    expect(refusal.name).toBe("FluentAuthError");
    expect(sponsorRequests()).toEqual([]);
    expectNothingSent();
  });
});

describe("first use of a Session grant", () => {
  /** Holds every receipt until `releaseInclusion` is called. */
  function holdInclusion() {
    world.inclusion = new Promise((done) => {
      releaseInclusion = () => {
        world.inclusion = null;
        done();
      };
    });
  }
  const enables = () => submitted().filter(isEnable);
  const receiptAsked = () =>
    waitFor(() => expect(requestsAt("chain", "eth_getLogs").length).toBeGreaterThan(0), {
      timeout: 10_000,
    });

  it("serializes concurrent operations until the permission is included", async () => {
    await openApp("deployed");
    holdInclusion();
    const operations = [execute([TRANSFER]), execute([DEPOSIT])];
    const settled = Promise.allSettled(operations);
    await receiptAsked();
    await settle();
    expect(submitted()).toHaveLength(1);
    releaseInclusion();
    expect((await settled).map(({ status }) => status)).toEqual(["fulfilled", "fulfilled"]);
    expect(submitted()).toHaveLength(2);
    expect(enables()).toHaveLength(1);
    const [first, second] = submitted().map(hashOf);
    expect(world.order.indexOf(`included ${first}`)).toBeLessThan(
      world.order.indexOf(`sent ${second}`),
    );
  });

  it("enables again after a submission the bundler rejected", async () => {
    await openApp("deployed");
    world.submissions = ["reject"];
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expect(submitted()).toEqual([]);
    await executed();
    expect(isEnable(at(submitted(), 0))).toBe(true);
    expectNoFallback();
  });

  it("reconciles an uncertain submission before another Enable", async () => {
    await openApp("deployed");
    world.submissions = ["lost"];
    // Whether the first call reports the loss or finds its inclusion, the next one knows.
    await Promise.allSettled([execute([TRANSFER])]);
    await executed([DEPOSIT]);
    expect(submitted()).toHaveLength(2);
    expect(enables()).toHaveLength(1);
    const [first] = submitted().map(hashOf);
    expect(world.included.has(first as Hex)).toBe(true);
  });

  it("restores the pending inclusion after a reload", async () => {
    await openApp("deployed");
    holdInclusion();
    void execute([TRANSFER]).catch(() => {});
    await receiptAsked();
    const askedBefore = requestsAt("bundler", "eth_getUserOperationReceipt").length;
    // A reload: the page and every module start over, and only the browser's storage is kept.
    cleanup();
    vi.resetModules();
    context = null;
    render(await widgetElement(configOf()));
    await connected();
    const afterReload = execute([DEPOSIT]);
    const settled = Promise.allSettled([afterReload]);
    await waitFor(
      () =>
        expect(requestsAt("bundler", "eth_getUserOperationReceipt").length).toBeGreaterThan(
          askedBefore,
        ),
      { timeout: 10_000 },
    );
    expect(submitted()).toHaveLength(1);
    releaseInclusion();
    expect((await settled).map(({ status }) => status)).toEqual(["fulfilled"]);
    expect(enables()).toHaveLength(1);
    expect(submitted()).toHaveLength(2);
  });

  it("uses an installed permission without another Enable", async () => {
    await openApp("undeployed");
    await executed();
    await executed();
    const [first, second] = [at(submitted(), 0), at(submitted(), 1)];
    expect(isEnable(first)).toBe(true);
    expect(first.factory?.toLowerCase()).toBe(KERNEL_FACTORY.toLowerCase());
    expect(isEnable(second)).toBe(false);
    expect(second.factory ?? null).toBeNull();
    expect(openSignature(second).enableSignature).toBeNull();
    expect(window.open).not.toHaveBeenCalled();
  });

  it.each(ACCOUNTS)("sends explicit limits for an account that is %s", async (account) => {
    await openApp(account);
    await executed();
    // The estimate carries the same operation, whole signature included, that Sponsorship sees.
    const estimate = at(estimated(), -1);
    const { userOp } = at(sponsorRequests(), -1);
    expect(estimate.signature).toBe(userOp.signature);
    expect(size(userOp.signature)).toBeGreaterThan(65);
    expect(size(userOp.signature)).toBe(size(at(submitted(), 0).signature));
    expect(openSignature(userOp).enableSignature).toBe(
      account === "installed" ? null : ENABLE_SIGNATURE,
    );
    expect(fullNonce(estimate)).toBe(fullNonce(userOp));
    expect(estimate.callData).toBe(userOp.callData);
    expect(estimate.factoryData).toBe(userOp.factoryData);
    expect(big(userOp.verificationGasLimit)).toBe(ESTIMATE.verificationGasLimit);
    if (account === "undeployed") expect(big(userOp.callGasLimit)).toBe(ESTIMATE.callGasLimit);
    // The service's final numbers are sent as it answered them.
    const sent = at(submitted(), 0);
    expect(big(sent.verificationGasLimit)).toBe(ESTIMATE.verificationGasLimit);
    expect(big(sent.preVerificationGas)).toBe(SERVICE_GAS.preVerificationGas);
    expect(big(sent.paymasterVerificationGasLimit)).toBe(SERVICE_GAS.paymasterVerificationGasLimit);
    expect(big(sent.paymasterPostOpGasLimit)).toBe(SERVICE_GAS.paymasterPostOpGasLimit);
  });

  const CEILINGS = [
    ["undeployed", 7_000_000n],
    ["deployed", 7_000_000n],
    ["installed", 600_000n],
  ] as const;
  const FIELDS = [
    "callGasLimit",
    "verificationGasLimit",
    "preVerificationGas",
    "paymasterVerificationGasLimit",
    "paymasterPostOpGasLimit",
  ] as const;

  /** An approval whose five limits add up to `total`, made up by `field`; the rest as approved. */
  const summing = (total: bigint, field: (typeof FIELDS)[number]) => (op: WireOperation) => {
    const limits = approval(op);
    const others = FIELDS.filter((name) => name !== field).reduce(
      (sum, name) => sum + hexToBigInt(limits[name]),
      0n,
    );
    return { body: { result: { ...limits, [field]: numberToHex(total - others) } } };
  };

  // The limits the service itself decides for each account: stated ones and its two paymaster
  // limits (60,000 and 0) stay as they are.
  it.each([
    ["undeployed", "preVerificationGas", 7_000_000n],
    ["deployed", "preVerificationGas", 7_000_000n],
    ["deployed", "callGasLimit", 7_000_000n],
    ["installed", "preVerificationGas", 600_000n],
    ["installed", "callGasLimit", 600_000n],
  ] as const)(
    "counts all five final limits once at the ceiling of an account that is %s, filled by %s",
    async (account, field, ceiling) => {
      await openApp(account);
      world.sponsorship = [summing(ceiling, field)];
      await executed();
      const sent = at(submitted(), 0);
      expect(FIELDS.reduce((sum, name) => sum + (big(sent[name]) ?? 0n), 0n)).toBe(ceiling);
      expect(big(sent.verificationGasLimit)).toBe(ESTIMATE.verificationGasLimit);
      expect(big(sent.paymasterVerificationGasLimit)).toBe(
        SERVICE_GAS.paymasterVerificationGasLimit,
      );
      expect(big(sent.paymasterPostOpGasLimit)).toBe(0n);
    },
  );

  // Every limit counts, the ones no real approval would change included.
  it.each(
    CEILINGS.flatMap(([account, ceiling]) =>
      FIELDS.map((field) => [account, field, ceiling] as const),
    ),
  )(
    "sends one gas above the ceiling of an account that is %s, carried by %s, to the Wallet Review",
    async (account, field, ceiling) => {
      await openApp(account);
      world.sponsorship = [summing(ceiling + 1n, field)];
      reviewWindow();
      await expect(execute()).resolves.toEqual(REVIEWED_RESULT);
      expect(reviewRequests).toEqual([reviewRequestOf([TRANSFER])]);
      expectOnlyReviewed();
    },
  );

  it("lets an installed permission's operation reach the max_operation_gas of the grant's revision", async () => {
    Object.assign(world.metadata.policy_revision, { max_operation_gas: 900_000 });
    await openApp("installed");
    world.sponsorship = [summing(900_000n, "callGasLimit")];
    await executed();
    const sent = at(submitted(), 0);
    expect(FIELDS.reduce((sum, name) => sum + (big(sent[name]) ?? 0n), 0n)).toBe(900_000n);
  });

  it("sends one gas above the max_operation_gas of the grant's revision to the Wallet Review", async () => {
    Object.assign(world.metadata.policy_revision, { max_operation_gas: 900_000 });
    await openApp("installed");
    world.sponsorship = [summing(900_001n, "callGasLimit")];
    reviewWindow();
    await expect(execute()).resolves.toEqual(REVIEWED_RESULT);
    expect(reviewRequests).toEqual([reviewRequestOf([TRANSFER])]);
    expectOnlyReviewed();
  });

  it.each(FIELDS)("refuses an approval whose %s is wider than its field", async (field) => {
    await openApp("installed");
    // `preVerificationGas` is a uint256 of the operation, the others are packed as uint128.
    const tooWide = numberToHex(field === "preVerificationGas" ? 2n ** 256n : 2n ** 128n);
    world.sponsorship = [(op) => ({ body: { result: approval(op, { [field]: tooWide }) } })];
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expectNothingSent();
  });

  it.each(FIELDS)("refuses an approval without %s", async (field) => {
    await openApp("installed");
    world.sponsorship = [
      (op) => {
        const { [field]: _missing, ...rest } = approval(op);
        return { body: { result: rest } };
      },
    ];
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expectNothingSent();
  });
});

describe("refused session operation", () => {
  const literal = (message: string) => ({ body: { error: { code: -32000, message } } });
  const evaluated = (code: string) => ({
    body: { error: { code: -32000, message: "sponsorship refused", data: { code } } },
  });

  const REFUSALS: Array<[string, SponsorAnswer, string]> = [
    ...[
      "grant_absent",
      "grant_not_started",
      "grant_ended",
      "revision_invalid",
      "session_keys_disabled",
      "session_not_ready",
    ].map((name): [string, SponsorAnswer, string] => [name, literal(name), "consent_required"]),
    ...[
      "out_of_policy",
      "paymaster_mismatch",
      "unsupported_operation",
      "not_session_operation",
    ].map((name): [string, SponsorAnswer, string] => [name, literal(name), "out_of_policy"]),
    ...[
      "target_denied",
      "target_not_registered",
      "no_policy_for_chain",
      "max_gas_per_op",
      "gas_price_above_policy",
      "wallet_denied",
    ].map((name): [string, SponsorAnswer, string] => [name, evaluated(name), "out_of_policy"]),
    ["session_spend_cap_exceeded", literal("session_spend_cap_exceeded"), "budget_exhausted"],
    ...["insufficient_budget", "app_limit", "gas_rate_limit"].map(
      (name): [string, SponsorAnswer, string] => [name, evaluated(name), "budget_exhausted"],
    ),
    ["op_reserved_by_another_app", evaluated("op_reserved_by_another_app"), "service_refused"],
    ...[
      "account_not_owned",
      "app_disabled",
      "wallet_audience",
      "person_unknown",
      "blacklisted_user",
      "fluent_id_required",
      "chain_not_settled",
    ].map((name): [string, SponsorAnswer, string] => [name, literal(name), "service_refused"]),
    ["a refusal this SDK does not name", evaluated("a_later_refusal"), "service_refused"],
    ["ops_rate_limit", evaluated("ops_rate_limit"), "rate_limited"],
    ["an evaluator's internal_error", evaluated("internal_error"), "internal"],
    [
      "a simulation revert",
      { body: { error: { code: -32602, message: "AA23 reverted" } } },
      "bad_request",
    ],
    [
      "a method the service does not serve",
      { body: { error: { code: -32601, message: "method not supported" } } },
      "bad_request",
    ],
    [
      "HTTP 429",
      { status: 429, body: { code: "rate_limited", message: "slow down" } },
      "rate_limited",
    ],
    ["HTTP 500", { status: 500, body: "internal error" }, "internal"],
    ...["app_mismatch", "unknown_app", "origin_not_allowed", "origin_missing"].map(
      (name): [string, SponsorAnswer, string] => [
        `${name} at the door`,
        { status: 403, body: { code: name, message: "refused" } },
        name,
      ],
    ),
  ];

  /** The provenance `error.cause` keeps of a JSON-RPC refusal: its named reason and its code. */
  function causeOf(answer: SponsorAnswer) {
    if (answer === "no_response") return {};
    const { error } = answer.body as {
      error?: { code: number; message: string; data?: { code: string } };
    };
    if (!error) return {};
    if (error.data) return { rpcCode: error.code, dataCode: error.data.code };
    return { rpcCode: error.code, message: expect.stringContaining(error.message) };
  }

  it.each(REFUSALS)("maps %s to a public code", async (_name, answer, code) => {
    await openApp("installed");
    world.sponsorship = [answer];
    const refusal = await refusalOf(execute([TRANSFER], { confirmation: "silent" }));
    expect(refusal).toMatchObject({ name: "FluentAuthError", code });
    const status = answer === "no_response" ? undefined : (answer.status ?? 200);
    expect(refusal.status).toBe(status);
    expect(refusal.cause).toMatchObject({ status, ...causeOf(answer) });
    expect(sponsorRequests()).toHaveLength(1);
    expectNothingSent();
  });

  it("sends a call the service refuses for gas to the Wallet Review and keeps the grant", async () => {
    await openApp("installed");
    world.sponsorship = [literal("session_gas_limit_exceeded")];
    reviewWindow();
    await expect(execute()).resolves.toEqual(REVIEWED_RESULT);
    expect(reviewRequests).toEqual([reviewRequestOf([TRANSFER])]);
    expect(sponsorRequests()).toHaveLength(1);
    expect(window.localStorage.getItem(GRANT_RECORD)).not.toBeNull();
    expectOnlyReviewed();
    // The next call asks for session sponsorship again, and is sent once approved.
    await executed();
    expect(sponsorRequests()).toHaveLength(2);
    expect(submitted()).toHaveLength(1);
    expect(reviewRequests).toHaveLength(1);
  });

  it("rejects malformed and conflicting refusal fields as request_failed", async () => {
    const malformed: SponsorAnswer[] = [
      { body: { error: { code: "-32000", message: "grant_absent" } } },
      { body: { error: { code: -32000, message: { text: "grant_absent" } } } },
      { body: { error: { code: -32000, message: "grant_absent", data: { code: "app_limit" } } } },
      { body: { error: { code: -32000, message: "refused", data: { code: 7 } } } },
      { body: { result: {}, error: { code: -32000, message: "grant_absent" } } },
      { body: { result: null } },
      { body: {} },
    ];
    await openApp("installed");
    for (const answer of malformed) {
      world.sponsorship = [answer];
      const refusal = await refusalOf(execute());
      expect(refusal, JSON.stringify(answer)).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
      });
    }
    expectNothingSent();
  });

  it("preserves the cause of a refusal without any credential or payload", async () => {
    await openApp("installed");
    const leak = `Bearer ${AUTH_TOKEN} https://key:secret@provider.example/rpc`;
    world.sponsorship = [
      {
        body: {
          error: {
            code: -32000,
            message: "sponsorship refused",
            data: { code: "insufficient_budget", detail: leak, userOp: { signature: "0xdead" } },
          },
        },
      },
      { body: { error: { code: -32000, message: leak } } },
    ];
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({
      name: "FluentAuthError",
      code: "budget_exhausted",
      status: 200,
      cause: {
        status: 200,
        requestId: at(sponsorRequests(), 0).id,
        rpcCode: -32000,
        dataCode: "insufficient_budget",
      },
    });
    expect(at(sponsorRequests(), 0).id).toBeDefined();
    const unknown = await refusalOf(execute());
    expect(unknown.name).toBe("FluentAuthError");
    for (const error of [refusal, unknown]) {
      const told = `${(error as Error).message} ${JSON.stringify(error.cause)}`;
      for (const secret of [AUTH_TOKEN, "refresh-1", "secret", "0xdead", "provider.example"]) {
        expect(told).not.toContain(secret);
      }
    }
    expectNothingSent();
  });

  it("retries an unavailable estimate while the context is current", async () => {
    await openApp("installed");
    world.sponsorship = [literal("call gas estimate unavailable")];
    await throughRetries(() => executed());
    expect(sponsorRequests()).toHaveLength(2);
    expect(submitted()).toHaveLength(1);
  });

  it.each([
    ["the session ends", () => window.localStorage.removeItem(CREDENTIALS)],
    ["the grant ends", () => window.localStorage.removeItem(GRANT_RECORD)],
    ["the grant expires", () => void vi.setSystemTime(VALID_UNTIL * 1000)],
    ["the browser loses the session key", () => keys.clear()],
  ])("stops retrying an unavailable estimate when %s", async (_name, change) => {
    await openApp("installed");
    world.sponsorship = [
      () => {
        change();
        return literal("call gas estimate unavailable");
      },
    ];
    const refusal = await refusalOf(throughRetries(() => execute()));
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expect(sponsorRequests()).toHaveLength(1);
    expectNothingSent();
  });

  it("reports an estimate that stays unavailable as request_failed, keeping its cause", async () => {
    await openApp("installed");
    world.sponsorship = Array.from({ length: 50 }, () => literal("call gas estimate unavailable"));
    const refusal = await refusalOf(throughRetries(() => execute()));
    expect(refusal).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      cause: { rpcCode: -32000, message: "call gas estimate unavailable" },
    });
    expectNothingSent();
  });

  const timedOut = (): SponsorAnswer => ({
    status: 503,
    headers: { "retry-after": "1" },
    body: { error: { code: -32603, message: "call gas estimate timed out, retry" } },
  });

  it("retries an estimate that timed out at the service while the context is current", async () => {
    await openApp("installed");
    world.sponsorship = [timedOut(), timedOut()];
    await throughRetries(() => executed());
    expect(sponsorRequests()).toHaveLength(3);
    expect(new Set(sponsorRequests().map(({ userOp }) => userOp.nonce)).size).toBe(1);
    expect(submitted()).toHaveLength(1);
  });

  it.each([
    ["timed out at the service", timedOut, 503, -32603],
    ["stays unavailable", () => literal("call gas estimate unavailable"), 200, -32000],
  ])(
    "tells the person the network was slow when an estimate %s",
    async (_name, answer, status, rpcCode) => {
      await openApp("installed");
      world.sponsorship = Array.from({ length: 50 }, answer);
      const refusal = await refusalOf(throughRetries(() => execute()));
      expect(refusal).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
        message: "The network was slow to estimate the operation, so it was not sent. Try again.",
        cause: { status, rpcCode },
      });
      expect(sponsorRequests()).toHaveLength(3);
      expectNothingSent();
    },
  );

  it.each(["installed", "deployed"] as const)(
    "moves a terminal nonce conflict of an account that is %s to a fresh nonce key",
    async (account) => {
      await openApp(account);
      world.sponsorship = [literal("session_nonce_conflict")];
      const refusal = await refusalOf(execute());
      expect(refusal).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
        status: 200,
        cause: { status: 200, rpcCode: -32000, message: "session_nonce_conflict" },
      });
      // Terminal for that nonce although the chain never used it: not asked for again.
      expect(sponsorRequests()).toHaveLength(1);
      expectNothingSent();
      // Not after a reload either: every module starts over, and the browser's storage is kept.
      cleanup();
      vi.resetModules();
      context = null;
      render(await widgetElement(configOf()));
      await connected();
      await executed();
      const [conflicted, fresh] = sponsorRequests().map(({ userOp }) => userOp);
      expect(slice(nonceKey(fresh as WireOperation), 0, 22)).toBe(
        slice(nonceKey(conflicted as WireOperation), 0, 22),
      );
      expect(nonceKey(fresh as WireOperation)).not.toBe(nonceKey(conflicted as WireOperation));
      expect(submitted().map(fullNonce)).toEqual([fullNonce(fresh as WireOperation)]);
    },
  );

  it("keeps an outstanding replacement under its existing hold", async () => {
    await openApp("installed");
    world.submissions = ["reject"];
    await refusalOf(execute());
    await executed();
    // The service raises the Hold of the same full nonce; a new key would leave both standing.
    const nonces = sponsorRequests().map(({ userOp }) => fullNonce(userOp));
    expect(nonces).toHaveLength(2);
    expect(nonces[1]).toBe(nonces[0]);
  });

  it.each([
    ["another recipient", [transfer(OTHER_ACCOUNT, 0n)]],
    ["another amount", [transfer(ACCOUNT, 1n)]],
    ["another target", [{ ...TRANSFER, to: OTHER_ACCOUNT }]],
    ["another function", [{ to: BLEND, data: "0x095ea7b3" }]],
    ["native value", [{ ...TRANSFER, value: 1n }]],
  ] as Array<[string, Call[]]>)(
    "sends %s to the Wallet Review, silent or not",
    async (_name, calls) => {
      await openApp("installed");
      reviewWindow();
      for (const options of [undefined, { confirmation: "silent" }] as ExecuteOptions[]) {
        await expect(execute(calls, options)).resolves.toEqual(REVIEWED_RESULT);
      }
      expect(reviewRequests).toEqual([reviewRequestOf(calls), reviewRequestOf(calls)]);
      expect(sponsorRequests()).toEqual([]);
      expectOnlyReviewed();
    },
  );

  it.each([
    ["expired", () => void vi.setSystemTime(VALID_UNTIL * 1000)],
    ["ended", () => window.localStorage.removeItem(GRANT_RECORD)],
  ])("executes nothing with a grant that has %s", async (_name, change) => {
    await openApp("installed");
    change();
    // A covered call may ask the wallet for a new grant, whose window this browser blocks.
    const refusal = await refusalOf(execute([TRANSFER], { confirmation: "silent" }));
    expect(refusal.name).toBe("FluentAuthError");
    expect(["consent_required", "window_blocked"]).toContain(refusal.code);
    expect(sponsorRequests()).toEqual([]);
    expect(sessionSignatures).toBe(0);
    expect(requestsAt("bundler", "eth_sendUserOperation")).toEqual([]);
    expect(privyCalls).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renews an expired Auth token before Sponsorship is asked", async () => {
    await openApp("installed");
    writeCredentials({ token: EXPIRED_TOKEN });
    await executed();
    expect(sponsorRequests().map(({ authorization }) => authorization)).toEqual([
      `Bearer ${RENEWED_TOKEN}`,
    ]);
    expectNoFallback();
  });

  it("reports an Auth token Sponsorship calls expired without asking for a grant", async () => {
    await openApp("installed");
    // The service has one answer for every bearer it does not take, an expired one included.
    world.sponsorship = [
      { status: 401, body: { code: "invalid_token", message: "a valid Fluent token is required" } },
    ];
    const refusal = await refusalOf(execute());
    // The SDK's mapping of a service code it does not name; only a token whose `exp` is near
    // is renewed, so this one is presented once.
    expect(refusal).toMatchObject({
      name: "FluentAuthError",
      code: "service_refused",
      status: 401,
      cause: { status: 401 },
    });
    expect(`${JSON.stringify(refusal.cause)} ${(refusal as Error).message}`).not.toContain(
      AUTH_TOKEN,
    );
    expect(sponsorRequests()).toHaveLength(1);
    expectNothingSent();
  });

  it("keeps a refused renewal of the Auth token out of consent and root execution", async () => {
    await openApp("installed");
    writeCredentials({ token: EXPIRED_TOKEN });
    world.renewal = { status: 401, body: { code: "invalid_refresh_token", message: "spent" } };
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "invalid_refresh_token" });
    expect(sponsorRequests()).toEqual([]);
    expectNothingSent();
  });

  const reads = ({ endpoint }: Sent) => endpoint === "chain";
  const permissionReads = ({ endpoint, method, params }: Sent) =>
    endpoint === "chain" &&
    method === "eth_call" &&
    (params[0] as { to?: string }).to?.toLowerCase() === ACCOUNT.toLowerCase();
  const estimates = ({ method }: Sent) => method === "eth_estimateUserOperationGas";
  it.each([
    ["the chain answers nothing", reads, "no_response"],
    // Read as "not installed", this failure would send a second Enable.
    ["the installed permission cannot be read", permissionReads, "no_response"],
    [
      "the read of the installed permission is refused",
      permissionReads,
      { code: -32000, message: "header not found" },
    ],
    ["the bundler answers no estimate", estimates, "no_response"],
    ["the bundler refuses the estimate", estimates, { code: -32000, message: "no estimate" }],
  ] as Array<[string, (sent: Sent) => boolean, "no_response" | { code: number; message: string }]>)(
    "reports request_failed when %s",
    async (_name, fails, answer) => {
      await openApp("installed");
      world.outage = (request) => (fails(request) ? answer : null);
      const refusal = await refusalOf(throughRetries(() => execute()));
      expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
      expect(sponsorRequests()).toEqual([]);
      expectNothingSent();
    },
  );

  it("never enables again when the read of a permission it enabled fails", async () => {
    await openApp("deployed");
    await executed();
    expect(isEnable(at(submitted(), 0))).toBe(true);
    world.outage = (request) => (permissionReads(request) ? "no_response" : null);
    await Promise.allSettled([throughRetries(() => execute())]);
    expect(submitted().filter(isEnable)).toHaveLength(1);
    expect(sponsorRequests().filter(({ userOp }) => isEnable(userOp))).toHaveLength(1);
    expectNoFallback();
  });

  it("sends no other operation after the bundler rejects the submission", async () => {
    await openApp("installed");
    world.submissions = ["reject"];
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expect(requestsAt("bundler", "eth_sendUserOperation")).toHaveLength(1);
    expect(sponsorRequests()).toHaveLength(1);
    expect(sessionSignatures).toBe(1);
    expectNoFallback();
  });

  it("rejects an operation that reverts on the chain and sends no other", async () => {
    await openApp("installed");
    world.reverts = true;
    expect((await refusalOf(execute())).name).not.toBe("resolved");
    expect(submitted()).toHaveLength(1);
    expect(sponsorRequests()).toHaveLength(1);
    expectNoFallback();
  });

  it("asks for consent again when the browser lost the session key", async () => {
    await openApp("installed");
    keys.clear();
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expect(sponsorRequests()).toEqual([]);
    expectNothingSent();
  });

  it("reports a sponsorship request that gets no answer as request_failed", async () => {
    await openApp("installed");
    world.sponsorship = Array.from({ length: 50 }, (): SponsorAnswer => "no_response");
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expectNothingSent();
  });

  it("reports a busy service as request_failed with its status", async () => {
    await openApp("installed");
    world.sponsorship = Array.from({ length: 50 }, () => ({
      status: 503,
      headers: { "retry-after": "1" },
      body: { error: { code: -32603, message: "connect is busy" } },
    }));
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      status: 503,
    });
    expectNothingSent();
  });
});

describe("dispatch under the session key opt-in", () => {
  it("executes a covered opted-in App operation from login and consent on", async () => {
    // The wallet login returns to the App, whose attempt holds the pending session key.
    const { url, attemptId } = await prepareWalletLogin({
      appId: APP_ID,
      method: "email",
      redirectUri: `${ORIGIN}/`,
      walletLoginUrl: `${WALLET_ORIGIN}/login`,
      sessionEnd: null,
    });
    keys.set(sessionKeySlot(APP_ID, CHAIN_ID, attemptId), await sessionKeyRecord());
    const state = new URL(url).searchParams.get("state");
    window.history.replaceState(null, "", `/?code=${attemptId}&state=${state}`);
    world.installed = false;
    render(await widgetElement(configOf()));
    await connected();
    // The first click asks the wallet for the grant and runs the operation it was made for.
    walletWindow("allow");
    const outcome = await executed();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
    expect(outcome).toMatchObject({
      hash: TRANSACTION_HASH,
      hashes: [TRANSACTION_HASH],
      userOpHash: hashOf(at(submitted(), -1)),
      atomic: true,
      sponsored: true,
      paymaster: PAYMASTER,
    });
    expect(outcome.receipt?.transactionHash).toBe(TRANSACTION_HASH);
    expect(privyCalls).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The grant it kept runs the next operation without a window.
    await executed();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(2);
  });

  it("keeps a Gas token and no Sponsorship in consent refusal, and sends a Review to the wallet", async () => {
    await openApp("installed");
    await executed();
    expect(submitted()).toHaveLength(1);
    for (const options of [
      { gasPayment: { symbol: "BLEND" } },
      { gasPayment: { symbol: "ETH", sponsorship: "never" } },
    ] as ExecuteOptions[]) {
      const refusal = await refusalOf(execute([TRANSFER], options));
      expect(refusal, JSON.stringify(options)).toMatchObject({
        name: "FluentAuthError",
        code: "consent_required",
      });
    }
    expectNoFallback();
    reviewWindow();
    await expect(execute([TRANSFER], { confirmation: "prompt" })).resolves.toEqual(REVIEWED_RESULT);
    expect(reviewRequests).toEqual([reviewRequestOf([TRANSFER])]);
    expect(submitted()).toHaveLength(1);
    expect(sponsorRequests()).toHaveLength(1);
    expect(sessionSignatures).toBe(1);
  });

  it("executes a recovered grant and invalidates it on logout", async () => {
    world.recoverable = grantOf();
    await openApp("installed", null);
    await waitFor(() => expect(window.localStorage.getItem(GRANT_RECORD)).not.toBeNull());
    await settle();
    const captured = (context as FluentWidgetRenderContext).widget.createBatchOp({
      calls: [TRANSFER],
    });
    await expect(captured.execute()).resolves.toBeDefined();
    expect(submitted()).toHaveLength(1);
    // A logout in another tab of the App: its session and its grant leave the shared storage.
    act(() => {
      for (const key of [CREDENTIALS, GRANT_RECORD]) {
        window.localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
      }
    });
    await waitFor(() => expect(context?.widget.account.address).toBeUndefined());
    expect((await refusalOf(captured.execute())).name).toBe("FluentAuthError");
    expect(submitted()).toHaveLength(1);
    expect(sponsorRequests()).toHaveLength(1);
    expect(sessionSignatures).toBe(1);
    expectNoFallback();
  });

  it("drops a captured operation when another account logs in", async () => {
    await openApp("installed");
    const captured = (context as FluentWidgetRenderContext).widget.createBatchOp({
      calls: [TRANSFER],
    });
    await expect(captured.execute()).resolves.toBeDefined();
    expect(submitted()).toHaveLength(1);
    act(() => {
      writeCredentials({ account: OTHER_ACCOUNT });
      window.dispatchEvent(new StorageEvent("storage", { key: CREDENTIALS }));
    });
    await waitFor(() => expect(context?.widget.account.address).toBe(OTHER_ACCOUNT));
    expect(await refusalOf(captured.execute())).toMatchObject({ code: "consent_required" });
    expect(submitted()).toHaveLength(1);
    expect(sponsorRequests()).toHaveLength(1);
    expectNoFallback();
  });

  it.each([
    ["the table the SDK ships", null],
    [
      "a table with another code hash",
      fictionalTrust({ role: "webauthn_signer", code_hash: `0x${"e7".repeat(32)}` }),
    ],
  ])(
    "refuses a covered call and sends an uncovered one to the Wallet Review under %s",
    async (_name, table) => {
      trust.table = table;
      await openApp("installed");
      expect(await refusalOf(execute([TRANSFER]))).toMatchObject({
        name: "FluentAuthError",
        code: "consent_required",
      });
      expect(sponsorRequests()).toEqual([]);
      expectNothingSent();
      reviewWindow();
      const outside = [transfer(OTHER_ACCOUNT, 1n)];
      await expect(execute(outside)).resolves.toEqual(REVIEWED_RESULT);
      expect(reviewRequests).toEqual([reviewRequestOf(outside)]);
      expectOnlyReviewed();
    },
  );
});

describe("the Wallet Review", () => {
  const OUTSIDE = [transfer(OTHER_ACCOUNT, 1n)];

  it("rejects a refused Review with user_rejected and 4001", async () => {
    await openApp("installed");
    reviewWindow({ type: "refused", code: 4001 });
    expect(await refusalOf(execute(OUTSIDE))).toMatchObject({
      name: "FluentAuthError",
      code: "user_rejected",
      cause: 4001,
    });
    const { widget } = context as FluentWidgetRenderContext;
    expect(await refusalOf(widget.signMessage({ message: "hello" }))).toMatchObject({
      code: "user_rejected",
      cause: 4001,
    });
    expectOnlyReviewed();
  });

  it("sends a Review operation aborted before the window is ready nowhere and rejects it with consent_required", async () => {
    await openApp("installed");
    reviewWindow();
    const abort = new AbortController();
    const run = refusalOf(execute([TRANSFER], { confirmation: "prompt", signal: abort.signal }));
    expect(window.open).toHaveBeenCalledTimes(1);
    abort.abort();
    expect(await run).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expect(reviewRequests).toEqual([]);
    expect(vi.mocked(window.open).mock.results[0]?.value).toMatchObject({ closed: true });
    expectOnlyReviewed();
  });

  it("rejects the App's Sponsorship refusal in the Review with out_of_policy", async () => {
    await openApp("installed");
    reviewWindow({
      type: "reviewed",
      error: { code: "sponsorship_refused", message: "The App does not sponsor this." },
    });
    expect(await refusalOf(execute(OUTSIDE))).toMatchObject({
      name: "FluentAuthError",
      code: "out_of_policy",
    });
    expectOnlyReviewed();
  });

  it.each(["not_configured", "not_signed", "not_sent", "not_confirmed", "reverted"])(
    "rejects the wallet's %s with request_failed, carrying the hashes it names",
    async (code) => {
      await openApp("installed");
      reviewWindow({ ...REVIEWED, error: { code, message: "The Review failed." } });
      const refusal = await refusalOf(execute(OUTSIDE));
      expect(refusal).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
        message: `The wallet's Review ended with ${code}.`,
        cause: { userOpHash: REVIEW_USER_OP_HASH, transactionHash: TRANSACTION_HASH },
      });
      expectOnlyReviewed();
    },
  );

  it("rejects a wallet error that names no hash with request_failed and no cause", async () => {
    await openApp("installed");
    reviewWindow({ type: "reviewed", error: { code: "not_signed", message: "No signature." } });
    const refusal = await refusalOf(execute(OUTSIDE));
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expect(refusal.cause).toBeUndefined();
  });

  it("keeps the operation pending after a blocked window and opens its Review once, however often the notice is clicked", async () => {
    await openApp("installed");
    reviewWindow(REVIEWED, 1);
    let settled = false;
    const run = execute(OUTSIDE).finally(() => {
      settled = true;
    });
    // Rendered in the widget's toast layer, which jsdom's closed top-layer dialog hides.
    const fallback = await screen.findByRole("button", { name: "Click to continue", hidden: true });
    await settle();
    expect(settled).toBe(false);
    expect(reviewRequests).toEqual([]);
    act(() => {
      fallback.click();
      fallback.click();
    });
    await expect(run).resolves.toEqual(REVIEWED_RESULT);
    expect(window.open).toHaveBeenCalledTimes(2);
    expect(reviewRequests).toEqual([reviewRequestOf(OUTSIDE)]);
    expect(screen.queryByRole("button", { name: "Click to continue", hidden: true })).toBeNull();
    expectOnlyReviewed();
  });

  it("keeps a signature pending after a blocked window and signs from the notice", async () => {
    await openApp("installed");
    reviewWindow({ type: "reviewed", signature: "0xabcdef" }, 1);
    const signing = (context as FluentWidgetRenderContext).widget.signMessage({ message: "hi" });
    const fallback = await screen.findByRole("button", { name: "Click to continue", hidden: true });
    act(() => fallback.click());
    await expect(signing).resolves.toBe("0xabcdef");
    expect(window.open).toHaveBeenCalledTimes(2);
  });

  it("rejects with window_blocked once the person dismisses the notice", async () => {
    await openApp("installed");
    reviewWindow(REVIEWED, 1);
    const run = refusalOf(execute(OUTSIDE));
    await screen.findByRole("button", { name: "Click to continue", hidden: true });
    // Base UI hides the toast's close button from the accessibility tree until it is focused.
    const close = document.querySelector<HTMLElement>('[data-slot="toast-close"]');
    expect(close).not.toBeNull();
    act(() => close?.click());
    expect(await run).toMatchObject({ name: "FluentAuthError", code: "window_blocked" });
    expect(window.open).toHaveBeenCalledTimes(1);
  });

  it("ends a pending Review with consent_required when the account changes, and its notice with it", async () => {
    await openApp("installed");
    reviewWindow(REVIEWED, 1);
    const run = refusalOf(execute(OUTSIDE));
    await screen.findByRole("button", { name: "Click to continue", hidden: true });
    storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
    expect(await run).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Click to continue", hidden: true })).toBeNull(),
    );
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(reviewRequests).toEqual([]);
  });

  it("ends an operation the App aborts behind a blocked window with consent_required, and its notice with it", async () => {
    await openApp("installed");
    reviewWindow(REVIEWED, 1);
    const abort = new AbortController();
    const run = refusalOf(execute(OUTSIDE, { signal: abort.signal }));
    await screen.findByRole("button", { name: "Click to continue", hidden: true });
    act(() => abort.abort());
    expect(await run).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Click to continue", hidden: true })).toBeNull(),
    );
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(reviewRequests).toEqual([]);
  });

  it("keeps an operation the wallet has despite the App's abort, and rejects it with request_failed when the account changes", async () => {
    await openApp("installed");
    reviewWindow(null);
    const abort = new AbortController();
    let settled = false;
    const run = refusalOf(execute(OUTSIDE, { signal: abort.signal })).finally(() => {
      settled = true;
    });
    await waitFor(() => expect(reviewRequests).toEqual([reviewRequestOf(OUTSIDE)]));
    abort.abort();
    await settle();
    expect(settled).toBe(false);
    storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
    expect(await run).toMatchObject({ name: "FluentAuthError", code: "request_failed" });
    expect(vi.mocked(window.open).mock.results[0]?.value).toMatchObject({ closed: true });
    expectOnlyReviewed();
  });
});

describe("consent in the person's click", () => {
  const widget = () => (context as FluentWidgetRenderContext).widget;
  const keptGrant = () => window.localStorage.getItem(GRANT_RECORD);
  const enables = () => submitted().filter(isEnable);
  /** Nothing was estimated, sponsored, signed with the session key or sent. */
  const expectNoOperation = () => {
    expect(estimated()).toEqual([]);
    expect(sponsorRequests()).toEqual([]);
    expect(sessionSignatures).toBe(0);
    expect(requestsAt("bundler", "eth_sendUserOperation")).toEqual([]);
    expect(submitted()).toEqual([]);
  };

  it("keeps a ready grant from consent alone and sends nothing", async () => {
    await openApp("installed", null);
    walletWindow("allow");
    await expect(widget().requestConsent()).resolves.toBeUndefined();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(keptGrant()).not.toBeNull();
    expectNoOperation();
    // Ready: the next operation runs without a window.
    await executed();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
  });

  it("resolves consent for a ready grant without a window", async () => {
    await openApp("installed");
    await expect(widget().requestConsent()).resolves.toBeUndefined();
    expectNothingSent();
  });

  it("rejects consent the browser cannot keep and reports nothing ready", async () => {
    await openApp("installed", null);
    walletWindow("allow");
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === GRANT_RECORD) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    expect(await refusalOf(widget().requestConsent())).toMatchObject({
      name: "FluentAuthError",
      code: "unsupported_host",
    });
    expect(keptGrant()).toBeNull();
    expectNoOperation();
  });

  it("grants a new session key when the browser lost the old one", async () => {
    await openApp("installed", null);
    keys.clear();
    walletWindow("allow");
    await expect(widget().requestConsent()).resolves.toBeUndefined();
    const requested = pubkeyOfRequest(at(consentRequests, 0));
    expect(requested).not.toBe(PUBKEY.toLowerCase());
    expect(currentKeyPubkey()).toBe(requested);
    expectNoOperation();
  });

  it("opens the window inside the click and lets execution share it", async () => {
    await openApp("installed", null);
    const wallet = walletWindow("hold");
    const consent = widget().requestConsent();
    expect(window.open).toHaveBeenCalledTimes(1);
    const run = execute();
    expect(window.open).toHaveBeenCalledTimes(1);
    wallet.allow();
    await expect(consent).resolves.toBeUndefined();
    await expect(run).resolves.toBeDefined();
    expect(submitted()).toHaveLength(1);
  });

  it.each([
    ["missing", null],
    ["ended", endedGrant()],
  ])("completes the original execution after consent to a %s grant", async (_name, kept) => {
    await openApp("installed", kept);
    walletWindow("allow");
    const run = execute([TRANSFER, DEPOSIT]);
    // Opened in the click itself, before anything is awaited.
    expect(window.open).toHaveBeenCalledTimes(1);
    const outcome = await run;
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
    expect(outcome).toMatchObject({
      hash: TRANSACTION_HASH,
      userOpHash: hashOf(at(submitted(), 0)),
      sponsored: true,
    });
    expect(sentCalls(at(submitted(), 0))).toEqual(asSent([TRANSFER, DEPOSIT]));
  });

  it("is ready to execute only once the App's policy is read, and its first click opens consent", async () => {
    let answerPolicy = () => {};
    const policy = new Promise<void>((done) => {
      answerPolicy = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN);
      if (url.pathname.endsWith(`/wallet/apps/${APP_ID}`)) await policy;
      return fakeFetch(input, init);
    });
    keys.set(sessionKeySlot(APP_ID, CHAIN_ID), await sessionKeyRecord(ACCOUNT));
    writeCredentials();
    render(await widgetElement(configOf()));
    await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
    await settle();
    // A click now would find no policy to ask consent for, so nothing invites it.
    expect(context?.widget.account).toMatchObject({ connected: true, executionReady: false });
    answerPolicy();
    await waitFor(() => expect(context?.widget.account.executionReady).toBe(true));
    walletWindow("allow");
    const run = execute();
    expect(window.open).toHaveBeenCalledTimes(1);
    await expect(run).resolves.toBeDefined();
    expect(submitted()).toHaveLength(1);
  });

  it("is not ready to execute when the App's policy cannot be read", async () => {
    world.outage = (request) =>
      request.path.endsWith(`/wallet/apps/${APP_ID}`) ? "no_response" : null;
    await openApp("installed", null);
    // No consent could open: a click would be refused without a window.
    expect(context?.widget.account).toMatchObject({
      connected: true,
      executionReady: false,
      executionStatus: "unavailable",
    });
  });

  it("turns ready without a reload once the App's policy is read on a retry", async () => {
    let down = true;
    world.outage = (request) =>
      down && request.path.endsWith(`/wallet/apps/${APP_ID}`) ? "no_response" : null;
    let fail = () => {};
    const held = new Promise<void>((done) => {
      fail = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN);
      if (down && url.pathname.endsWith(`/wallet/apps/${APP_ID}`)) await held;
      return fakeFetch(input, init);
    });
    keys.set(sessionKeySlot(APP_ID, CHAIN_ID), await sessionKeyRecord(ACCOUNT));
    writeCredentials();
    render(await widgetElement(configOf()));
    await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
    await settle();
    // The first read fails once the clock is fake, so its retry waits on that clock.
    fakeClock("Date", "setTimeout", "clearTimeout");
    try {
      fail();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(context?.widget.account.executionReady).toBe(false);
      down = false;
      await act(() => vi.advanceTimersByTimeAsync(SESSION_POLICY_RETRY_DELAY_MS));
    } finally {
      fakeClock("Date");
    }
    await waitFor(() => expect(context?.widget.account.executionReady).toBe(true));
    const reads = requestsAt("service").filter(({ path }) =>
      path.endsWith(`/wallet/apps/${APP_ID}`),
    );
    expect(reads).toHaveLength(2);
  });

  it("executes under a ready grant with one send and no window", async () => {
    await openApp("installed");
    await executed();
    expect(window.open).not.toHaveBeenCalled();
    expect(submitted()).toHaveLength(1);
  });

  it.each([
    ["refuses", "refuse", { code: "user_rejected", cause: 4001 }],
    ["closes the window", "close", { code: "user_rejected", cause: 4001 }],
    ["loses the opener", "cut", { code: "opener_lost" }],
  ] as const)("sends nothing when the wallet %s", async (_name, answer, refusal) => {
    await openApp("installed", null);
    walletWindow(answer);
    expect(await refusalOf(throughRetries(() => execute(), true))).toMatchObject({
      name: "FluentAuthError",
      ...refusal,
    });
    expect(keptGrant()).toBeNull();
    expectNoOperation();
  });

  it("sends nothing when the consent window times out", async () => {
    await openApp("installed", null);
    walletWindow("hold");
    fakeClock("Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval");
    try {
      const run = refusalOf(execute());
      await vi.advanceTimersByTimeAsync(SESSION_CONSENT_TIMEOUT_MS + 1_000);
      expect(await run).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    } finally {
      fakeClock("Date");
    }
    expectNoOperation();
  });

  it("keeps the blocked window's fallback to consent alone", async () => {
    await openApp("installed", null);
    expect(await refusalOf(execute())).toMatchObject({
      name: "FluentAuthError",
      code: "window_blocked",
    });
    walletWindow("allow");
    // Rendered in the widget's toast layer, which jsdom's closed top-layer dialog hides.
    const fallback = await screen.findByRole("button", { name: "Click to continue", hidden: true });
    act(() => fallback.click());
    await waitFor(() => expect(keptGrant()).not.toBeNull());
    await settle();
    expect(window.open).toHaveBeenCalledTimes(2);
    expectNoOperation();
  });

  it.each([
    ["a call outside the policy", [transfer(OTHER_ACCOUNT, 1n)], undefined],
    ["a batch with one call outside", [TRANSFER, DEPOSIT, transfer(OTHER_ACCOUNT, 0n)], undefined],
    ["a Review", [TRANSFER], { confirmation: "prompt" }],
  ] as Array<[string, Call[], ExecuteOptions]>)(
    "sends %s with no grant to the Wallet Review, opening no consent window",
    async (_name, calls, options) => {
      await openApp("installed", null);
      reviewWindow();
      const run = execute(calls, options);
      // Opened in the click itself, before anything is awaited.
      expect(window.open).toHaveBeenCalledTimes(1);
      await expect(run).resolves.toEqual(REVIEWED_RESULT);
      expect(reviewRequests).toEqual([reviewRequestOf(calls)]);
      expect(consentRequests).toEqual([]);
      expect(keptGrant()).toBeNull();
      expectNoOperation();
      expectOnlyReviewed();
    },
  );

  it.each([
    ["a Gas token", [TRANSFER], { gasPayment: { symbol: "BLEND" } }, "consent_required"],
    [
      "no Sponsorship",
      [TRANSFER],
      { gasPayment: { symbol: "ETH", sponsorship: "never" } },
      "consent_required",
    ],
  ] as Array<[string, Call[], ExecuteOptions, string]>)(
    "refuses %s with no grant, no window and no send",
    async (_name, calls, options, code) => {
      await openApp("installed", null);
      walletWindow("allow");
      expect(await refusalOf(execute(calls, options))).toMatchObject({
        name: "FluentAuthError",
        code,
      });
      expectNothingSent();
    },
  );

  it("shares one window between two identical operations and sends both in turn", async () => {
    await openApp("deployed", null);
    const wallet = walletWindow("hold");
    const operations = [execute([TRANSFER]), execute([TRANSFER])];
    expect(window.open).toHaveBeenCalledTimes(1);
    wallet.allow();
    const outcomes = await Promise.all(operations);
    // Either may take the lock first; each resolves with its own operation.
    expect(outcomes.map(({ userOpHash }) => userOpHash).sort()).toEqual(
      submitted().map(hashOf).sort(),
    );
    expect(submitted()).toHaveLength(2);
    expect(enables()).toHaveLength(1);
    expect(window.open).toHaveBeenCalledTimes(1);
  });

  /** Each way the context a consent was asked in stops being the current one while it is open. */
  const DURING_CONSENT: Array<[string, (view: ReturnType<typeof render>) => Promise<void> | void]> =
    [
      [
        "the account changes",
        () => storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT })),
      ],
      [
        "the session key changes",
        () => storeFromAnotherTab(() => writeCredentials({ pubkey: `0x04${"12".repeat(64)}` })),
      ],
      [
        "the App session ends",
        () => storeFromAnotherTab(() => window.localStorage.removeItem(CREDENTIALS)),
      ],
      [
        "the account leaves and comes back",
        () => {
          storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
          storeFromAnotherTab(() => writeCredentials());
        },
      ],
      [
        "the App moves to another chain",
        () => {
          world.metadata.chain_id = 1;
        },
      ],
      [
        "the policy revision changes",
        () => {
          world.metadata.policy_revision.revision = 2;
        },
      ],
      [
        "a module address changes",
        () => {
          at(world.metadata.module_manifest.modules, 0).address = OTHER_ACCOUNT;
        },
      ],
      [
        "the page moves to another App",
        async (view) => {
          const otherApp = await widgetElement(configOf({ appId: OTHER_APP_ID }));
          act(() => view.rerender(otherApp));
        },
      ],
    ];

  it.each(DURING_CONSENT)("drops the execution when %s during consent", async (_name, change) => {
    const view = await openApp("installed", null);
    const wallet = walletWindow("hold");
    const run = refusalOf(execute());
    expect(window.open).toHaveBeenCalledTimes(1);
    await change(view);
    wallet.allow();
    expect((await run).name).toBe("FluentAuthError");
    await settle();
    expectNoOperation();
  });

  it("lets a fresh execution ask again once a consent was dropped", async () => {
    await openApp("installed", null);
    const wallet = walletWindow("hold");
    const dropped = refusalOf(execute());
    storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
    storeFromAnotherTab(() => writeCredentials());
    wallet.allow();
    expect(await dropped).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
    walletWindow("allow");
    await executed();
    expect(window.open).toHaveBeenCalledTimes(2);
    expect(submitted()).toHaveLength(1);
  });

  /**
   * Changes of the App's config that move its session elsewhere. Under the opt-in `network` is
   * `"testnet"` only, and the chain and the service URL follow it: leaving them is leaving the
   * opt-in for another network's config, which the widget accepts and renders.
   */
  const CONFIG_CHANGES: Array<[string, object]> = [
    ["the wallet origin changes", { walletLoginUrl: "https://other-wallet.example/login" }],
    [
      "the network, its chain and its service change",
      { network: "mainnet", sessionKeys: false, privyClientId: "client-test" },
    ],
  ];

  it.each(CONFIG_CHANGES)("drops the execution when %s during consent", async (_name, change) => {
    const view = await openApp("installed", null);
    const wallet = walletWindow("hold");
    const run = refusalOf(execute());
    expect(window.open).toHaveBeenCalledTimes(1);
    const changed = await widgetElement(configOf(change));
    act(() => view.rerender(changed));
    wallet.allow();
    expect((await run).name).toBe("FluentAuthError");
    await settle();
    expectNoOperation();
  });

  it.each(CONFIG_CHANGES)(
    "drops a continued execution before sponsorship when %s",
    async (_name, change) => {
      const view = await openApp("installed", null);
      walletWindow("allow");
      const changed = await widgetElement(configOf(change));
      let estimatedOnce = false;
      world.onRequest = ({ method }) => {
        if (estimatedOnce || method !== "eth_estimateUserOperationGas") return;
        estimatedOnce = true;
        act(() => view.rerender(changed));
      };
      const refusal = await refusalOf(execute());
      expect(estimatedOnce, "the operation was estimated").toBe(true);
      expect(refusal.name).toBe("FluentAuthError");
      expect(sponsorRequests()).toEqual([]);
      expect(submitted()).toEqual([]);
    },
  );

  describe("when an External wallet becomes the Widget account", () => {
    /** What the External wallet's client was asked for, which no case expects. */
    let asked: string[];
    const externalWallet = (): FluentExternalWalletState => ({
      configured: true,
      connected: true,
      address: OTHER_ACCOUNT,
      chainId: CHAIN_ID,
      // Only the members the widget calls; viem's client type has many more.
      walletClient: {
        account: { address: OTHER_ACCOUNT },
        signMessage: async () => void asked.push("signMessage"),
        sendTransaction: async () => void asked.push("sendTransaction"),
      } as never,
      open: () => {},
      disconnect: () => {},
      switchChain: async () => {},
    });
    /**
     * Under the opt-in the App account takes precedence over a connected External wallet, so the
     * wallet becomes the Widget account when the App's session ends, here in another tab.
     */
    const showWallet = () => storeFromAnotherTab(() => window.localStorage.removeItem(CREDENTIALS));
    const showAppAccount = async () => {
      storeFromAnotherTab(() => writeCredentials());
      await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
      await connected();
    };

    beforeEach(() => {
      asked = [];
    });

    it("drops the execution when it happens during consent, and a fresh one executes", async () => {
      await openApp("installed", null, externalWallet());
      expect(context?.widget.account.type).toBe("smart");
      const wallet = walletWindow("hold");
      const run = refusalOf(execute());
      showWallet();
      await waitFor(() => expect(context?.widget.account.type).toBe("eoa"));
      wallet.allow();
      expect(await run).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
      await settle();
      expectNoOperation();
      expect(asked).toEqual([]);
      await showAppAccount();
      walletWindow("allow");
      await executed();
      expect(window.open).toHaveBeenCalledTimes(2);
      expect(submitted()).toHaveLength(1);
      expect(asked).toEqual([]);
    });

    it("drops a continued execution when it happens before sponsorship, and a fresh one executes", async () => {
      await openApp("installed", null, externalWallet());
      walletWindow("allow");
      let shown = false;
      world.onRequest = ({ method }) => {
        if (shown || method !== "eth_estimateUserOperationGas") return;
        shown = true;
        showWallet();
      };
      expect(await refusalOf(execute())).toMatchObject({
        name: "FluentAuthError",
        code: "consent_required",
      });
      expect(context?.widget.account.type).toBe("eoa");
      expect(sponsorRequests()).toEqual([]);
      expect(submitted()).toEqual([]);
      expect(asked).toEqual([]);
      world.onRequest = () => {};
      await showAppAccount();
      await executed();
      expect(submitted()).toHaveLength(1);
      expect(asked).toEqual([]);
    });
  });

  it.each(CHANGES)(
    "drops a continued execution before sponsorship when %s",
    async (_name, change) => {
      const view = await openApp("installed", null);
      walletWindow("allow");
      let changed = false;
      world.onRequest = ({ method }) => {
        if (changed || method !== "eth_estimateUserOperationGas") return;
        changed = true;
        change(view);
      };
      const refusal = await refusalOf(execute());
      expect(changed, "the operation was estimated").toBe(true);
      expect(refusal).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
      expect(sponsorRequests()).toEqual([]);
      expect(submitted()).toEqual([]);
    },
  );

  it.each(METADATA_CHANGES)(
    "sends a continued execution and drops the next one when %s",
    async (_name, change) => {
      await openApp("installed", null);
      walletWindow("allow");
      let changed = false;
      world.onRequest = ({ method }) => {
        if (changed || method !== "eth_estimateUserOperationGas") return;
        changed = true;
        change();
      };
      await executed();
      expect(changed, "the operation was estimated").toBe(true);
      expect(window.open).toHaveBeenCalledTimes(1);
      const refusal = await refusalOf(execute([DEPOSIT]));
      expect(refusal.name).toBe("FluentAuthError");
      expect(sponsorRequests()).toHaveLength(1);
      expect(submitted()).toHaveLength(1);
    },
  );

  it("sends the calls encoded when the operation was created", async () => {
    await openApp("installed");
    const input = { calls: [{ ...TRANSFER }] };
    const operation = widget().createBatchOp(input);
    // Both stay within the policy: only the captured calls may be sent.
    Object.assign(at(operation.encodedCalls, 0), { to: DEPOSIT.to, data: DEPOSIT.data });
    Object.assign(at(input.calls, 0), DEPOSIT);
    await expect(operation.execute()).resolves.toBeDefined();
    expect(sentCalls(at(submitted(), 0))).toEqual(asSent([TRANSFER]));
  });

  it("sends nothing for an operation the App aborted before its submission", async () => {
    await openApp("installed");
    const controller = new AbortController();
    world.onRequest = ({ method }) => {
      if (method === "eth_estimateUserOperationGas") controller.abort();
    };
    expect(await refusalOf(execute([TRANSFER], { signal: controller.signal }))).toMatchObject({
      name: "FluentAuthError",
      code: "consent_required",
    });
    expect(sponsorRequests()).toEqual([]);
    expect(submitted()).toEqual([]);
  });

  it("completes the other operation sharing a consent when one is aborted", async () => {
    await openApp("installed", null);
    const wallet = walletWindow("hold");
    const controller = new AbortController();
    const aborted = refusalOf(execute([TRANSFER], { signal: controller.signal }));
    const kept = execute([DEPOSIT]);
    controller.abort();
    wallet.allow();
    expect(await aborted).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    await expect(kept).resolves.toBeDefined();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
    expect(sentCalls(at(submitted(), 0))).toEqual(asSent([DEPOSIT]));
  });

  it("sends nothing on a reload that recovers the grant", async () => {
    world.recoverable = grantOf();
    await openApp("installed", null);
    await waitFor(() => expect(keptGrant()).not.toBeNull());
    await settle();
    expectNothingSent();
  });

  it("neither sends again nor asks again after an uncertain submission", async () => {
    await openApp("installed", null);
    walletWindow("allow");
    world.outage = ({ method }) =>
      method === "eth_getUserOperationReceipt" || method === "eth_getLogs" ? "no_response" : null;
    expect(await refusalOf(throughRetries(() => execute(), true))).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
    });
    await settle();
    expect(submitted()).toHaveLength(1);
    expect(requestsAt("bundler", "eth_sendUserOperation")).toHaveLength(1);
    expect(window.open).toHaveBeenCalledTimes(1);
  });
});

describe("a new session key for each Session grant", () => {
  const widget = () => (context as FluentWidgetRenderContext).widget;
  const currentSlot = sessionKeySlot(APP_ID, CHAIN_ID);
  const canonical = PUBKEY.toLowerCase();
  const refused = (reason: string): SponsorAnswer => ({
    body: { error: { code: -32000, message: reason } },
  });

  /** Asks for consent in the click: the window opens before anything is awaited. */
  function requestConsentInClick() {
    const consent = widget().requestConsent();
    // Observed here too, so a window that did not open fails the case on its assertion alone.
    consent.catch(() => {});
    expect(window.open).toHaveBeenCalledTimes(1);
    return consent;
  }

  it("asks consent for a new key once the kept grant has expired, and executes under it", async () => {
    await openApp("installed", endedGrant());
    walletWindow("allow");
    await expect(requestConsentInClick()).resolves.toBeUndefined();
    const requested = pubkeyOfRequest(at(consentRequests, 0));
    expect(requested).not.toBe(canonical);
    const kept = keptGrantRecord();
    expect(kept?.pubkey).toBe(requested);
    expect(credentialsPubkey()).toBe(requested);
    await settle();
    // The next execution runs under the new grant, with no other window.
    await executed();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
    expect(slice(fullNonce(at(submitted(), 0)), 1, 6)).toBe(
      `0x02${(kept?.grant.permission_id ?? "").slice(2)}`,
    );
  });

  it("asks consent for a new key when the active revision differs from the kept grant's", async () => {
    world.metadata.policy_revision.revision = 2;
    await openApp("installed");
    walletWindow("allow", { ...grantOf(), revision: 2 } as SessionGrant);
    await expect(requestConsentInClick()).resolves.toBeUndefined();
    const requested = pubkeyOfRequest(at(consentRequests, 0));
    expect(requested).not.toBe(canonical);
    expect(keptGrantRecord()?.grant.revision).toBe(2);
    expect(keptGrantRecord()?.pubkey).toBe(requested);
  });

  it("keeps the newer active revision when an older operation's metadata answers last", async () => {
    await openApp("installed");
    let answerFirst = () => {};
    const first = new Promise<void>((done) => {
      answerFirst = done;
    });
    let held = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN);
      if (held || !url.pathname.endsWith(`/wallet/apps/${APP_ID}`)) return fakeFetch(input, init);
      held = true;
      // Answered with the revision of the moment it was asked, delivered once released.
      const response = await fakeFetch(input, init);
      await first;
      return response;
    });
    const older = refusalOf(execute());
    await waitFor(() => expect(held).toBe(true));
    world.metadata.policy_revision.revision = 2;
    expect(await refusalOf(execute())).toMatchObject({ code: "consent_required" });
    answerFirst();
    await older;
    await settle();
    // Revision 2 is still the active one, so the kept revision-1 grant asks for consent.
    walletWindow("refuse");
    const next = refusalOf(execute());
    expect(window.open).toHaveBeenCalledTimes(1);
    await next;
  });

  it.each(["grant_ended", "grant_absent", "revision_invalid"])(
    "asks consent for a new key after an execution refused with %s",
    async (reason) => {
      await openApp("installed");
      world.sponsorship = [refused(reason)];
      expect(await refusalOf(execute())).toMatchObject({ code: "consent_required" });
      // The refusal forgot the kept grant.
      expect(keptGrantRecord()).toBeNull();
      walletWindow("allow");
      await expect(requestConsentInClick()).resolves.toBeUndefined();
      const requested = pubkeyOfRequest(at(consentRequests, 0));
      expect(requested).not.toBe(canonical);
      expect(keptGrantRecord()?.pubkey).toBe(requested);
    },
  );

  it("keeps the new key in the stored session when an Auth token renewal answers after the rotation", async () => {
    await openApp("installed", endedGrant());
    writeCredentials({ token: EXPIRED_TOKEN });
    // The renewal is answered only once the consent has moved the session to its new key.
    let answer = () => {};
    const answered = new Promise<void>((done) => {
      answer = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/auth/refresh")) await answered;
      return fakeFetch(input, init);
    });
    const renewal = (context as FluentWidgetRenderContext).getAuthToken();
    walletWindow("allow");
    const consent = requestConsentInClick();
    await waitFor(() => expect(credentialsPubkey()).not.toBe(canonical));
    const requested = pubkeyOfRequest(at(consentRequests, 0));
    answer();
    await expect(renewal).resolves.toBe(RENEWED_TOKEN);
    await expect(consent).resolves.toBeUndefined();
    expect(credentialsPubkey()).toBe(requested);
    expect(currentKeyPubkey()).toBe(requested);
    expect(keptGrantRecord()?.pubkey).toBe(requested);
  });

  it("commits an Auth token renewal only under the session key lock another tab's rotation holds", async () => {
    await openApp("installed");
    writeCredentials({ token: EXPIRED_TOKEN });
    let answer = () => {};
    const answered = new Promise<void>((done) => {
      answer = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/auth/refresh")) await answered;
      return fakeFetch(input, init);
    });
    const stored = () =>
      JSON.parse(window.localStorage.getItem(CREDENTIALS) ?? "{}") as Record<string, unknown>;
    const lock = `fluent:session-key:${APP_ID}:${CHAIN_ID}`;
    const locks = vi.spyOn(navigator.locks, "request");
    const rotated = `0x04${"34".repeat(64)}`;
    const renewal = (context as FluentWidgetRenderContext).getAuthToken();
    // Another tab rotates the session key while the renewal is out, holding the lock every tab
    // shares; its write reads the stored session and changes only the key.
    await navigator.locks.request(lock, async () => {
      answer();
      await waitFor(() =>
        expect(
          locks.mock.calls.filter(([name]) => name === lock).length > 1 ||
            stored().token !== EXPIRED_TOKEN,
        ).toBe(true),
      );
      expect(stored().token, "the renewal committed beside the rotation").toBe(EXPIRED_TOKEN);
      window.localStorage.setItem(CREDENTIALS, JSON.stringify({ ...stored(), pubkey: rotated }));
    });
    await expect(renewal).resolves.toBe(RENEWED_TOKEN);
    expect(stored()).toMatchObject({
      token: RENEWED_TOKEN,
      refreshToken: "refresh-2",
      pubkey: rotated,
    });
  });

  it("deletes the old key once the new grant is stored", async () => {
    await openApp("installed", endedGrant());
    walletWindow("allow");
    await expect(requestConsentInClick()).resolves.toBeUndefined();
    const requested = pubkeyOfRequest(at(consentRequests, 0));
    expect(requested).not.toBe(canonical);
    expect(keptGrantRecord()?.pubkey).toBe(requested);
    // Only the new key is left: the old one is gone and no pending key stays behind.
    expect([...keys.keys()]).toEqual([currentSlot]);
    expect(currentKeyPubkey()).toBe(requested);
    for (const record of keys.values()) {
      expect((record as { pubkey: string }).pubkey.toLowerCase()).not.toBe(canonical);
    }
  });

  it.each([
    ["refuses", "refuse"],
    ["closes the window", "close"],
  ] as const)(
    "discards the new key and keeps the stored key and grant when the person %s",
    async (_name, answer) => {
      await openApp("installed", endedGrant());
      const grantBefore = window.localStorage.getItem(GRANT_RECORD);
      const credentialsBefore = window.localStorage.getItem(CREDENTIALS);
      walletWindow(answer);
      expect(await refusalOf(throughRetries(() => requestConsentInClick(), true))).toMatchObject({
        name: "FluentAuthError",
        code: "user_rejected",
        cause: 4001,
      });
      const requested = pubkeyOfRequest(at(consentRequests, 0));
      expect(requested).not.toBe(canonical);
      // The new key is removed once the window settles; the old key and grant stay as they were.
      await waitFor(() => expect([...keys.keys()]).toEqual([currentSlot]));
      expect(currentKeyPubkey()).toBe(canonical);
      expect(window.localStorage.getItem(GRANT_RECORD)).toBe(grantBefore);
      expect(window.localStorage.getItem(CREDENTIALS)).toBe(credentialsBefore);
    },
  );

  it("lets a caller that comes while the new key is adopted join the same consent", async () => {
    await openApp("installed", endedGrant());
    walletWindow("allow");
    const lock = `fluent:session-key:${APP_ID}:${CHAIN_ID}`;
    const locks = vi.spyOn(navigator.locks, "request");
    const settled: string[] = [];
    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    // Held as another tab's key write holds it: the adoption of the granted key waits behind it.
    await navigator.locks.request(lock, async () => {
      first = requestConsentInClick();
      await waitFor(() =>
        expect(locks.mock.calls.filter(([name]) => name === lock).length).toBe(2),
      );
      second = widget().requestConsent();
      second.then(
        () => settled.push("resolved"),
        (error: unknown) => settled.push(String((error as { code?: string }).code)),
      );
      await settle();
      expect(settled, "the second caller waits for the consent being adopted").toEqual([]);
    });
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(keptGrantRecord()?.pubkey).toBe(pubkeyOfRequest(at(consentRequests, 0)));
  });

  it("keeps the new key's grant when a recovery for the old key ends during the rotation", async () => {
    world.recoverable = grantOf();
    let answer = () => {};
    const answered = new Promise<void>((done) => {
      answer = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/me/grant")) await answered;
      return fakeFetch(input, init);
    });
    await openApp("installed", null);
    const lock = `fluent:session-key:${APP_ID}:${CHAIN_ID}`;
    const locks = vi.spyOn(navigator.locks, "request");
    const rotated = `0x04${"34".repeat(64)}`;
    // A consent rotates the key under the lock while the recovery for the old key is answered.
    await navigator.locks.request(lock, async () => {
      answer();
      await waitFor(() =>
        expect(locks.mock.calls.filter(([name]) => name === lock).length).toBe(2),
      );
      window.localStorage.setItem(
        GRANT_RECORD,
        JSON.stringify({ chainId: CHAIN_ID, pubkey: rotated, grant: grantOf() }),
      );
      window.localStorage.setItem(
        CREDENTIALS,
        JSON.stringify({
          ...JSON.parse(window.localStorage.getItem(CREDENTIALS) ?? "{}"),
          pubkey: rotated,
        }),
      );
    });
    await settle();
    expect(keptGrantRecord()?.pubkey).toBe(rotated);
  });
});

describe("consent offered after a Wallet login", () => {
  const TITLE = "Choose what this App can do without asking";
  const DESCRIPTION =
    "Pick the permissions in your wallet. Anything you leave out asks you each time.";
  const BUTTON = "Choose permissions";
  // Rendered in the widget's toast layer, which jsdom's closed top-layer dialog hides.
  const notices = () => screen.queryAllByRole("button", { name: BUTTON, hidden: true });
  const notice = () => screen.findByRole("button", { name: BUTTON, hidden: true });
  const optedIn = (change: object = {}) => configOf({ consentAtLogin: true, ...change });

  /** Puts a Wallet login callback in the URL whose attempt holds the canonical session key. */
  async function returnFromLogin() {
    const { url, attemptId } = await prepareWalletLogin({
      appId: APP_ID,
      method: "email",
      redirectUri: `${ORIGIN}/`,
      walletLoginUrl: `${WALLET_ORIGIN}/login`,
      sessionEnd: null,
    });
    keys.set(sessionKeySlot(APP_ID, CHAIN_ID, attemptId), await sessionKeyRecord());
    const state = new URL(url).searchParams.get("state");
    window.history.replaceState(null, "", `/?code=${attemptId}&state=${state}`);
  }

  /** The session a page load restores: the canonical key and the App account. */
  async function storeSession() {
    keys.set(sessionKeySlot(APP_ID, CHAIN_ID), await sessionKeyRecord(ACCOUNT));
    writeCredentials();
  }

  /** Whether the login code's redemption has left the browser, answered or not. */
  const redeeming = () =>
    vi
      .mocked(fetch)
      .mock.calls.some(([input]) =>
        String(input instanceof Request ? input.url : input).includes("/auth/token"),
      );

  /** Holds every service answer whose path ends with `path` until the returned call. */
  function hold(path: string) {
    let release = () => {};
    const released = new Promise<void>((done) => {
      release = done;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, ORIGIN).pathname.endsWith(path)) await released;
      return fakeFetch(input, init);
    });
    return release;
  }

  it("shows one notice once the App's rules are read, also when they arrive after the login", async () => {
    await returnFromLogin();
    const release = hold(`/wallet/apps/${APP_ID}`);
    render(await widgetElement(optedIn()));
    await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
    await settle();
    expect(notices()).toEqual([]);
    release();
    await notice();
    expect(screen.getByText(TITLE)).toBeDefined();
    expect(screen.getByText(DESCRIPTION)).toBeDefined();
    await settle();
    expect(notices()).toHaveLength(1);
  });

  it("opens the consent window inside the notice's click and keeps the grant", async () => {
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    const button = await notice();
    walletWindow("allow");
    act(() => {
      button.click();
      // Opened in the click itself, before anything is awaited.
      expect(window.open).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => expect(keptGrantRecord()).not.toBeNull());
    await waitFor(() => expect(notices()).toEqual([]));
    expect(context?.widget.account.address).toBe(ACCOUNT);
    // The grant it kept runs a covered operation without another window.
    await executed();
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
  });

  it.each([
    ["unset", {}],
    ["false", { consentAtLogin: false }],
  ])("shows no notice after a Wallet login with consentAtLogin %s", async (_name, change) => {
    await returnFromLogin();
    render(await widgetElement(configOf(change)));
    await connected();
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice for a restored session", async () => {
    await storeSession();
    render(await widgetElement(optedIn()));
    await connected();
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice for a callback that came back after its attempt expired", async () => {
    await storeSession();
    await returnFromLogin();
    vi.setSystemTime(NOW_MS + FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS + 1_000);
    render(await widgetElement(optedIn()));
    await connected();
    await screen.findByText("Your login took too long. Log in again to continue.");
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice when the login cannot be completed", async () => {
    await storeSession();
    await returnFromLogin();
    world.outage = ({ path }) => (path.endsWith("/auth/token") ? "no_response" : null);
    render(await widgetElement(optedIn()));
    await connected();
    await settle();
    expect(requestsAt("service").some(({ path }) => path.endsWith("/auth/token"))).toBe(true);
    expect(notices()).toEqual([]);
  });

  it("shows no notice for a login completed after the widget unmounted", async () => {
    await returnFromLogin();
    const release = hold("/auth/token");
    const view = render(await widgetElement(optedIn()));
    await waitFor(() => expect(redeeming()).toBe(true));
    view.unmount();
    release();
    await waitFor(() => expect(window.localStorage.getItem(CREDENTIALS)).not.toBeNull());
    render(await widgetElement(optedIn()));
    await connected();
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice for a login completed after the App changed", async () => {
    await returnFromLogin();
    const release = hold("/auth/token");
    const view = render(await widgetElement(optedIn()));
    await waitFor(() => expect(redeeming()).toBe(true));
    view.rerender(await widgetElement(optedIn({ appId: OTHER_APP_ID })));
    release();
    await waitFor(() => expect(window.localStorage.getItem(CREDENTIALS)).not.toBeNull());
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice for a login completed while the App was away and back", async () => {
    await returnFromLogin();
    const release = hold("/auth/token");
    const view = render(await widgetElement(optedIn()));
    await waitFor(() => expect(redeeming()).toBe(true));
    view.rerender(await widgetElement(optedIn({ appId: OTHER_APP_ID })));
    await settle();
    view.rerender(await widgetElement(optedIn()));
    release();
    await connected();
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows no notice when another account replaces the session the login opened", async () => {
    await storeSession();
    await returnFromLogin();
    // The login revokes the session it replaced after it opened its own.
    const release = hold("/auth/revoke");
    render(await widgetElement(optedIn()));
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([input]) =>
            String(input instanceof Request ? input.url : input).includes("/auth/revoke"),
          ),
      ).toBe(true),
    );
    storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
    release();
    await waitFor(() => expect(context?.widget.account.address).toBe(OTHER_ACCOUNT));
    await settle();
    await settle();
    expect(notices()).toEqual([]);
  });

  it("shows the notice under strict mode when the login completes after the session restored", async () => {
    await storeSession();
    await returnFromLogin();
    // The first run of the effect still waits on the revoke of the session the login replaced.
    const release = hold("/auth/revoke");
    render(<StrictMode>{await widgetElement(optedIn())}</StrictMode>);
    await connected();
    await settle();
    expect(notices()).toEqual([]);
    release();
    await notice();
    expect(notices()).toHaveLength(1);
  });

  it("shows the notice under strict mode, which runs the login's effect twice", async () => {
    await returnFromLogin();
    render(<StrictMode>{await widgetElement(optedIn())}</StrictMode>);
    await notice();
    expect(notices()).toHaveLength(1);
  });

  it("shows no notice when another account takes the session before the rules are read", async () => {
    await returnFromLogin();
    const release = hold(`/wallet/apps/${APP_ID}`);
    render(await widgetElement(optedIn()));
    await waitFor(() => expect(context?.widget.account.address).toBe(ACCOUNT));
    storeFromAnotherTab(() => writeCredentials({ account: OTHER_ACCOUNT }));
    await waitFor(() => expect(context?.widget.account.address).toBe(OTHER_ACCOUNT));
    release();
    await settle();
    await settle();
    expect(notices()).toEqual([]);
  });

  it.each([
    ["expired", () => storeSessionGrant(endedGrant())],
    [
      "of an older revision than the active one",
      () => {
        storeSessionGrant(grantOf());
        world.metadata.policy_revision.revision = 2;
      },
    ],
  ])("shows the notice when the previous key held a grant %s", async (_name, previous) => {
    await storeSession();
    previous();
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    expect(notices()).toHaveLength(1);
  });

  it("closes the notice when consent keeps a grant for a new key", async () => {
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    walletWindow("allow");
    await executed();
    expect(currentKeyPubkey()).not.toBe(PUBKEY.toLowerCase());
    await waitFor(() => expect(notices()).toEqual([]));
  });

  it("closes the notice when grant recovery keeps a grant for the session's key", async () => {
    world.recoverable = grantOf();
    const release = hold("/me/grant");
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    release();
    await waitFor(() => expect(keptGrantRecord()).not.toBeNull());
    await waitFor(() => expect(notices()).toEqual([]));
    expect(credentialsPubkey()).toBe(PUBKEY.toLowerCase());
  });

  it("closes the notice when another tab keeps a grant for the session's key", async () => {
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    // This page's own recovery found no grant at the service.
    await settle();
    expect(keptGrantRecord()).toBeNull();
    act(() => {
      window.localStorage.setItem(
        GRANT_RECORD,
        JSON.stringify({ chainId: CHAIN_ID, pubkey: PUBKEY.toLowerCase(), grant: grantOf() }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key: GRANT_RECORD }));
    });
    await waitFor(() => expect(notices()).toEqual([]));
    expect(credentialsPubkey()).toBe(PUBKEY.toLowerCase());
  });

  it("closes the notice when another instance on the page keeps a grant for the session's key", async () => {
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    await settle();
    expect(keptGrantRecord()).toBeNull();
    // The widget's own module instance, which another widget on the page shares.
    const { storeSessionGrant: storeOnPage } = await import("../core/sessionGrant");
    act(() => {
      storeOnPage(grantOf());
    });
    await waitFor(() => expect(notices()).toEqual([]));
    expect(credentialsPubkey()).toBe(PUBKEY.toLowerCase());
  });

  it("closes the notice when the App turns consentAtLogin off, keeping the session", async () => {
    await returnFromLogin();
    const view = render(await widgetElement(optedIn()));
    await notice();
    view.rerender(await widgetElement(configOf({ consentAtLogin: false })));
    await waitFor(() => expect(notices()).toEqual([]));
    expect(context?.widget.account.address).toBe(ACCOUNT);
    expect(window.open).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["the session ends", () => window.localStorage.removeItem(CREDENTIALS)],
    ["the consent scope changes", () => writeCredentials({ account: OTHER_ACCOUNT })],
  ])("closes the notice when %s", async (_name, change) => {
    await returnFromLogin();
    render(await widgetElement(optedIn()));
    await notice();
    storeFromAnotherTab(change);
    await waitFor(() => expect(notices()).toEqual([]));
  });

  it("closes the notice when the widget unmounts", async () => {
    // Imported as the widget is: an earlier case may have reset the module registry.
    const { toast } = await import("../components/ui/toast");
    const add = vi.spyOn(toast, "add");
    const close = vi.spyOn(toast, "close");
    await returnFromLogin();
    const view = render(await widgetElement(optedIn()));
    await notice();
    const index = add.mock.calls.findIndex(([options]) => options.title === TITLE);
    const shown = add.mock.results[index]?.value as string;
    expect(close).not.toHaveBeenCalledWith(shown);
    view.unmount();
    expect(close).toHaveBeenCalledWith(shown);
  });

  it.each(["refuse", "close"] as const)(
    "closes the notice and keeps the session signed in when the wallet's window answers %s",
    async (answer) => {
      await returnFromLogin();
      render(await widgetElement(optedIn()));
      const button = await notice();
      walletWindow(answer);
      act(() => button.click());
      await waitFor(() => expect(consentRequests).toHaveLength(1));
      // A closed window is noticed on the consent window's own poll.
      await waitFor(() => expect(notices()).toEqual([]));
      await settle();
      expect(keptGrantRecord()).toBeNull();
      expect(context?.widget.account.address).toBe(ACCOUNT);
      expect(window.localStorage.getItem(CREDENTIALS)).not.toBeNull();
    },
  );
});

describe("the confirmation mode of an App account operation", () => {
  it.each([
    ["an unknown string", "always"],
    ["null", null],
  ])(
    "sends a covered call with %s as its confirmation to the Wallet Review",
    async (_name, confirmation) => {
      await openApp("installed");
      reviewWindow();
      const options = { confirmation } as unknown as ExecuteOptions;
      await expect(execute([TRANSFER], options)).resolves.toEqual(REVIEWED_RESULT);
      expect(reviewRequests).toEqual([reviewRequestOf([TRANSFER])]);
      expectOnlyReviewed();
    },
  );
});

describe("a Session grant of some of the revision's permission groups", () => {
  const SEND = { ...at(POLICY.rules, 0), group: "send" };
  const STAKE = { ...at(POLICY.rules, 1), group: "stake" };
  /** A rule of the group the person leaves out: sending stBLEND to the account itself. */
  const VOTE = { ...at(POLICY.rules, 0), target: ST_BLEND, group: "vote" };
  const UNCHOSEN = [
    {
      to: ST_BLEND,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [ACCOUNT, 0n] }),
    },
  ] as const;

  /** The canonical grant holding the `send` and `stake` groups, of a revision of three. */
  function twoOfThree(): SessionGrant {
    const grant = grantOf();
    return { ...grant, policy: { ...grant.policy, rules: [SEND, STAKE] } } as SessionGrant;
  }

  beforeEach(() => {
    Object.assign(world.metadata.policy_revision, {
      rules: [SEND, STAKE, VOTE],
      groups: ["send", "stake", "vote"].map((id) => ({ id, title: id, description: id })),
    });
  });

  it("executes a call of a chosen group under the grant the consent window returned", async () => {
    await openApp("installed", null);
    walletWindow("allow", twoOfThree());
    await expect(
      (context as FluentWidgetRenderContext).widget.requestConsent(),
    ).resolves.toBeUndefined();
    expect(keptGrantRecord()?.grant.policy.rules).toEqual([SEND, STAKE]);
    await executed([DEPOSIT]);
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(submitted()).toHaveLength(1);
    expect(sessionSignatures).toBe(1);
  });

  it("executes a call of a chosen group under a recovered grant, with no window", async () => {
    world.recoverable = twoOfThree();
    await openApp("installed", null);
    await waitFor(() => expect(keptGrantRecord()).not.toBeNull());
    await settle();
    await executed([TRANSFER]);
    expect(submitted()).toHaveLength(1);
    expectNoFallback();
  });

  it("sends a call of the unchosen group to the Wallet Review", async () => {
    await openApp("installed", twoOfThree());
    reviewWindow();
    await expect(execute(UNCHOSEN)).resolves.toEqual(REVIEWED_RESULT);
    expect(reviewRequests).toEqual([reviewRequestOf(UNCHOSEN)]);
    expectOnlyReviewed();
  });
});

describe("the App's metadata during a session key operation", () => {
  const metadataReads = (requests: readonly Sent[]) =>
    requests.filter(({ path }) => path.endsWith(`/wallet/apps/${APP_ID}`)).length;
  /** The App's metadata reads from the next request on to the submission of an operation. */
  function readsUntilSent() {
    const from = world.requests.length;
    return () => {
      const sent = world.requests.findIndex(
        (request, index) => index >= from && request.method === "eth_sendUserOperation",
      );
      expect(sent).toBeGreaterThan(-1);
      return metadataReads(world.requests.slice(from, sent));
    };
  }

  it("reads the App's metadata once for an operation", async () => {
    await openApp("installed");
    const reads = readsUntilSent();
    await executed();
    expect(reads()).toBe(1);
  });

  it("reads the App's metadata once for an operation whose estimate is asked again twice", async () => {
    await openApp("installed");
    world.sponsorship = [
      { body: { error: { code: -32000, message: "call gas estimate unavailable" } } },
      { body: { error: { code: -32000, message: "call gas estimate unavailable" } } },
    ];
    const reads = readsUntilSent();
    await throughRetries(() => executed());
    expect(sponsorRequests()).toHaveLength(3);
    expect(reads()).toBe(1);
  });

  it("reads the App's metadata again for the next operation", async () => {
    await openApp("installed");
    const first = readsUntilSent();
    await executed();
    expect(first()).toBe(1);
    const second = readsUntilSent();
    await executed([DEPOSIT]);
    expect(second()).toBe(1);
  });

  it("keeps the revision a later operation read while an earlier one asks again", async () => {
    await openApp("installed");
    world.sponsorship = [
      { body: { error: { code: -32000, message: "call gas estimate unavailable" } } },
    ];
    let next: Promise<Refusal> | undefined;
    world.onRequest = ({ endpoint }) => {
      if (next || endpoint !== "sponsorship") return;
      // The App activates revision 2 while the first operation waits to ask again.
      world.metadata.policy_revision.revision = 2;
      next = refusalOf(execute([DEPOSIT]));
    };
    await throughRetries(() => executed());
    expect(await next).toMatchObject({ name: "FluentAuthError", code: "consent_required" });
    expect(submitted()).toHaveLength(1);
    // The grant is of revision 1, so the next covered call asks for consent to revision 2.
    walletWindow("refuse");
    await refusalOf(execute());
    expect(window.open).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the failed retry answers first", ["retry", "operation"]],
    ["the operation's read answers first", ["operation", "retry"]],
  ] as const)(
    "publishes the revision an operation read while a retry fails, when %s",
    async (_, order) => {
      // Each read of the App's metadata is answered as it was asked, once the case releases it.
      const reads: Array<(ok: boolean) => void> = [];
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN);
        if (!url.pathname.endsWith(`/wallet/apps/${APP_ID}`)) return fakeFetch(input, init);
        const response = await fakeFetch(input, init);
        const ok = await new Promise<boolean>((answer) => reads.push(answer));
        if (!ok) throw new TypeError("Failed to fetch");
        return response;
      });
      await openApp("installed");
      // The App activates revision 2 before the operation reads its metadata.
      world.metadata.policy_revision.revision = 2;
      const operation = refusalOf(execute());
      await waitFor(() => expect(reads).toHaveLength(2));
      // The first read fails once the clock is fake, so its retry starts after the operation's.
      fakeClock("Date", "setTimeout", "clearTimeout");
      try {
        reads[0]?.(false);
        await act(() => vi.advanceTimersByTimeAsync(0));
        await act(() => vi.advanceTimersByTimeAsync(SESSION_POLICY_RETRY_DELAY_MS));
      } finally {
        fakeClock("Date");
      }
      await waitFor(() => expect(reads).toHaveLength(3));
      for (const read of order) {
        (read === "operation" ? reads[1] : reads[2])?.(read === "operation");
        await settle();
      }
      expect(await operation).toMatchObject({ code: "consent_required" });
      await settle();
      // Revision 2 is the active one, so the kept revision-1 grant asks for consent.
      walletWindow("refuse");
      const next = refusalOf(execute());
      await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1));
      await next;
    },
  );

  it("rejects an operation whose metadata read fails, asking no Sponsorship", async () => {
    await openApp("installed");
    world.outage = (request) =>
      request.path.endsWith(`/wallet/apps/${APP_ID}`) ? "no_response" : null;
    const refusal = await refusalOf(execute());
    expect(refusal).toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      message: "The App's configuration could not be read.",
    });
    expect(sponsorRequests()).toEqual([]);
    expectNothingSent();
  });
});
