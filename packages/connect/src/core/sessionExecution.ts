import { WEBAUTHN_SIGNER_CONTRACT_V0_0_4 } from "@zerodev/permissions";
import { encodeCallDataEpV07, getEncodedPluginsData, KernelV3AccountAbi } from "@zerodev/sdk";
import {
  type Address,
  BaseError,
  type Chain,
  concat,
  createPublicClient,
  type Hash,
  type Hex,
  hexToBigInt,
  isHex,
  numberToHex,
  pad,
  type PublicClient,
  RpcRequestError,
  slice,
} from "viem";
import {
  type BundlerClient,
  createBundlerClient,
  entryPoint07Abi,
  entryPoint07Address,
  formatUserOperationRequest,
  getUserOperationHash,
  type UserOperation,
  WaitForUserOperationReceiptTimeoutError,
} from "viem/account-abstraction";

import { FluentAuthError, isSlowEstimateRefusal, readSessionRefusal } from "./authToken";
import {
  readStoredValue,
  removeStoredValue,
  resolveLocalStorage,
  writeStoredValue,
} from "./browserStorage";
import { debugWarn } from "./debugLogger";
import { createFluentBundlerTransport, createFluentRpcTransport } from "./rpc";
import { requireWebLocks } from "./sessionCredentials";
import {
  exceedsSessionGasCeiling,
  readSessionGasLimits,
  sessionGasCeiling,
} from "./sessionExecutionGas";
import { readSessionGrant } from "./sessionGrant";
import { forgetKnownSessionGrant } from "./sessionGrantCleanup";
import { buildSessionPermission, type SessionGrant, sessionRulesCover } from "./sessionGrantPolicy";
import type { FluentSessionKey } from "./sessionKeyStore";
import { SESSION_SIGNATURE_STUB, signSessionUserOperation } from "./sessionUserOperation";
import { quoteFluentChainFees } from "./userOperationFees";
import {
  readFluentInclusionAnchor,
  waitForFluentUserOperationReceipt,
} from "./userOperationReceipt";
import {
  createFluentZeroDevRpcUrl,
  requestSessionSponsorship,
  SESSION_PAYMASTER_DATA_STUB,
  type SessionSponsorship,
} from "./zerodevPaymaster";

/** Where a session key operation runs. */
export type SessionExecutionEnvironment = { chain: Chain; sponsorshipUrl: string };

/** What the App's session holds at one moment: all an operation may act with. */
export type SessionExecutionContext = {
  grant: SessionGrant;
  key: FluentSessionKey;
  /** The App account's Auth token. */
  authToken: string;
  /** The gas ceiling the grant's revision sets for an operation that uses the installed permission. */
  operationGasCeiling: bigint;
};

/** A call of the App, encoded. */
export type SessionCall = { to: Address; value: bigint; data: Hex };

/**
 * How long after its approval an operation may still be included: the 120 seconds the service
 * signs it for, and 30 for the bundler and the chain to show it. Measured on this client alone.
 */
const INCLUSION_WINDOW_MS = 150_000;
/** How often `reconcile` asks the bundler for the receipt of the last operation sent. */
const RECEIPT_POLL_MS = 1_000;
/** A slow estimate of the service is worth asking again, this many times, this far apart. */
const ESTIMATE_RETRIES = 2;
const ESTIMATE_RETRY_DELAY_MS = 500;

/**
 * Whether the bundler rejected the operation before it took it: ERC-7769's validation codes, and
 * ZeroDev's -32508. Any other error, "Already known" under -32602 included, may hide one it holds.
 */
const rejectedByValidation = (error: unknown) =>
  error instanceof RpcRequestError && error.code >= -32508 && error.code <= -32500;

/**
 * An `out_of_policy` refusal of the session key alone: a call outside the Session grant, or gas
 * above the session ceiling, whether the SDK found it or the service refused it with
 * `session_gas_limit_exceeded`. The wallet's Review can still send such an operation, unlike one
 * the App's Sponsorship rules refused, which reaches the App as a plain `FluentAuthError`.
 */
export class OutsideSessionError extends FluentAuthError {
  constructor(message: string) {
    super("out_of_policy", message);
  }
}

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const requestFailed = (message: string) => new FluentAuthError("request_failed", message);
const storageRefused = () =>
  new FluentAuthError(
    "unsupported_host",
    "This browser cannot keep the record of an operation: localStorage refuses the write.",
  );

/**
 * What the browser remembers of the operations of one permission: the two bytes of the nonce key
 * the App may choose, and the last operation handed to the bundler.
 */
type OperationRecord = {
  permissionId: Hex;
  nonceKey: number;
  sent?: { hash: Hash; nonce: Hex; deadline: number };
};

/**
 * Prefix of the key an App account's `OperationRecord` is kept under, followed by
 * `<appId>:<account, lowercase>:<chainId>`. It outlives a reload, so that a page never sends a
 * second Enable while the first may still be included, nor reuses a nonce the service ended.
 */
const SESSION_OPERATION_STORAGE_PREFIX = "fluent:session-operation:v1";

const recordKey = (appId: string, account: string, chainId: number) =>
  `${SESSION_OPERATION_STORAGE_PREFIX}:${appId}:${account.toLowerCase()}:${chainId}`;

/** Removes what the browser remembers of the App account's operations; best effort. */
export function forgetSessionOperations(appId: string, account: string, chainId: number): void {
  removeStoredValue(resolveLocalStorage(), recordKey(appId, account, chainId));
}

/** Returns the record of the permission, a fresh one when none of it is stored or it reads wrong. */
function readRecord(key: string, permissionId: Hex): OperationRecord {
  const fresh: OperationRecord = { permissionId, nonceKey: 0 };
  try {
    const stored = JSON.parse(
      readStoredValue(resolveLocalStorage(), key) ?? "null",
    ) as Partial<OperationRecord> | null;
    if (stored?.permissionId !== permissionId || !Number.isInteger(stored.nonceKey)) return fresh;
    const nonceKey = Number(stored.nonceKey) & 0xffff;
    const { sent } = stored;
    return sent && isHex(sent.hash) && isHex(sent.nonce) && Number.isFinite(sent.deadline)
      ? { permissionId, nonceKey, sent }
      : { permissionId, nonceKey };
  } catch {
    return fresh;
  }
}

const writeRecord = (key: string, record: OperationRecord) =>
  writeStoredValue(resolveLocalStorage(), key, JSON.stringify(record));

/**
 * Sends `calls` from the App account as one operation signed by its session key under its Session
 * grant and paid by the App's Sponsorship, and resolves once the operation is included.
 *
 * `current` returns what the App's session holds now, and rejects once the session, the account,
 * the key, the grant or the App's configuration is no longer the one the operation started with.
 * It is asked again before each step that cannot be taken back: every Sponsorship request, the
 * signature and the submission. Operations of one permission are sent one after another across the
 * App's tabs, and the next one waits for the inclusion of the last, since two must not both enable
 * the permission.
 *
 * @throws `FluentAuthError` with `code` `out_of_policy` when a call is outside the Session grant
 * or the operation's gas is above the ceiling, both as an `OutsideSessionError`, `consent_required` when the context changed,
 * `request_failed` when the chain, the bundler or the service did not answer or refused a request,
 * and when the included operation reverted on the chain, with `cause` `{ transactionHash }`,
 * `unsupported_host` when the browser has no Web Locks or cannot keep the record of the operation,
 * and the codes of `toSessionSponsorshipError`.
 */
export async function executeSessionCalls(params: {
  calls: readonly SessionCall[];
  current: () => Promise<SessionExecutionContext>;
  environment: SessionExecutionEnvironment;
}) {
  const { calls, current, environment } = params;
  const { chain } = environment;
  const { grant } = await current();
  if (!sessionRulesCover(grant.policy.rules, grant.account, calls)) {
    throw new OutsideSessionError(
      "A call of the operation is outside the Session grant of the App account.",
    );
  }
  const chainClient = createPublicClient({ chain, transport: createFluentRpcTransport(chain) });
  const bundler = createBundlerClient({
    chain,
    transport: createFluentBundlerTransport(createFluentZeroDevRpcUrl({ chainId: chain.id })),
    pollingInterval: RECEIPT_POLL_MS,
  });
  const submission = {
    calls,
    environment,
    chainClient,
    bundler,
    current: async () => {
      const now = await current();
      if (!sameHex(now.grant.permission_id, grant.permission_id)) {
        throw new FluentAuthError(
          "consent_required",
          "The Session grant of the operation changed.",
        );
      }
      return now;
    },
  };
  const key = recordKey(grant.app_id, grant.account, grant.chain_id);
  let hash: Hash | undefined;
  let receipt: Awaited<ReturnType<BundlerClient["waitForUserOperationReceipt"]>>;
  try {
    // Held until the submission only: the next operation reads the record and waits by itself.
    const sent = await (requireWebLocks().request(`${key}:${grant.permission_id}`, () =>
      submit(key, submission),
    ) as unknown as Promise<Submitted>);
    hash = sent.hash;
    // The EntryPoint's event on the chain's own RPC, and the bundler when the chain cannot be read.
    receipt = await waitForFluentUserOperationReceipt({
      bundlerClient: bundler,
      chainClient,
      hash,
      entryPoint: entryPoint07Address,
      anchorBlockNumber: sent.anchorBlockNumber,
      receiptSource: "chain",
    });
  } catch (error) {
    if (error instanceof FluentAuthError) throw error;
    // The failure's own text names the bundler's URL and repeats the operation; neither is told.
    debugWarn("[fluent widget] a session key operation failed", (error as Error | null)?.name);
    throw requestFailed(
      hash
        ? `User operation ${hash} was sent, and whether the chain included it is not known.`
        : "The chain or the bundler did not answer, or refused the operation of the App account.",
    );
  }
  const { transactionHash } = receipt.receipt;
  if (!receipt.success) {
    // The bundler's `reason` is a provider's own text; the transaction says the same on the chain.
    const reverted = requestFailed(
      `User operation ${hash} reverted on the chain: none of its calls took effect.`,
    );
    reverted.cause = { transactionHash };
    throw reverted;
  }
  return {
    hash: transactionHash,
    hashes: [transactionHash],
    receipt: receipt.receipt,
    userOpHash: hash,
    atomic: true,
    sponsored: true,
    paymaster: receipt.paymaster,
  };
}

type Submission = {
  calls: readonly SessionCall[];
  current: () => Promise<SessionExecutionContext>;
  environment: SessionExecutionEnvironment;
  chainClient: PublicClient;
  bundler: BundlerClient;
};

/** A sent operation, and the block its inclusion is looked for from, absent when unreadable. */
type Submitted = { hash: Hash; deadline: number; anchorBlockNumber: bigint | undefined };

/**
 * Returns a function that returns what `promise` resolved with or throws what it rejected with:
 * a read made before it is known to be needed, whose failure counts only where it is used.
 */
const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => () => value,
    (error: unknown) => (): T => {
      throw error;
    },
  );

/** Builds, sponsors, signs and sends one operation, with no other one of its permission running. */
async function submit(
  key: string,
  { calls, current, environment, chainClient, bundler }: Submission,
): Promise<Submitted> {
  const { chain, sponsorshipUrl } = environment;
  // Read again: the turn may have come only after an earlier operation was included.
  const { grant, operationGasCeiling } = await current();
  const { account, permission_id: permissionId, policy } = grant;
  const readNonce = (mode: Hex, nonceKey: number) =>
    chainClient.readContract({
      abi: entryPoint07Abi,
      address: entryPoint07Address,
      functionName: "getNonce",
      args: [
        account,
        // Kernel's 24 bytes: the mode, the validation type "permission", its id and our own key.
        hexToBigInt(
          concat([
            mode,
            "0x02",
            pad(permissionId, { dir: "right", size: 20 }),
            numberToHex(nonceKey, { size: 2 }),
          ]),
        ),
      ],
    });

  // The account's state is read only once the last operation is settled: an Enable still being
  // included changes its code, its permission and its nonce. The gas price and the block the
  // inclusion wait starts from depend on neither, and the anchor precedes the broadcast.
  const [{ record, deployed, enables, nonce }, gasPrice, anchorBlockNumber] = await Promise.all([
    reconcile(key, readRecord(key, permissionId), account, { chainClient, bundler }).then(
      async (record) => {
        // Asked together for the common case, a deployed account with the permission installed.
        const [code, installed, usingNonce] = await Promise.all([
          chainClient.getCode({ address: account }),
          settled(permissionInstalled(chainClient, account, permissionId)),
          settled(readNonce("0x00", record.nonceKey)),
        ]);
        const deployed = code !== undefined;
        // A failed read rejects: taken for "not installed" it would send a second Enable.
        const enables = !deployed || !installed();
        const nonce = enables ? await readNonce("0x01", record.nonceKey) : usingNonce();
        return { record, deployed, enables, nonce };
      },
    ),
    chainClient.getGasPrice(),
    readFluentInclusionAnchor(chainClient),
  ]);
  if (!deployed && grant.init_code === "0x") {
    throw new FluentAuthError(
      "consent_required",
      "The App account has no code on this chain and the Session grant cannot deploy it.",
    );
  }
  const enableData = enables ? await (await buildSessionPermission(grant))?.getEnableData() : null;
  if (enableData === undefined) throw requestFailed("The Session grant's permission has no data.");
  const accountSignature = async (userOpSignature: Hex) =>
    enableData === null
      ? userOpSignature
      : getEncodedPluginsData({
          enableSignature: grant.enable_signature,
          userOpSignature,
          action: grant.action,
          enableData,
        });

  const unsigned = {
    sender: account,
    nonce,
    ...(deployed
      ? {}
      : { factory: slice(grant.init_code, 0, 20), factoryData: slice(grant.init_code, 20) }),
    callData: await encodeCallDataEpV07(calls),
    ...quoteFluentChainFees(gasPrice),
    signature: await accountSignature(SESSION_SIGNATURE_STUB),
  };

  const estimate = readSessionGasLimits(
    await bundler.request({
      method: "eth_estimateUserOperationGas",
      params: [
        // With the paymaster the Gas policy pins: without it the validation itself reverts.
        formatUserOperationRequest({
          ...unsigned,
          paymaster: policy.paymaster,
          paymasterData: SESSION_PAYMASTER_DATA_STUB,
          paymasterVerificationGasLimit: 60_000n,
          paymasterPostOpGasLimit: 0n,
        }),
        entryPoint07Address,
      ],
    }),
    // A bundler may leave out the paymaster's two limits, which the service decides anyway.
    ["callGasLimit", "verificationGasLimit", "preVerificationGas"],
  );
  if (!estimate) throw requestFailed("The bundler's gas estimate does not read.");
  const userOperation = formatUserOperationRequest({
    ...unsigned,
    // Stated, since the service's default for a deployed account is over the session ceiling.
    verificationGasLimit: estimate.verificationGasLimit,
    preVerificationGas: estimate.preVerificationGas,
    // A deployed account's call is estimated by the service itself, with its own margin.
    ...(deployed ? {} : { callGasLimit: estimate.callGasLimit }),
  });

  // Moved on before the service is asked: a conflict ends this nonce key even when the storage takes
  // no later write, and a storage that takes none is found out before a Hold is.
  if (!writeRecord(key, { permissionId, nonceKey: nextNonceKey(record.nonceKey) })) {
    throw storageRefused();
  }
  // A logout meanwhile removed the record, and it stays removed.
  const freeNonceKey = () => {
    if (readStoredValue(resolveLocalStorage(), key) !== null) writeRecord(key, record);
  };
  let approved: SessionSponsorship | undefined;
  for (let attempt = 0; !approved; attempt += 1) {
    const { authToken, key: sessionKey } = await current();
    try {
      approved = await requestSessionSponsorship({
        sponsorshipUrl,
        appId: grant.app_id,
        authToken,
        chainId: chain.id,
        userOperation,
        paymaster: policy.paymaster,
      });
    } catch (error) {
      const reason = readSessionRefusal(error);
      if (reason && GRANT_ENDED.has(reason)) forgetEndedGrant(grant, sessionKey);
      if (!isSlowEstimateRefusal(error) || attempt >= ESTIMATE_RETRIES) {
        // A conflict is final even when the chain never used the nonce; any other refusal is not.
        if (reason !== "session_nonce_conflict") freeNonceKey();
        // The service's own gas ceiling, the same condition as the SDK's check after approval.
        if (reason === "session_gas_limit_exceeded") {
          throw new OutsideSessionError(
            "The service found the gas of the operation above the ceiling of this session key operation.",
          );
        }
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, ESTIMATE_RETRY_DELAY_MS));
    }
  }
  const deadline = Date.now() + INCLUSION_WINDOW_MS;
  // Approved but not sent, the nonce is used again: the service replaces its Hold for it.
  freeNonceKey();
  const ceiling = sessionGasCeiling({ deploys: !deployed, enables }, operationGasCeiling);
  if (exceedsSessionGasCeiling(approved, ceiling)) {
    throw new OutsideSessionError(
      `The gas of the operation is above ${ceiling.toLocaleString("en-US")}, the ceiling of this session key operation.`,
    );
  }

  const { key: sessionKey } = await current();
  const operation = { ...unsigned, ...approved } satisfies UserOperation<"0.7">;
  const hash = getUserOperationHash({
    chainId: chain.id,
    entryPointAddress: entryPoint07Address,
    entryPointVersion: "0.7",
    userOperation: operation,
  });
  const signature = await accountSignature(await signSessionUserOperation(sessionKey, hash));
  // The session may have ended while the key signed. Nothing is awaited from here to the send.
  await current();

  // Written before the bundler has it: a page that closes now must still find it after a reload.
  const sent = { hash, nonce: numberToHex(nonce), deadline };
  if (!writeRecord(key, { ...record, sent })) throw storageRefused();
  try {
    await bundler.sendUserOperation({
      ...operation,
      signature,
      entryPointAddress: entryPoint07Address,
    });
  } catch (error) {
    if (error instanceof BaseError && error.walk(rejectedByValidation)) {
      // Not taken, so the same nonce is free, and the service replaces its approval for it.
      freeNonceKey();
      throw error;
    }
    // No answer, or one that leaves it open: the bundler may hold it, and its receipt decides.
  }
  return { hash, deadline, anchorBlockNumber };
}

const nextNonceKey = (nonceKey: number) => (nonceKey + 1) & 0xffff;

/** The service's reasons that end a kept Session grant, whatever this browser still stores. */
const GRANT_ENDED = new Set(["grant_absent", "grant_ended", "revision_invalid"]);

/** Drops the kept grant the service no longer takes, so that the next call asks for another. */
function forgetEndedGrant(grant: SessionGrant, { pubkey }: FluentSessionKey): void {
  const { app_id: appId, account, chain_id: chainId } = grant;
  const kept = readSessionGrant({
    appId,
    account,
    chainId,
    pubkey,
    now: Math.floor(Date.now() / 1000),
  });
  if (kept?.permission_id === grant.permission_id) forgetKnownSessionGrant(appId, account, chainId);
}

/**
 * Returns the record once nothing the App sent before can still be included: the last operation
 * has its receipt, or its window has passed and the EntryPoint's nonce says which way it went. One
 * that was never included leaves its nonce to the service's ended Hold, so the next operation
 * moves to a fresh nonce key. A failed read rejects and keeps the record.
 */
async function reconcile(
  key: string,
  record: OperationRecord,
  account: Address,
  { chainClient, bundler }: Pick<Submission, "chainClient" | "bundler">,
): Promise<OperationRecord> {
  const { sent, permissionId, nonceKey } = record;
  if (!sent) return record;
  const settled = { permissionId, nonceKey };
  // Bounded, since a clock set back would otherwise stretch the window.
  const remaining = Math.min(sent.deadline - Date.now(), INCLUSION_WINDOW_MS);
  if (remaining > 0) {
    try {
      await bundler.waitForUserOperationReceipt({ hash: sent.hash, timeout: remaining });
      writeRecord(key, settled);
      return settled;
    } catch (error) {
      if (!(error instanceof WaitForUserOperationReceiptTimeoutError)) throw error;
    }
  }
  const nonce = await chainClient.readContract({
    abi: entryPoint07Abi,
    address: entryPoint07Address,
    functionName: "getNonce",
    args: [account, hexToBigInt(sent.nonce) >> 64n],
  });
  const included = nonce > hexToBigInt(sent.nonce);
  const next = included ? settled : { permissionId, nonceKey: nextNonceKey(nonceKey) };
  writeRecord(key, next);
  return next;
}

/** Whether Kernel holds the permission with the session key's signer. Rejects when unreadable. */
async function permissionInstalled(client: PublicClient, account: Address, permissionId: Hex) {
  const { signer } = await client.readContract({
    abi: KernelV3AccountAbi,
    address: account,
    functionName: "permissionConfig",
    args: [permissionId],
  });
  return sameHex(signer, WEBAUTHN_SIGNER_CONTRACT_V0_0_4);
}
