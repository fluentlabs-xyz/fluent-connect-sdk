import { encodeFunctionData, erc20Abi, zeroAddress, type Address } from "viem";

import { formatAmount } from "../components/AmountForm";
import type { FluentBatchCallInput } from "../widget/batchOperation";
import { fluentSwapRouterAbi } from "./abi";
import {
  FLUENT_SWAP_DEADLINE_MINUTES,
  FLUENT_SWAP_SLIPPAGE_BPS,
  type FluentSwapContracts,
} from "./contracts";
import { encodeFluentSwapPath } from "./path";
import type { FluentSwapQuote } from "./quote";
import { applyFluentSwapSlippage, getFluentSwapDeadline } from "./slippage";
import { isNativeFluentSwapToken } from "./tokens";

/**
 * The id of the Batch operation a Two-step deposit's Fluent swap builds, and of every call of a
 * Fluent swap, as `FLUENT_SEND_TOKEN_OP_ID` is a Send's:
 * every widget operation reaches the chain through the same `createBatchOp`, and the id tells
 * one of them from an App's afterwards.
 */
export const FLUENT_SWAP_OP_ID = "fluent-swap";

/**
 * The id of the Batch operation the Bridge page's Swap form builds. Its own, apart from
 * `FLUENT_SWAP_OP_ID`: a confirmed Review of that one opens the Two-step deposit's Transfer
 * page, and a swap asked for on its own has no Deposit to show there.
 */
export const FLUENT_SWAP_FORM_OP_ID = "fluent-swap-form";

export type FluentSwapCalls = {
  /** The approval, where the input is an ERC-20, followed by the router call. */
  calls: FluentBatchCallInput[];
  /** The least the swap may deliver; below it the router reverts. */
  minimumOut: bigint;
};

/**
 * Returns the calls that execute `quote` for `recipient`, in the order one Batch operation runs
 * them: an approval of exactly what the router is about to pull, when the input is an ERC-20,
 * then the swap.
 *
 * A native output cannot be sent straight to `recipient` — the pool pays in
 * WETH9 — so the swap keeps its output at the router (`address(0)`) and
 * `unwrapWETH9` forwards the coin on, both inside the router's own `multicall`
 * so the pair cannot come apart.
 */
export function buildFluentSwapCalls({
  quote,
  contracts,
  recipient,
  slippageBps = FLUENT_SWAP_SLIPPAGE_BPS,
  deadlineMinutes = FLUENT_SWAP_DEADLINE_MINUTES,
}: {
  quote: FluentSwapQuote;
  contracts: FluentSwapContracts;
  /** Who the bought token is credited to — the Fluent ID holding the input. */
  recipient: Address;
  slippageBps?: bigint;
  deadlineMinutes?: number;
}): FluentSwapCalls {
  const { tokenIn, tokenOut, amountIn, route } = quote;
  const nativeIn = isNativeFluentSwapToken(tokenIn);
  const nativeOut = isNativeFluentSwapToken(tokenOut);
  const minimumOut = applyFluentSwapSlippage(quote.amountOut, slippageBps);
  const deadline = getFluentSwapDeadline(deadlineMinutes);
  const swapRecipient = nativeOut ? zeroAddress : recipient;

  const [single] = route;
  const swap =
    route.length === 1 && single
      ? ({
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: single.tokenIn,
              tokenOut: single.tokenOut,
              fee: single.fee,
              recipient: swapRecipient,
              deadline,
              amountIn,
              amountOutMinimum: minimumOut,
              sqrtPriceLimitX96: 0n,
            },
          ],
        } as const)
      : ({
          functionName: "exactInput",
          args: [
            {
              path: encodeFluentSwapPath(route),
              recipient: swapRecipient,
              deadline,
              amountIn,
              amountOutMinimum: minimumOut,
            },
          ],
        } as const);

  const sold = `${formatAmount(amountIn, tokenIn.decimals)} ${tokenIn.symbol}`;
  const label = `Swap ${sold} for ${tokenOut.symbol}`;
  const routerCall: FluentBatchCallInput = nativeOut
    ? {
        id: FLUENT_SWAP_OP_ID,
        label,
        to: contracts.router,
        value: nativeIn ? amountIn : 0n,
        abi: fluentSwapRouterAbi,
        method: "multicall",
        args: [
          [
            encodeFunctionData({ abi: fluentSwapRouterAbi, ...swap }),
            encodeFunctionData({
              abi: fluentSwapRouterAbi,
              functionName: "unwrapWETH9",
              args: [minimumOut, recipient],
            }),
          ],
        ],
      }
    : {
        id: FLUENT_SWAP_OP_ID,
        label,
        to: contracts.router,
        value: nativeIn ? amountIn : 0n,
        abi: fluentSwapRouterAbi,
        method: swap.functionName,
        args: swap.args,
      };

  if (nativeIn || !tokenIn.address) {
    return { calls: [routerCall], minimumOut };
  }

  // Exactly what the router is about to pull, never a blanket maximum: the
  // habit a widget teaches is the habit its users keep.
  const approval: FluentBatchCallInput = {
    id: FLUENT_SWAP_OP_ID,
    label: `Approve ${sold}`,
    to: tokenIn.address,
    abi: erc20Abi,
    method: "approve",
    args: [contracts.router, amountIn],
  };

  return { calls: [approval, routerCall], minimumOut };
}
