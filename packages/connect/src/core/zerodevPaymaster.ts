import {
  createKernelAccountClient,
  createZeroDevPaymasterClient,
  type ZeroDevPaymasterClient,
} from "@zerodev/sdk";
import { getEntryPoint } from "@zerodev/sdk/constants";
import {
  BaseError,
  HttpRequestError,
  concat,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  isAddress,
  numberToHex,
  type Address,
  type Chain,
  type Hash,
  type Hex,
} from "viem";
import {
  entryPoint07Address,
  type GetPaymasterDataParameters,
  type RpcUserOperation,
  type SmartAccount,
} from "viem/account-abstraction";
import {
  fluentTestnet,
  getFluentDefaultWidgetGasTokens,
  isFluentNativeToken,
} from "@fluent.xyz/connect-sdk";

import { FluentAuthError, toSessionSponsorshipError } from "./authToken";
import { getFluentZeroDevProjectId } from "./config";
import { getFluentWidgetNetworkForChainId, type FluentWidgetNetwork } from "./network";
import { FLUENT_RPC_TIMEOUT_MS } from "./rpc";
import {
  readSessionGasLimits,
  SESSION_GAS_FIELDS,
  type SessionGasLimits,
} from "./sessionExecutionGas";

export const FLUENT_ZERODEV_ERC20_PAYMASTER_QUERY = "selfFunded=true";

/**
 * The smallest post-operation gas budget an ERC-20 paymaster request asks ZeroDev for. The
 * paymaster's `postOp` charges the Gas token with `transferFrom`, and ZeroDev simulates every
 * request: one whose `paymasterPostOpGasLimit` is 0 or missing is simulated with about 23 000
 * gas, too little for USDnr's `transferFrom`, so `postOp` reverts (`AA50`) and ZeroDev answers
 * HTTP 400.
 */
const FLUENT_ZERODEV_ERC20_MIN_POSTOP_GAS = 50_000n;

export const FLUENT_ZERODEV_PAYMASTER_DEMO_RECIPIENT =
  "0x000000000000000000000000000000000000dEaD" as const;

export type FluentZeroDevErc20PaymasterTokenInfo = {
  address: Address;
  decimals: number;
  symbol: string;
};

export function getFluentZeroDevErc20PaymasterTokens(
  network: FluentWidgetNetwork = "testnet",
): Record<string, FluentZeroDevErc20PaymasterTokenInfo> {
  return Object.fromEntries(
    getFluentDefaultWidgetGasTokens(network)
      .filter((token) => !isFluentNativeToken(token) && token.address)
      .map((token) => [
        token.symbol.toUpperCase(),
        {
          address: token.address as Address,
          decimals: token.decimals,
          symbol: token.symbol,
        },
      ]),
  );
}

/**
 * Either a paymaster token symbol (see `getFluentZeroDevErc20PaymasterTokens`),
 * a bare token address, or an explicit token. Symbols are not a closed union:
 * which tokens are payable is data on the token definitions.
 */
export type FluentZeroDevErc20PaymasterToken =
  | string
  | {
      address: Address;
      symbol?: string;
    };

export type FluentZeroDevPaymasterKernel = {
  account: SmartAccount;
  publicClient: Parameters<typeof createKernelAccountClient>[0]["client"];
  smartAccountAddress: Address;
  zeroDevRpcUrl: string;
};

export type FluentZeroDevPaymasterDemoResult = {
  approvalIncluded: boolean;
  gasToken: Address;
  gasTokenSymbol?: string;
  paymasterRpcUrl: string;
  transactionHash: Hash;
  userOpHash: Hash;
};

/**
 * Returns the ZeroDev bundler URL for one chain. `chainId` defaults to Fluent testnet, and
 * `projectId` to the Fluent ZeroDev project of that chain's Network: the mainnet project for
 * 25363 and the testnet project for any other chain id, so a caller that passes a chain id gets
 * that Network's project without naming it. Pass `projectId` to use your own ZeroDev project,
 * and `selfFunded` for the ERC-20 paymaster form.
 *
 * @example
 * const rpcUrl = createFluentZeroDevRpcUrl({ chainId: 25363 });
 */
export function createFluentZeroDevRpcUrl(
  params: { chainId?: number; projectId?: string; selfFunded?: boolean } = {},
) {
  const chainId = params.chainId ?? fluentTestnet.id;
  // The project follows the chain: a caller naming a chain id has already named the network,
  // and each network has a ZeroDev project of its own.
  const projectId =
    params.projectId ?? getFluentZeroDevProjectId(getFluentWidgetNetworkForChainId(chainId));
  const baseUrl = `https://rpc.zerodev.app/api/v3/${projectId}/chain/${chainId}`;
  return params.selfFunded ? `${baseUrl}?${FLUENT_ZERODEV_ERC20_PAYMASTER_QUERY}` : baseUrl;
}

export function createFluentZeroDevErc20PaymasterRpcUrl(
  params: { chainId?: number; projectId?: string } = {},
) {
  return createFluentZeroDevRpcUrl({ ...params, selfFunded: true });
}

/**
 * Returns the sponsorship paymaster URL of `appId`. The App travels in the path, and the user's
 * Auth token in the `Authorization` header (`createFluentZeroDevSponsoredPaymaster`).
 */
export function createFluentSponsorshipRpcUrl(params: { sponsorshipUrl: string; appId: string }) {
  const base = params.sponsorshipUrl.replace(/\/+$/, "");
  return `${base}/paymaster/${encodeURIComponent(params.appId)}`;
}

/**
 * Returns the sponsorship paymaster for one user. `bearerToken` is the Auth token that
 * `getAuthToken()` mints: the service binds its `aud` to the App and the user operation's
 * `sender` to an address this user proved, and a Privy access token carries neither binding.
 */
export function createFluentZeroDevSponsoredPaymaster(params: {
  chain: Chain;
  rpcUrl: string;
  bearerToken: string;
}) {
  const paymasterClient = createZeroDevPaymasterClient({
    chain: params.chain,
    transport: http(params.rpcUrl, {
      timeout: FLUENT_RPC_TIMEOUT_MS,
      fetchOptions: { headers: { Authorization: `Bearer ${params.bearerToken}` } },
    }),
  });

  return {
    getPaymasterData: (userOperation: GetPaymasterDataParameters) =>
      paymasterClient.sponsorUserOperation({
        userOperation: withoutChainMetadata(userOperation),
      }),
  };
}

/** What the App's Sponsorship approved: the five final gas limits and its paymaster's data. */
export type SessionSponsorship = SessionGasLimits & { paymaster: Address; paymasterData: Hex };

/**
 * The stand-in for the paymaster's data while a session key operation is estimated: the sponsoring
 * mode, no time window, and a signature the paymaster's own `ecrecover` accepts the form of
 * (a recoverable r, a low s, v = 28), since the bundler runs the paymaster.
 */
export const SESSION_PAYMASTER_DATA_STUB: Hex = concat([
  "0x01",
  numberToHex(0, { size: 12 }),
  `0x${"f".repeat(31)}${"0".repeat(33)}`,
  `0x7${"a".repeat(63)}`,
  "0x1c",
]);

let sessionSponsorshipRequests = 0;

/**
 * Asks the App's Sponsorship to pay for one session key operation, once, and returns what it
 * approved. Unlike `createFluentZeroDevSponsoredPaymaster` it checks the whole answer: the request
 * it answers, the seven fields and their widths, and that the paymaster is `paymaster`, the one
 * the Session grant pins.
 *
 * @throws `FluentAuthError` with the `code` `toSessionSponsorshipError` gives a refusal, and
 * `request_failed` when nothing answers or the approval does not read.
 */
export async function requestSessionSponsorship(params: {
  sponsorshipUrl: string;
  appId: string;
  /** The App account's Auth token. */
  authToken: string;
  chainId: number;
  userOperation: Partial<RpcUserOperation<"0.7">>;
  paymaster: Address;
}): Promise<SessionSponsorship> {
  sessionSponsorshipRequests += 1;
  const requestId = sessionSponsorshipRequests;
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(createFluentSponsorshipRpcUrl(params), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.authToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method: "zd_sponsorUserOperation",
        params: [
          {
            chainId: params.chainId,
            entryPointAddress: entryPoint07Address,
            userOp: params.userOperation,
          },
        ],
      }),
      signal: AbortSignal.timeout(FLUENT_RPC_TIMEOUT_MS),
    });
    const text = await response.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  } catch {
    // The failure's own text may name the URL; what the App needs is that nothing answered.
    const error = new FluentAuthError(
      "request_failed",
      "The App's Sponsorship could not be reached.",
    );
    error.cause = { requestId };
    throw error;
  }
  // Safe: read field by field below, and anything that is not such an answer is refused.
  const answer = (typeof body === "object" ? body : null) as {
    jsonrpc?: unknown;
    id?: unknown;
    result?: { paymaster?: unknown; paymasterData?: unknown };
  } | null;
  const answered = response.status === 200 && answer?.jsonrpc === "2.0" && answer.id === requestId;
  const limits =
    answered && !("error" in answer)
      ? readSessionGasLimits(answer.result, SESSION_GAS_FIELDS)
      : null;
  const { paymaster, paymasterData } = answer?.result ?? {};
  if (
    !limits ||
    typeof paymaster !== "string" ||
    paymaster.toLowerCase() !== params.paymaster.toLowerCase() ||
    typeof paymasterData !== "string" ||
    paymasterData.length !== SESSION_PAYMASTER_DATA_STUB.length ||
    !/^0x[0-9a-f]+$/i.test(paymasterData)
  ) {
    throw toSessionSponsorshipError({
      status: response.status,
      // What is not a JSON-RPC answer to this very request says nothing about it.
      body: response.status === 200 && !answered ? null : body,
      requestId,
      retryAfter: response.headers.get("retry-after"),
    });
  }
  return { ...limits, paymaster: params.paymaster, paymasterData: paymasterData as Hex };
}

export function resolveFluentZeroDevErc20PaymasterToken(
  token: FluentZeroDevErc20PaymasterToken = "BLEND",
  network: FluentWidgetNetwork = "testnet",
): { address: Address; symbol?: string } {
  if (typeof token === "object") return token;
  if (token.startsWith("0x")) return { address: token as Address };

  const tokens = getFluentZeroDevErc20PaymasterTokens(network);
  const resolved = tokens[token.toUpperCase()];
  // Throws rather than returning `undefined`: the keys are not a literal union, so TypeScript
  // cannot catch a wrong symbol, and every caller reads `.address` straight off the result.
  if (!resolved) {
    throw new Error(
      `"${token}" cannot pay gas on ${network}. Paymaster tokens: ${
        Object.keys(tokens).join(", ") || "none"
      }`,
    );
  }
  return resolved;
}

export function createFluentZeroDevErc20PaymasterClient(
  params: { chain?: Chain; paymasterRpcUrl?: string } = {},
) {
  const chain = params.chain ?? fluentTestnet;
  return createZeroDevPaymasterClient({
    chain,
    transport: http(
      params.paymasterRpcUrl ?? createFluentZeroDevErc20PaymasterRpcUrl({ chainId: chain.id }),
      { timeout: FLUENT_RPC_TIMEOUT_MS },
    ),
  });
}

/**
 * Returns the ERC-20 paymaster adapter a kernel client takes, charging the fee in `gasToken`
 * unless the operation's paymaster context names another token address. It reads no balance of
 * the Gas token before asking for a sponsorship: an operation may acquire the fee itself, which
 * only the paymaster's simulation sees. A sponsorship the paymaster answers with a refusal
 * rejects with a `FluentGasPaymentError` (`toFluentGasPaymentRefusal`).
 */
export function createFluentZeroDevErc20Paymaster(params: {
  chain?: Chain;
  gasToken?: FluentZeroDevErc20PaymasterToken;
  network?: FluentWidgetNetwork;
  paymasterClient?: ZeroDevPaymasterClient;
  paymasterRpcUrl?: string;
}) {
  const chain = params.chain ?? fluentTestnet;
  const gasToken = resolveFluentZeroDevErc20PaymasterToken(params.gasToken, params.network);
  const paymasterClient =
    params.paymasterClient ??
    createFluentZeroDevErc20PaymasterClient({
      chain,
      paymasterRpcUrl: params.paymasterRpcUrl,
    });

  return {
    getPaymasterData: async (userOperation: GetPaymasterDataParameters) => {
      const contextToken = getPaymasterContextToken(userOperation.context);
      const token =
        contextToken && contextToken.toLowerCase() !== gasToken.address.toLowerCase()
          ? { address: contextToken }
          : gasToken;
      const prepared = withMinimumPostOpGas(withoutChainMetadata(userOperation));
      const label = token.symbol ?? token.address;

      try {
        return await paymasterClient.sponsorUserOperation({
          userOperation: prepared,
          gasToken: token.address,
        });
      } catch (err) {
        throw toFluentGasPaymentRefusal(err, label);
      }
    },
  };
}

/**
 * Returns the paymaster's refusal to sponsor a Gas token payment as a `FluentGasPaymentError`:
 * `insufficient_gas_token` when its simulation reverted in `postOp`, which is where the paymaster
 * charges the token (`AA50`), and `paymaster_rejected` for any other answer it refused with,
 * an HTTP error status or a JSON-RPC error. The refusal stays in `cause`, which is also where the
 * send's own fee retry (`isFluentFeeRejection`, read along the chain) finds a refused fee: the
 * first is retried, and a second reaches the caller as `paymaster_rejected`. An error the
 * paymaster never answered with, such as a timeout, is passed on as it is.
 */
function toFluentGasPaymentRefusal(err: unknown, label: string): unknown {
  const answered =
    err instanceof BaseError &&
    err.walk(
      (inner) =>
        (inner instanceof HttpRequestError && inner.status !== undefined) ||
        typeof (inner as { code?: unknown }).code === "number",
    );
  if (!answered) return err;
  if (/\bAA50\b|postOp revert/i.test(answerTexts(err).join("\n"))) {
    return new FluentGasPaymentError(
      "insufficient_gas_token",
      `The paymaster could not charge the fee in ${label}: the balance does not cover it`,
      { cause: err },
    );
  }
  return new FluentGasPaymentError(
    "paymaster_rejected",
    `The paymaster refused to charge the fee in ${label}`,
    { cause: err },
  );
}

/**
 * What the paymaster answered, along an error's `cause` chain: viem's `details` of each of its
 * errors, never their `message`, which repeats the request body and so the operation's own
 * `paymasterPostOpGasLimit`.
 */
function answerTexts(err: unknown): string[] {
  const texts: string[] = [];
  let current: unknown = err;
  // Bounded: a `cause` cycle must not hang a send.
  for (let depth = 0; depth < 10 && current instanceof Error; depth += 1) {
    texts.push(current instanceof BaseError ? current.details : current.message);
    current = current.cause;
  }
  return texts;
}

/**
 * Why a `FluentGasPaymentError` was thrown. `paymaster_unavailable`: the request for the address
 * of the paymaster that charges Gas tokens on the operation's Network failed, or its answer held
 * no address, so the widget has no spender to approve the Gas token to.
 * `insufficient_gas_token`: the paymaster's simulation of the operation could not charge the fee
 * in the Gas token, the account's balance of it not covering the fee.
 * `paymaster_rejected`: the paymaster refused to charge the fee in the Gas token for another
 * reason. Keep a `default` branch in a `switch` over it: a later release may add a code.
 */
export type FluentGasPaymentErrorCode =
  | "paymaster_unavailable"
  | "insufficient_gas_token"
  | "paymaster_rejected";

/**
 * A Gas token payment the widget could not prepare. Thrown by `execute()` of a Fluent ID's Batch
 * operation paid in a Gas token, before any signature is requested and before anything is sent.
 * `code`, a `FluentGasPaymentErrorCode`, identifies the failure, and `message` names the Gas
 * token for `insufficient_gas_token` and `paymaster_rejected`; `cause` holds the error of the
 * failed request when there was one. Paying in ETH (`gasPayment: { symbol: "ETH" }`) avoids every
 * code.
 */
export class FluentGasPaymentError extends Error {
  constructor(
    readonly code: FluentGasPaymentErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "FluentGasPaymentError";
  }
}

/**
 * The ERC-20 paymaster's address per paymaster RPC URL, which names the chain and the ZeroDev
 * project. Only an address ZeroDev gave is kept: a failed or empty answer is asked again by the
 * next operation. Not per account: every account behind one URL approves the same paymaster.
 */
const erc20PaymasterAddresses = new Map<string, Address>();

/**
 * Reads the address of the ERC-20 paymaster on `chain`, as ZeroDev's `zd_pm_accounts` names it
 * for the v0.7 EntryPoint: the spender a Gas token approval has to name.
 *
 * Asked the way `@zerodev/sdk` 5.5.10 `getERC20PaymasterApproveCall` asks it, which encodes
 * `response[0]` without looking at it. This one checks it, because a spender cannot be guessed.
 *
 * @throws `FluentGasPaymentError` with `code` `paymaster_unavailable` when the request fails
 * or names no address.
 */
export async function readFluentZeroDevErc20PaymasterAddress(
  params: {
    chain?: Chain;
    paymasterClient?: ZeroDevPaymasterClient;
    paymasterRpcUrl?: string;
  } = {},
): Promise<Address> {
  const chain = params.chain ?? fluentTestnet;
  const paymasterRpcUrl =
    params.paymasterRpcUrl ?? createFluentZeroDevErc20PaymasterRpcUrl({ chainId: chain.id });
  // A client the caller built has a URL this module cannot see, so its answer is not kept.
  const cacheKey = params.paymasterClient ? undefined : paymasterRpcUrl;
  const known = cacheKey ? erc20PaymasterAddresses.get(cacheKey) : undefined;
  if (known) return known;
  const paymasterClient =
    params.paymasterClient ?? createFluentZeroDevErc20PaymasterClient({ chain, paymasterRpcUrl });
  // `zd_pm_accounts` is not in the client's typed schema: `@zerodev/sdk` sends it the same way.
  const request = paymasterClient.request as (args: {
    method: "zd_pm_accounts";
    params: [{ chainId: number; entryPointAddress: Address }];
  }) => Promise<unknown>;
  let response: unknown;
  try {
    response = await request({
      method: "zd_pm_accounts",
      params: [{ chainId: chain.id, entryPointAddress: getEntryPoint("0.7").address }],
    });
  } catch (err) {
    throw new FluentGasPaymentError(
      "paymaster_unavailable",
      `ZeroDev could not name the ERC-20 paymaster for chain ${chain.id}`,
      { cause: err },
    );
  }
  const address = Array.isArray(response) ? response[0] : undefined;
  if (typeof address !== "string" || !isAddress(address)) {
    throw new FluentGasPaymentError(
      "paymaster_unavailable",
      `ZeroDev named no ERC-20 paymaster for chain ${chain.id}`,
    );
  }
  const paymaster = getAddress(address);
  if (cacheKey) erc20PaymasterAddresses.set(cacheKey, paymaster);
  return paymaster;
}

/** Returns `gasToken.approve(spender, amount)` as one call of a Batch operation. */
export function createFluentErc20ApproveCall(params: {
  gasToken: Address;
  spender: Address;
  amount: bigint;
}): { to: Address; data: Hex; value: bigint } {
  return {
    to: params.gasToken,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [params.spender, params.amount],
    }),
    value: 0n,
  };
}

export async function createFluentZeroDevErc20PaymasterApprovalCall(params: {
  approveAmount: bigint;
  chain?: Chain;
  gasToken?: FluentZeroDevErc20PaymasterToken;
  network?: FluentWidgetNetwork;
  paymasterClient?: ZeroDevPaymasterClient;
  paymasterRpcUrl?: string;
}) {
  const gasToken = resolveFluentZeroDevErc20PaymasterToken(params.gasToken, params.network);
  const spender = await readFluentZeroDevErc20PaymasterAddress({
    chain: params.chain,
    paymasterClient: params.paymasterClient,
    paymasterRpcUrl: params.paymasterRpcUrl,
  });
  return createFluentErc20ApproveCall({
    gasToken: gasToken.address,
    spender,
    amount: params.approveAmount,
  });
}

type FluentZeroDevPaymasterDemoApproval =
  | { includeApproval: true; approveAmount: bigint }
  | { includeApproval?: false; approveAmount?: never };

export async function sendFluentZeroDevErc20PaymasterDemo(
  params: {
    chain?: Chain;
    gasToken?: FluentZeroDevErc20PaymasterToken;
    kernel: FluentZeroDevPaymasterKernel;
    network?: FluentWidgetNetwork;
    paymasterRpcUrl?: string;
    testRecipient?: Address;
  } & FluentZeroDevPaymasterDemoApproval,
) {
  const chain = params.chain ?? fluentTestnet;
  const gasToken = resolveFluentZeroDevErc20PaymasterToken(params.gasToken, params.network);
  const paymasterRpcUrl =
    params.paymasterRpcUrl ?? createFluentZeroDevErc20PaymasterRpcUrl({ chainId: chain.id });
  const paymasterClient = createFluentZeroDevErc20PaymasterClient({
    chain,
    paymasterRpcUrl,
  });
  const calls: Array<{ to: Address; data: Hex; value: bigint }> = [];

  if (params.includeApproval) {
    calls.push(
      await createFluentZeroDevErc20PaymasterApprovalCall({
        approveAmount: params.approveAmount,
        gasToken,
        paymasterClient,
      }),
    );
  }

  calls.push({
    to: params.testRecipient ?? FLUENT_ZERODEV_PAYMASTER_DEMO_RECIPIENT,
    data: "0x",
    value: 0n,
  });

  const client = createKernelAccountClient({
    account: params.kernel.account,
    chain,
    bundlerTransport: http(params.kernel.zeroDevRpcUrl, { timeout: FLUENT_RPC_TIMEOUT_MS }),
    client: params.kernel.publicClient,
    paymaster: createFluentZeroDevErc20Paymaster({
      chain,
      gasToken,
      network: params.network,
      paymasterClient,
    }),
  });

  const userOpHash = await client.sendUserOperation({
    account: params.kernel.account,
    calls,
  });
  const receipt = await client.waitForUserOperationReceipt({ hash: userOpHash });
  if (!receipt.success) {
    throw new Error(receipt.reason ?? `UserOperation ${userOpHash} execution failed`);
  }

  return {
    approvalIncluded: Boolean(params.includeApproval),
    gasToken: gasToken.address,
    gasTokenSymbol: gasToken.symbol,
    paymasterRpcUrl,
    transactionHash: receipt.receipt.transactionHash,
    userOpHash,
  } satisfies FluentZeroDevPaymasterDemoResult;
}

type SponsorUserOperation = Parameters<
  ZeroDevPaymasterClient["sponsorUserOperation"]
>[0]["userOperation"];

function getPaymasterContextToken(context: unknown) {
  if (!context || typeof context !== "object") return undefined;
  const token = (context as { token?: unknown }).token;
  return typeof token === "string" && token.startsWith("0x") ? (token as Address) : undefined;
}

/**
 * Returns `userOperation` with a `paymasterPostOpGasLimit` of at least
 * `FLUENT_ZERODEV_ERC20_MIN_POSTOP_GAS`: a larger limit, fixed by the App or estimated, is kept.
 */
function withMinimumPostOpGas(userOperation: SponsorUserOperation): SponsorUserOperation {
  const limit = userOperation.paymasterPostOpGasLimit;
  if (limit !== undefined && limit >= FLUENT_ZERODEV_ERC20_MIN_POSTOP_GAS) return userOperation;
  // Safe: only a gas field changes, so the EntryPoint 0.7 operation keeps its variant.
  return {
    ...userOperation,
    paymasterPostOpGasLimit: FLUENT_ZERODEV_ERC20_MIN_POSTOP_GAS,
  } as SponsorUserOperation;
}

function withoutChainMetadata(userOperation: unknown): SponsorUserOperation {
  const {
    chain: _chain,
    context: _context,
    paymasterContext: _paymasterContext,
    ...cleanUserOperation
  } = userOperation as Record<string, unknown>;
  return cleanUserOperation as SponsorUserOperation;
}
