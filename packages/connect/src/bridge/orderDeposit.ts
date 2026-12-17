import { decodeFunctionData, erc20Abi, padHex, parseUnits, type Address, type Hash } from "viem";

import type { OrderDepositPayload, OrderDepositQuote } from "./orderDepositApi";

/**
 * Below this many tokens the API has no quote: the solver's flat fee, about one token, leaves
 * nothing to deliver. The form says so before asking.
 */
export const ORDER_DEPOSIT_MIN_TOKENS = "2";

/** Returns the smallest Order deposit, in the smallest unit of a token with `decimals`. */
export function getOrderDepositMinimum(decimals: number): bigint {
  return parseUnits(ORDER_DEPOSIT_MIN_TOKENS, decimals);
}

export type OrderDepositApproval = {
  token: Address;
  spender: Address;
  amount: bigint;
};

/** Returns the ERC-20 approval `payload` asks for, or `undefined` when it is any other call. */
export function readOrderDepositApproval(
  payload: OrderDepositPayload,
): OrderDepositApproval | undefined {
  try {
    const decoded = decodeFunctionData({ abi: erc20Abi, data: payload.data });
    if (decoded.functionName !== "approve") return undefined;
    const [spender, amount] = decoded.args;
    return { token: payload.to, spender, amount };
  } catch {
    // Calldata no ERC-20 function reads: the order itself, for one.
    return undefined;
  }
}

/** Reports whether one of the 32-byte words of `data`'s arguments is `address`, left-padded. */
function hasAddressWord(data: string, address: Address): boolean {
  const wanted = padHex(address, { size: 32 }).slice(2).toLowerCase();
  const words = data.slice(10).toLowerCase();
  for (let offset = 0; offset + 64 <= words.length; offset += 64) {
    if (words.slice(offset, offset + 64) === wanted) return true;
  }
  return false;
}

/**
 * Returns why `quote` is not one this widget signs, or `undefined` when it is.
 *
 * The transactions come from a service, and the External wallet is about to be asked for them,
 * so they are held to the one shape an Order deposit has: at most one approval, then one order.
 * The approval is for the token being sent, for no more than the amount typed, to the contract
 * the order goes to; the order names the recipient; nothing carries ETH and everything is on
 * the source chain. A quote of any other shape is refused rather than understood.
 */
export function findOrderDepositQuoteFault({
  quote,
  sourceChainId,
  tokenIn,
  amountIn,
  recipient,
}: {
  quote: OrderDepositQuote;
  sourceChainId: number;
  tokenIn: Address;
  amountIn: bigint;
  recipient: Address;
}): string | undefined {
  if (quote.amountIn !== amountIn) return "it is for another amount";
  if (quote.amountOut <= 0n) return "it delivers nothing";
  if (quote.payloads.some((payload) => payload.chainId !== sourceChainId)) {
    return "it has a transaction on another chain";
  }
  if (quote.payloads.some((payload) => payload.value !== 0n)) return "it spends ETH";

  const order = quote.payloads[quote.payloads.length - 1];
  const approvals = quote.payloads.slice(0, -1);
  if (!order || approvals.length > 1) return "it is not an approval and an order";
  if (readOrderDepositApproval(order) || order.to.toLowerCase() === tokenIn.toLowerCase()) {
    return "its last transaction is not an order";
  }
  if (!hasAddressWord(order.data, recipient)) return "its order does not name the recipient";

  for (const payload of approvals) {
    const approval = readOrderDepositApproval(payload);
    if (!approval) return "its first transaction is not an approval";
    if (approval.token.toLowerCase() !== tokenIn.toLowerCase()) {
      return "it approves another token";
    }
    if (approval.amount > amountIn) return "it approves more than the amount sent";
    if (approval.spender.toLowerCase() !== order.to.toLowerCase()) {
      return "it approves a contract the order does not go to";
    }
  }
  return undefined;
}

/** `openOrder`, the order book's function an Order withdrawal calls. */
const OPEN_ORDER_SELECTOR = "0x3c48b0a2";
/** The 32-byte words of `openOrder`'s arguments, all of them static, by position. */
const OPEN_ORDER_WORDS = {
  destinationChainId: 0,
  tokenIn: 2,
  tokenOut: 3,
  amountIn: 4,
  amountOut: 5,
  recipient: 6,
  sender: 8,
  count: 9,
};

/**
 * Returns why `quote` is not an Order withdrawal this widget signs, or `undefined` when it is.
 *
 * On top of `findOrderDepositQuoteFault`: a Fluent ID signs a Withdrawal behind the widget's own
 * Review, which shows a label and no calldata, so nothing a service wrote is taken on trust. The
 * order goes to `orderBook` and nowhere else, which the approval is then held to as well, and
 * its arguments say what the form shows: the two tokens, the amount sent, the amount
 * `quote.amountOut` promises, the chain it is paid on, and who sends and who is paid.
 */
export function findOrderWithdrawalQuoteFault({
  quote,
  orderBook,
  sourceChainId,
  destinationChainId,
  tokenIn,
  tokenOut,
  amountIn,
  sender,
  recipient,
}: {
  quote: OrderDepositQuote;
  /** The order book on Fluent; without one nothing is signed. */
  orderBook?: Address;
  sourceChainId: number;
  destinationChainId: number;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  sender: Address;
  recipient: Address;
}): string | undefined {
  const fault = findOrderDepositQuoteFault({ quote, sourceChainId, tokenIn, amountIn, recipient });
  if (fault) return fault;
  if (!orderBook) return "this network has no order book to send it to";

  const order = quote.payloads[quote.payloads.length - 1];
  if (!order || order.to.toLowerCase() !== orderBook.toLowerCase()) {
    return "its order does not go to the order book";
  }
  const data = order.data.toLowerCase();
  if (!data.startsWith(OPEN_ORDER_SELECTOR) || data.length !== 10 + OPEN_ORDER_WORDS.count * 64) {
    return "its order is not the call the order book takes";
  }
  const word = (index: number) => BigInt(`0x${data.slice(10 + index * 64, 74 + index * 64)}`);
  const says = (index: number, value: bigint | Address) => word(index) === BigInt(value);
  if (!says(OPEN_ORDER_WORDS.destinationChainId, BigInt(destinationChainId))) {
    return "its order is paid on another chain";
  }
  if (!says(OPEN_ORDER_WORDS.tokenIn, tokenIn)) return "its order sends another token";
  if (!says(OPEN_ORDER_WORDS.tokenOut, tokenOut)) return "its order pays another token";
  if (!says(OPEN_ORDER_WORDS.amountIn, amountIn)) return "its order sends another amount";
  if (!says(OPEN_ORDER_WORDS.amountOut, quote.amountOut)) {
    return "its order pays another amount than the quote says";
  }
  if (!says(OPEN_ORDER_WORDS.recipient, recipient)) return "its order pays somebody else";
  if (!says(OPEN_ORDER_WORDS.sender, sender)) return "its order is sent by somebody else";
  return undefined;
}

/** What `sendOrderDeposit` needs of the source chain and of the External wallet. */
export type OrderDepositSigner = {
  /** Reads the allowance `owner` has given `spender` on `token` on the source chain. */
  readAllowance: (token: Address, owner: Address, spender: Address) => Promise<bigint>;
  /** Hands one transaction to the External wallet and resolves with its hash once signed. */
  sendTransaction: (payload: OrderDepositPayload) => Promise<Hash>;
  /** Resolves once the transaction is mined, and rejects when no receipt comes in time. */
  waitForReceipt: (hash: Hash) => Promise<"success" | "reverted">;
};

/**
 * Signs `quote`'s transactions in order and resolves with the hash of the last one, the order,
 * as soon as the External wallet has signed it. Every transaction before it is mined first: the
 * order spends the allowance the approval grants.
 *
 * An approval the chain already holds is not asked for again, since a signature that changes
 * nothing is a prompt nobody should see. `onStep` fires right before each prompt.
 */
export async function sendOrderDeposit({
  quote,
  account,
  signer,
  onStep,
}: {
  quote: OrderDepositQuote;
  account: Address;
  signer: OrderDepositSigner;
  onStep?: (step: "approval" | "order") => void;
}): Promise<Hash> {
  const steps: Array<{ payload: OrderDepositPayload; approval: boolean }> = [];
  for (const payload of quote.payloads) {
    const approval = readOrderDepositApproval(payload);
    if (approval) {
      const allowance = await signer
        .readAllowance(approval.token, account, approval.spender)
        // An allowance that cannot be read is not known to be enough.
        .catch(() => undefined);
      if (allowance !== undefined && allowance >= approval.amount) continue;
    }
    steps.push({ payload, approval: Boolean(approval) });
  }

  let hash: Hash | undefined;
  for (const [index, step] of steps.entries()) {
    onStep?.(step.approval ? "approval" : "order");
    hash = await signer.sendTransaction(step.payload);
    if (index === steps.length - 1) break;
    if ((await signer.waitForReceipt(hash)) !== "success") {
      throw new Error("The approval transaction reverted");
    }
  }
  if (!hash) throw new Error("The quote has no transaction to sign");
  return hash;
}

/**
 * The gas an `openOrder` on the mainnet OrderBook takes, with headroom: what the network fee
 * is priced at while the order's dry run cannot run, which is whenever its approval is still
 * to be signed.
 */
export const ORDER_DEPOSIT_ORDER_GAS = 250_000n;

/**
 * Returns the gas `quote`'s transactions need from `account`, summed, through `estimateGas`.
 * An approval the chain already holds is left out, as `sendOrderDeposit` leaves it out. The
 * order's dry run reverts until that approval is mined, so when it fails the order counts as
 * `ORDER_DEPOSIT_ORDER_GAS`; an approval's dry run failing is an error, as nothing stands in
 * its way.
 */
export async function estimateOrderDepositGas({
  quote,
  account,
  allowance,
  estimateGas,
}: {
  quote: OrderDepositQuote;
  account: Address;
  /** What the chain holds for the approval's spender, or `undefined` when it is not known. */
  allowance?: bigint;
  estimateGas: (payload: OrderDepositPayload & { account: Address }) => Promise<bigint>;
}): Promise<bigint> {
  let total = 0n;
  for (const payload of quote.payloads) {
    const approval = readOrderDepositApproval(payload);
    if (approval) {
      if (allowance !== undefined && allowance >= approval.amount) continue;
      total += await estimateGas({ ...payload, account });
      continue;
    }
    total += await estimateGas({ ...payload, account }).catch(() => ORDER_DEPOSIT_ORDER_GAS);
  }
  return total;
}

/**
 * Returns what the solver keeps as a share of the amount sent, 0 to 1, or `undefined` when the
 * quote delivers more than it takes or takes nothing. Both amounts are in the same unit: the
 * caller checks that the sent and the Delivered token share their decimals.
 */
export function getOrderDepositFeeShare(quote: OrderDepositQuote): number | undefined {
  if (quote.amountIn <= 0n || quote.amountOut > quote.amountIn) return undefined;
  const bps = ((quote.amountIn - quote.amountOut) * 10_000n) / quote.amountIn;
  return Number(bps) / 10_000;
}

/**
 * Returns what the solver keeps out of the amount sent, in the smallest unit both amounts are
 * counted in, or `undefined` when the quote pays out more than it takes. The caller checks that
 * the two tokens share their decimals.
 */
export function getOrderSolverFee(quote: OrderDepositQuote): bigint | undefined {
  return quote.amountIn >= quote.amountOut ? quote.amountIn - quote.amountOut : undefined;
}

/**
 * Reports whether the solver charged the same fee for two quotes of different amounts on one
 * pair, which is the evidence the form has that the fee does not grow with the amount. Two
 * quotes of one amount say nothing about it, and neither does a quote without a fee.
 */
export function isOrderSolverFeeFlat(quote: OrderDepositQuote, other: OrderDepositQuote): boolean {
  const fee = getOrderSolverFee(quote);
  return fee !== undefined && quote.amountIn !== other.amountIn && fee === getOrderSolverFee(other);
}

/** Returns the solver's estimate of the time to fill in whole minutes, a minute where it has none. */
export function getOrderFillMinutes(fillSeconds?: number): number {
  return Math.max(1, Math.round((fillSeconds ?? 60) / 60));
}

/**
 * Above this share of the amount sent the solver fee is a large part of the deposit: the fee is
 * flat, about one token, so a small deposit loses a large part of itself to it.
 */
export const ORDER_DEPOSIT_FEE_SHARE_WARNING = 0.05;

/**
 * Above this share of the amount sent the form notes that the fee stays the same at any amount;
 * at or below it the fee goes unremarked.
 */
export const ORDER_DEPOSIT_FEE_SHARE_HINT = 0.02;

/**
 * How large the solver fee is against the deposit: `warning` for a small deposit, `hint` for a
 * modest one. The Bridge form shows the same neutral note for both.
 */
export type OrderDepositFeeNotice = "warning" | "hint";

/**
 * Returns the band for a share of the amount sent, or `undefined` when the share is small enough
 * to go unremarked. Decided by the share and not by the amount, so the
 * bands hold when the solver changes its fee.
 */
export function getOrderDepositFeeNotice(share: number): OrderDepositFeeNotice | undefined {
  if (share > ORDER_DEPOSIT_FEE_SHARE_WARNING) return "warning";
  if (share > ORDER_DEPOSIT_FEE_SHARE_HINT) return "hint";
  return undefined;
}
