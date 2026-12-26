import { erc20Abi, padHex, type Address, type PublicClient } from "viem";

import { formatAmount } from "../components/AmountForm";
import type { FluentWidgetNetwork } from "../core/network";
import { buildFluentSwapCalls } from "../swap/calls";
import {
  FLUENT_SWAP_SLIPPAGE_BPS,
  getFluentSwapContracts,
  type FluentSwapContracts,
} from "../swap/contracts";
import { FluentSwapError, getFluentSwapQuote, type FluentSwapQuote } from "../swap/quote";
import { applyFluentSwapSlippage } from "../swap/slippage";
import { findFluentSwapToken } from "../swap/tokens";
import type { FluentBatchCallInput } from "../widget/batchOperation";
import { erc20GatewayAbi, fastPathPortalAbi, fluentBridgeFeeAbi, nativeGatewayAbi } from "./abi";
import { errorTexts } from "./depositError";
import { readFastPathFeeWei } from "./fastPathFee";
import { findOrderWithdrawalQuoteFault, readOrderDepositApproval } from "./orderDeposit";
import type { OrderDepositQuote } from "./orderDepositApi";
import type { FluentBridgeRoute } from "./route";
import { isBridgeTokenAvailable, type BridgeToken } from "./tokens";

/**
 * The id of the Batch operation a Withdrawal builds, as `FLUENT_SEND_TOKEN_OP_ID` is a Send's:
 * every widget operation reaches the chain through the same `createBatchOp`, and the id tells
 * one of them from an App's afterwards.
 */
export const FLUENT_WITHDRAWAL_OP_ID = "fluent-bridge-withdrawal";

/**
 * Reports whether `route` can carry a Withdrawal of `token`: the token is bridged on this
 * network, is not a `swap` one, and the route has the Fluent-side contract its own route calls.
 */
export function canWithdrawBridgeToken(route: FluentBridgeRoute, token: BridgeToken): boolean {
  const contracts = route.withdrawal;
  if (!contracts || !isBridgeTokenAvailable(token)) return false;
  if (token.route === "native") return true;
  if (token.route === "canonical") return Boolean(contracts.erc20Gateway);
  if (token.route === "fast-path") return Boolean(contracts.fastPathPortal);
  return false;
}

/**
 * Reads what the bridge charges, in Fluent's ETH, to carry a Withdrawal of `token` to Ethereum:
 * the fast-path portal's quote for a `fast-path` token, the bridge's message fee otherwise. The
 * message fee follows Ethereum's gas price and changes from one minute to the next.
 *
 * Throws an `Error` when `route` lacks the contract the token's route reads.
 *
 * @param client A client of Fluent, the chain a Withdrawal is sent on.
 */
export function readFluentWithdrawalFee(
  client: PublicClient,
  route: FluentBridgeRoute,
  token: BridgeToken,
): Promise<bigint> {
  const contracts = route.withdrawal;
  if (!contracts)
    throw new Error("This network has no Fluent bridge contracts to withdraw through");
  if (token.route === "fast-path") {
    if (!contracts.fastPathPortal) {
      throw new Error(`${token.symbol} has no fast-path portal on this network`);
    }
    return readFastPathFeeWei(client, contracts.fastPathPortal, route.source.id);
  }
  return readCanonicalWithdrawalFee(client, contracts.bridge);
}

export function readCanonicalWithdrawalFee(
  client: Pick<PublicClient, "readContract">,
  bridge: Address,
) {
  return client.readContract({
    address: bridge,
    abi: fluentBridgeFeeAbi,
    functionName: "getSentMessageFee",
  });
}

/**
 * A swap on Fluent that sells some of the withdrawn token for the ETH its Withdrawal's bridge fee
 * is paid in. `quote.amountIn` is what the fee costs in that token.
 */
export type WithdrawalFeeSwap = {
  quote: FluentSwapQuote;
  contracts: FluentSwapContracts;
};

/** How much more than the fee the swap aims for, in basis points, so one more quote settles it. */
const FEE_SWAP_HEADROOM_BPS = 100n;
/** How many times the input is scaled towards the fee before the pair is given up on. */
const FEE_SWAP_ATTEMPTS = 3;

/**
 * Prices the swap that buys `fee` of ETH with `token` on Fluent: the least of the token whose
 * swap delivers the fee even at the slippage the router allows, so the Withdrawal after it in
 * the same Batch operation always finds its fee. What the swap delivers above the fee stays
 * with the account as ETH.
 *
 * The quoter prices an input, not an output, so the input is scaled from the price of one whole
 * token and quoted again until it covers the fee.
 *
 * Returns `undefined` where the fee cannot be bought this way: `network` has no swap contracts,
 * or `token` is ETH or is not a token the swap trades. Throws a `FluentSwapError` with `code`
 * `no_route` when no pool sells the token for that much ETH.
 *
 * @param client A client of Fluent.
 * @param fee What `readFluentWithdrawalFee` answered, in wei.
 */
export async function quoteWithdrawalFeeSwap({
  client,
  network,
  token,
  fee,
}: {
  client: PublicClient;
  network: FluentWidgetNetwork;
  token: BridgeToken;
  fee: bigint;
}): Promise<WithdrawalFeeSwap | undefined> {
  const contracts = getFluentSwapContracts(network);
  const tokenIn = findFluentSwapToken(network, token.symbol);
  const tokenOut = findFluentSwapToken(network, "ETH");
  if (!contracts || !tokenIn?.address || !tokenOut || token.route === "native") return undefined;
  // The swap sells the token the Withdrawal carries, not another one under the same symbol.
  if (tokenIn.address.toLowerCase() !== token.l2Address?.toLowerCase()) return undefined;

  const quoteFor = (amountIn: bigint) =>
    getFluentSwapQuote({ client, network, contracts, tokenIn, tokenOut, amountIn });
  const delivers = (quote: FluentSwapQuote) =>
    applyFluentSwapSlippage(quote.amountOut, FLUENT_SWAP_SLIPPAGE_BPS);

  let quote = await quoteFor(10n ** BigInt(tokenIn.decimals));
  for (let attempt = 0; attempt < FEE_SWAP_ATTEMPTS; attempt++) {
    const delivered = delivers(quote);
    if (delivered === 0n) break;
    // Rounded up: a wei short of the fee fails the Withdrawal.
    const amountIn =
      (quote.amountIn * fee * (10_000n + FEE_SWAP_HEADROOM_BPS)) / (delivered * 10_000n) + 1n;
    quote = await quoteFor(amountIn);
    if (delivers(quote) >= fee) return { quote, contracts };
  }
  throw new FluentSwapError(
    "no_route",
    `There is not enough ${token.symbol} to ETH liquidity on Fluent to pay the bridge fee`,
  );
}

/**
 * Returns the calls that withdraw `amount` of `token` from `sender` on Fluent to `recipient` on
 * Ethereum, in the order one Batch operation runs them.
 *
 * - `native`: one call. The gateway takes the message fee out of `value` as it stands when the
 *   call runs, so what is paid out is `amount` give or take the fee's drift since `fee` was read.
 * - `canonical`: one call, with no approval before it. Every `canonical` token of `./tokens.ts`
 *   originates on Ethereum, and Fluent's gateway burns its pegged token as the token's owner.
 *   The gateway reverts unless `value` is the message fee to the wei.
 * - `fast-path`: an approval of exactly `amount`, then the portal call, which pulls the token.
 *
 * With `feeSwap`, the calls of that swap come first: an approval of exactly what it sells, then
 * the swap, which pays its ETH to `sender` for the call after it to spend as the fee.
 *
 * Throws an `Error` when the token or `route` lacks an address its route needs, and for a
 * `swap` token, which no Withdrawal carries.
 */
export function buildFluentWithdrawalCalls({
  route,
  token,
  amount,
  fee,
  sender,
  recipient,
  feeSwap,
}: {
  route: FluentBridgeRoute;
  token: BridgeToken;
  /** In the token's smallest unit. */
  amount: bigint;
  /** What `readFluentWithdrawalFee` answered, in wei. */
  fee: bigint;
  /** The Widget account the token leaves, which a fast-path refund goes back to. */
  sender: Address;
  /** Who is paid on Ethereum. */
  recipient: Address;
  /** What `quoteWithdrawalFeeSwap` answered for this `fee`, when the token pays the fee. */
  feeSwap?: WithdrawalFeeSwap;
}): FluentBatchCallInput[] {
  const contracts = route.withdrawal;
  const unconfigured = () => new Error(`${token.symbol} cannot be withdrawn on this network`);
  if (!contracts) throw unconfigured();

  const feeCalls = feeSwap
    ? buildFluentSwapCalls({ ...feeSwap, recipient: sender }).calls.map(
        (call, index, calls): FluentBatchCallInput => ({
          ...call,
          id: FLUENT_WITHDRAWAL_OP_ID,
          // The Review says what the swap is for: it is no part of what is paid out.
          label: index === calls.length - 1 ? `${call.label} to pay the bridge fee` : call.label,
        }),
      )
    : [];

  const sent = `${formatAmount(amount, token.decimals, token.symbol)} ${token.symbol}`;
  // The recipient is in the label because the Review shows it: the calls themselves go to the
  // bridge's contracts. It is written out in full for the Review to link it.
  const label = `Withdraw ${sent} to ${recipient} on ${route.source.name}`;

  if (token.route === "native") {
    return [
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label,
        to: contracts.nativeGateway,
        value: amount + fee,
        abi: nativeGatewayAbi,
        method: "sendNativeTokens",
        args: [recipient],
      },
    ];
  }

  if (token.route === "canonical") {
    if (!contracts.erc20Gateway || !token.l2Address) throw unconfigured();
    return [
      ...feeCalls,
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label,
        to: contracts.erc20Gateway,
        value: fee,
        abi: erc20GatewayAbi,
        method: "sendTokens",
        args: [token.l2Address, recipient, amount],
      },
    ];
  }

  if (token.route === "fast-path") {
    if (!contracts.fastPathPortal || !token.l1Address || !token.l2Address) throw unconfigured();
    return [
      ...feeCalls,
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label: `Approve ${sent}`,
        to: token.l2Address,
        abi: erc20Abi,
        method: "approve",
        args: [contracts.fastPathPortal, amount],
      },
      {
        id: FLUENT_WITHDRAWAL_OP_ID,
        label,
        to: contracts.fastPathPortal,
        value: fee,
        abi: fastPathPortalAbi,
        method: "sendToken",
        // The portal addresses everything as bytes32, as on a Deposit; the refund address is
        // the sender's, on Fluent.
        args: [
          amount,
          token.l2Address,
          route.source.id,
          padHex(token.l1Address, { size: 32 }),
          padHex(recipient, { size: 32 }),
          padHex(sender, { size: 32 }),
          "0x",
        ],
      },
    ];
  }

  throw unconfigured();
}

/**
 * Returns the calls of an Order withdrawal of `amount` of `token`, in the order one
 * Batch operation runs them: the transactions the order API wrote, an approval of the token to
 * the order's contract and then the order, which a solver fills on Ethereum by paying
 * `quote.amountOut` of `delivered` to `recipient`. Nothing carries ETH: the solver keeps its
 * fee out of the amount sent.
 *
 * The transactions come from a service, so they are held to that one shape first, down to the
 * order book the order goes to and every argument of the order that the form showed. Throws an
 * `Error` naming the fault for any other quote, and when either token lacks its address.
 */
export function buildOrderWithdrawalCalls({
  route,
  quote,
  token,
  amount,
  delivered,
  sender,
  recipient,
}: {
  route: FluentBridgeRoute;
  quote: OrderDepositQuote;
  /** The token that leaves Fluent. */
  token: BridgeToken;
  /** What the person asked to withdraw, in the token's smallest unit; the quote is for it. */
  amount: bigint;
  /** The token the solver pays on Ethereum. */
  delivered: BridgeToken;
  /** The Widget account that opens the order. */
  sender: Address;
  /** Who is paid on Ethereum. */
  recipient: Address;
}): FluentBatchCallInput[] {
  if (!token.l2Address || !delivered.l1Address) {
    throw new Error(`${token.symbol} cannot be withdrawn on this network`);
  }
  const fault = findOrderWithdrawalQuoteFault({
    quote,
    orderBook: route.withdrawal?.orderBook,
    sourceChainId: route.destination.id,
    destinationChainId: route.source.id,
    tokenIn: token.l2Address,
    tokenOut: delivered.l1Address,
    amountIn: amount,
    sender,
    recipient,
  });
  if (fault) throw new Error(`The withdrawal's quote was refused: ${fault}`);

  const sent = `${formatAmount(quote.amountIn, token.decimals, token.symbol)} ${token.symbol}`;
  const paidAmount = formatAmount(quote.amountOut, delivered.decimals, delivered.symbol);
  const paid = `${paidAmount} ${delivered.symbol}`;
  return quote.payloads.map((payload) => ({
    id: FLUENT_WITHDRAWAL_OP_ID,
    // The Review shows the label: the order's own calldata names the recipient and the amount
    // paid out, and this says them, the recipient in full for the Review to link it.
    label: readOrderDepositApproval(payload)
      ? `Approve ${sent}`
      : `Withdraw ${sent} to ${recipient} on ${route.source.name} as ${paid}`,
    to: payload.to,
    data: payload.data,
    value: payload.value,
  }));
}

/** `ExactFeeRequired()`, the gateway's revert for a `value` that is not the message fee. */
const EXACT_FEE_REQUIRED_SELECTOR = "0x629e9f8b";

/**
 * Reports whether `error` is the gateway refusing a canonical Withdrawal because the message
 * fee moved between the read and the send: by the error's name where the ABI decoded it, by its
 * selector where a bundler or a wallet passed the revert data on undecoded.
 */
export function isWithdrawalFeeChanged(error: unknown): boolean {
  return errorTexts(error).some(
    (text) => text.includes("ExactFeeRequired") || text.includes(EXACT_FEE_REQUIRED_SELECTOR),
  );
}
