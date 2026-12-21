import { useCallback, useEffect, useRef, useState } from "react";
import { ExecutionRevertedError, UserRejectedRequestError } from "viem";
import { InsufficientPrefundError } from "viem/account-abstraction";

import {
  FluentSponsorshipFallbackError,
  getSponsorshipFailure,
  isFluentFallbackUnreachable,
} from "../core/sponsorshipFailure";
import { FluentGasPaymentError } from "../core/zerodevPaymaster";
import type { FluentBatchApi } from "./batchOperation";
import { FluentReviewRejectedError } from "./reviewRejected";
import type { FluentTokenTransferRequest } from "./tokenTransfer";

/** Returns the text the widget's flows show when the Gas token cannot pay an operation's fee. */
export function fluentInsufficientGasTokenMessage(symbol: string): string {
  return `Not enough ${symbol} to pay the network fee. Pay the fee in ETH or add ${symbol}.`;
}

/** Reports whether `error` is `execute()` rejecting because the Gas token cannot pay the fee. */
export function isFluentInsufficientGasToken(error: unknown): boolean {
  return error instanceof FluentGasPaymentError && error.code === "insufficient_gas_token";
}

/** The text shown when the account's gas can be neither sponsored nor paid in ETH. */
const FLUENT_UNPAYABLE_GAS_MESSAGE =
  "Not enough ETH to pay the network fee. Add ETH, or choose USDnr as the Gas payment in Settings.";
const FLUENT_CANCELLED_MESSAGE = "Cancelled.";
const FLUENT_WOULD_FAIL_MESSAGE =
  "The transaction would fail. Check the amount and your balance, then try again.";
const FLUENT_UNREACHABLE_MESSAGE =
  "Fluent could not be reached. Check your connection and try again.";

/** How many links of a `cause` chain are read: enough for viem's deepest wrapping. */
const MAX_CAUSES = 16;

/** Reports whether `error` or an error along its `cause` chain satisfies `test`. */
function hasCause(error: unknown, test: (cause: unknown) => boolean): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSES; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if (test(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Returns the text of the own-gas submission's error inside a `FluentSponsorshipFallbackError`
 * whose Sponsorship was not refused for an unreachable network: `fallbackError` is a redacted
 * summary that has lost its type, and its `message` keeps the bundler's sentence.
 */
function ownGasFallbackText(error: unknown): string | undefined {
  if (!(error instanceof FluentSponsorshipFallbackError) || error.code === "unreachable") {
    return undefined;
  }
  const fallback = error.fallbackError;
  const message =
    typeof fallback === "object" && fallback !== null && "message" in fallback
      ? fallback.message
      : undefined;
  return typeof message === "string" ? message : undefined;
}

/**
 * Reports whether `error` is the bundler refusing an own-gas submission because the account cannot
 * pay its prefund (EntryPoint code `AA21`), wrapped in a `FluentSponsorshipFallbackError` after a
 * refused Sponsorship or thrown as viem's `InsufficientPrefundError` with Sponsorship off.
 */
function isFluentUnpayableGas(error: unknown): boolean {
  if (error instanceof FluentSponsorshipFallbackError) {
    return /\bAA21\b/i.test(ownGasFallbackText(error) ?? "");
  }
  return hasCause(error, (cause) => cause instanceof InsufficientPrefundError);
}

/** Reports whether the person declined: the widget's Review, or the Signer (EIP-1193 `4001`). */
function isFluentCancelled(error: unknown): boolean {
  return hasCause(
    error,
    (cause) =>
      cause instanceof FluentReviewRejectedError ||
      cause instanceof UserRejectedRequestError ||
      (cause as { code?: unknown }).code === 4001,
  );
}

/** The JSON-RPC code a bundler answers with when the operation's calls revert at its estimate. */
const BUNDLER_EXECUTION_REVERTED = -32521;

/**
 * Reports whether the operation's calls revert: at the bundler's estimate (JSON-RPC `-32521`, or
 * the own-gas submission's text after a refused Sponsorship, whose summary has lost the code), or
 * once mined, which `sendCalls` throws with viem's `ExecutionRevertedError` as its cause.
 */
function isFluentReverted(error: unknown): boolean {
  if (error instanceof FluentSponsorshipFallbackError) {
    return /execution reverted/i.test(ownGasFallbackText(error) ?? "");
  }
  return hasCause(
    error,
    (cause) =>
      cause instanceof ExecutionRevertedError ||
      (cause as { code?: unknown }).code === BUNDLER_EXECUTION_REVERTED,
  );
}

/**
 * Reports whether Fluent or the network did not answer: Sponsorship refused as `unreachable`, or
 * a submission of the account's own gas that failed with an HTTP status other than 401 and 403,
 * got no HTTP response or timed out, after a refused Sponsorship or with none asked for.
 */
function isFluentUnreachable(error: unknown): boolean {
  if (error instanceof FluentSponsorshipFallbackError) {
    return error.code === "unreachable" || isFluentFallbackUnreachable(error);
  }
  return getSponsorshipFailure(error).reason === "unreachable";
}

/**
 * Returns the text shown when an operation's gas cannot be paid: the copy naming `gasSymbol`,
 * the Gas token it was paid in, for `insufficient_gas_token`, and the copy that asks for ETH or
 * for USDnr as the Gas payment when the account could not pay its gas in ETH. Returns `undefined`
 * for any other failure.
 */
function describeFluentGasFailure(error: unknown, gasSymbol: string): string | undefined {
  if (isFluentInsufficientGasToken(error)) return fluentInsufficientGasTokenMessage(gasSymbol);
  if (isFluentUnpayableGas(error)) return FLUENT_UNPAYABLE_GAS_MESSAGE;
  return undefined;
}

/**
 * Returns the text shown for an operation the widget itself executed and `execute()` rejected,
 * never the error's own text, which the caller logs: the gas copy (see `describeFluentGasFailure`),
 * "Cancelled." when the person declined, a sentence for calls that revert, one for Fluent or the
 * network not answering, and otherwise `fallback`, the flow's own sentence, with " Try again.".
 */
export function describeFluentExecutionFailure(
  error: unknown,
  gasSymbol: string,
  fallback: string,
): string {
  const gasFailure = describeFluentGasFailure(error, gasSymbol);
  if (gasFailure) return gasFailure;
  if (isFluentCancelled(error)) return FLUENT_CANCELLED_MESSAGE;
  if (isFluentUnreachable(error)) return FLUENT_UNREACHABLE_MESSAGE;
  if (isFluentReverted(error)) return FLUENT_WOULD_FAIL_MESSAGE;
  return `${fallback} Try again.`;
}

/**
 * Returns `api` as an App receives it: every Batch operation's `execute()` that rejects because
 * its gas cannot be paid, in the Gas token it was paid in or in ETH, also hands `notify` the
 * widget's copy for it, and rejects with the same error. The App's Review closes on Confirm,
 * before the operation is prepared, so without this the person would see nothing of the failure.
 * Any other rejection reaches the App alone, for the App to show.
 */
export function withFluentGasPaymentNotice(
  api: FluentBatchApi,
  notify: (message: string) => void,
): FluentBatchApi {
  return {
    ...api,
    createBatchOp: (input) => {
      const operation = api.createBatchOp(input);
      return {
        ...operation,
        execute: async (options) => {
          try {
            return await operation.execute(options);
          } catch (error) {
            const symbol = options?.gasPayment?.symbol ?? api.gasPayment.symbol;
            const message = describeFluentGasFailure(error, symbol);
            if (message) {
              try {
                notify(message);
              } catch {
                // The notice is worth less than the App receiving its rejection.
              }
            }
            throw error;
          }
        },
      };
    },
  };
}

/** A Send the person asked to open again with its fee in the native token. */
export type FluentSendRetry = { key: number; request: FluentTokenTransferRequest };

/**
 * Holds the Send refused for its Gas token, for the Send page to open with again, as long as
 * `account`, the account that sent it, stays current. `payFeeInNative` is the failure toast's
 * offer: called from a toast shown
 * for another account than the current one, it does nothing; otherwise it holds the request and
 * calls `open`. A change of `account` drops the held request.
 */
export function useFluentSendRetry(account: string | undefined, open: () => void) {
  const [sendRetry, setSendRetry] = useState<FluentSendRetry | null>(null);
  const currentAccount = useRef(account);
  useEffect(() => {
    currentAccount.current = account;
    setSendRetry(null);
  }, [account]);
  const payFeeInNative = useCallback(
    (request: FluentTokenTransferRequest) => {
      // The toast keeps the callback of the render that sent: `account` is the Send's account.
      if (currentAccount.current !== account) return;
      setSendRetry({ key: Date.now(), request });
      open();
    },
    [account, open],
  );
  const clearSendRetry = useCallback(() => setSendRetry(null), []);
  return { sendRetry, payFeeInNative, clearSendRetry };
}
