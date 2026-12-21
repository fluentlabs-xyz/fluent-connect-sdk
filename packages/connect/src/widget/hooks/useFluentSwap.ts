import { useCallback, useMemo, useRef, useState } from "react";
import {
  createPublicClient,
  WaitForTransactionReceiptTimeoutError,
  type Address,
  type Hash,
} from "viem";

import type { FluentAnalyticsTrack } from "../../core/analytics";
import { debugError } from "../../core/debugLogger";
import type { FluentGasTokenSymbol } from "../../core/gasPayment";
import { getFluentChainForNetwork, type FluentWidgetNetwork } from "../../core/network";
import { createFluentRpcTransport } from "../../core/rpc";
import type { FluentExternalWalletState } from "../../core/types";
import { buildFluentSwapCalls, FLUENT_SWAP_FORM_OP_ID } from "../../swap/calls";
import { getFluentSwapContracts } from "../../swap/contracts";
import type { FluentSwapQuote } from "../../swap/quote";
import { encodeBatchCall, type FluentBatchApi } from "../batchOperation";
import { describeFluentExecutionFailure } from "../gasTokenFee";
import { FluentReviewRejectedError } from "../reviewRejected";
import { sendCallsViaExternalWallet } from "../sendCallsViaExternalWallet";
import { isInclusionTimeout } from "./useFluentDepositSwap";

/** What the Bridge page's Swap form asks to be swapped. */
export type FluentSwapRequest = {
  /** The quote the form showed for the amount typed; the swap sells and buys what it names. */
  quote: FluentSwapQuote;
  /** The amount as the person typed it, kept so a refused Review returns to the same form. */
  amountText: string;
};

/** One side of a Fluent swap, named well enough to draw an amount of it. */
export type FluentSwapSide = { symbol: string; decimals: number; amount: bigint };

/** The two sides of a Fluent swap the Swap form sent. */
export type FluentSwapLeg = {
  /** What the swap sells. */
  from: FluentSwapSide;
  /** What the swap buys, at the price the quote stood at when it was sent. */
  to: FluentSwapSide;
};

export type FluentSwapState =
  /** `error` says why the last swap was not sent; nothing left the account. */
  | { phase: "idle"; error?: string }
  /** From the press until the Batch operation is mined, its Review included. */
  | { phase: "swapping"; leg: FluentSwapLeg }
  | {
      phase: "settled";
      leg: FluentSwapLeg;
      /** The transaction on Fluent that carried the swap. */
      hash: Hash;
    }
  /**
   * The swap may have been sent and its outcome is not known, so the form does not come back
   * with the same amount: a second press could sell the same token twice.
   */
  | { phase: "unconfirmed"; leg: FluentSwapLeg; message: string };

/** Which of a person's accounts sends a Fluent swap: the Fluent ID, or the External wallet. */
export type FluentSwapAccountKind = "fluent-id" | "external-wallet";

/** An account the Swap form can sell from and credit, as the form reads it. */
export type FluentSwapAccount = {
  kind: FluentSwapAccountKind;
  address: Address;
  /** Whether a swap can be sent from it now. */
  ready: boolean;
};

export type FluentSwap = {
  state: FluentSwapState;
  /**
   * Whether the Swap form is offered: FluxFlow is deployed on this Network, and `accounts`
   * names at least one account.
   */
  available: boolean;
  /**
   * The accounts a swap can be sent from, the Widget account first: a connected Fluent ID, and
   * the External wallet, whether it is the Widget account or is connected beside the Fluent ID.
   */
  accounts: readonly FluentSwapAccount[];
  /**
   * The one of `accounts` the swap is sent by and credited to: the one last picked with
   * `selectAccount` while it is still offered, the Widget account otherwise.
   */
  account?: FluentSwapAccount;
  /** Picks the account of `kind` to swap from, and with it that account's own `state`. */
  selectAccount: (kind: FluentSwapAccountKind) => void;
  /**
   * A swap this account sent earlier is still out while `state` no longer shows it: the
   * person left for another account and came back. No other swap is sent until it ends.
   */
  busy: boolean;
  /** The Gas token a Fluent ID pays the swap in, from User settings. */
  gasSymbol: FluentGasTokenSymbol;
  /**
   * The pair and amount of the last press, until that swap is sent or the draft is dropped: the
   * Review unmounts the Bridge page, and a refused one returns to this.
   */
  draft?: { sell: string; buy: string; amountText: string };
  /**
   * Sends one Fluent swap for `account`: a Fluent ID's as one Batch operation through its own
   * Review, an External wallet's as one transaction per call, each confirmed in the wallet.
   * Does nothing while another of the same account is being sent, or when the Swap form is not
   * offered. The outcome is `state`.
   */
  send: (request: FluentSwapRequest) => Promise<void>;
  dropDraft: () => void;
  /** Back to an empty form. */
  reset: () => void;
};

/**
 * Reports whether an External wallet's person declined a transaction: the EIP-1193 code `4001`
 * on the error or on one it wraps, or the prose of a wallet that predates the code.
 */
function isWalletRefusal(error: unknown): boolean {
  for (let current: unknown = error; typeof current === "object" && current !== null; ) {
    if ((current as { code?: unknown }).code === 4001) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return /user rejected|denied/i.test(error instanceof Error ? error.message : String(error));
}

/**
 * Sends the Fluent swap the Bridge page's Swap form asks for, from the account picked on it: the
 * Fluent ID, or the External wallet.
 *
 * Held above the drawer rather than inside the Bridge page, which the swap's Review and every
 * other tab unmount. The state is kept in memory, per Network and account: a reload drops it,
 * and Activity lists a Widget account's swap from its history.
 */
export function useFluentSwap({
  widget,
  wallet,
  network,
  gasSymbol,
  track,
  refreshBalances,
}: {
  widget: FluentBatchApi;
  /**
   * The External wallet, for a swap sent from the one connected beside a Fluent ID: it is not
   * the Widget account there, so `widget` does not send for it. Without it only the Widget
   * account swaps.
   */
  wallet?: FluentExternalWalletState | null;
  network: FluentWidgetNetwork;
  /** The Gas token from User settings, as it stands at the press. */
  gasSymbol: FluentGasTokenSymbol;
  track: FluentAnalyticsTrack;
  /** Called once the swap is mined, so the token list stops showing the old figures. */
  refreshBalances: () => void;
}): FluentSwap {
  const contracts = getFluentSwapContracts(network);
  const { address: widgetAddress, connected, type, executionReady } = widget.account;
  const walletAddress = wallet?.connected ? (wallet.address as Address | undefined) : undefined;
  const walletReady = Boolean(wallet?.walletClient);
  const accounts = useMemo<FluentSwapAccount[]>(() => {
    if (!connected || !widgetAddress) return [];
    if (type === "eoa") {
      return [{ kind: "external-wallet", address: widgetAddress, ready: executionReady }];
    }
    if (type !== "smart") return [];
    const fluentId: FluentSwapAccount = {
      kind: "fluent-id",
      address: widgetAddress,
      ready: executionReady,
    };
    return walletAddress && walletAddress.toLowerCase() !== widgetAddress.toLowerCase()
      ? [fluentId, { kind: "external-wallet", address: walletAddress, ready: walletReady }]
      : [fluentId];
  }, [connected, executionReady, type, walletAddress, walletReady, widgetAddress]);
  const [pickedKind, setPickedKind] = useState<FluentSwapAccountKind | undefined>(undefined);
  const account = accounts.find((candidate) => candidate.kind === pickedKind) ?? accounts[0];
  const address = account?.address;
  // The External wallet beside a Fluent ID sends for itself: `widget` sends for the Fluent ID.
  const sendsFromWallet = account?.kind === "external-wallet" && type !== "eoa";
  // Everything below is kept per account on this Network.
  const subjectKey = address ? `${network}:${address.toLowerCase()}` : undefined;
  const subjectRef = useRef(subjectKey);
  subjectRef.current = subjectKey;

  // What observes the swap never decides how it ends: the outcome is committed first, and a
  // failure in analytics or in the balance refresh stays here.
  const observe = useCallback((report: () => void) => {
    try {
      report();
    } catch (error) {
      debugError("[FluentSwap] reporting the swap failed", error);
    }
  }, []);

  const [state, setState] = useState<FluentSwapState>({ phase: "idle" });
  const [draft, setDraft] = useState<FluentSwap["draft"]>(undefined);
  // Another Widget account inherits neither the swap nor the draft of the previous one.
  const [stateSubject, setStateSubject] = useState(subjectKey);
  if (stateSubject !== subjectKey) {
    setStateSubject(subjectKey);
    setState({ phase: "idle" });
    setDraft(undefined);
  }

  /** Applies `next` only while `key` is still the current subject. Returns whether it was. */
  const commit = useCallback((key: string | undefined, next: FluentSwapState): boolean => {
    if (!key || subjectRef.current !== key) return false;
    setState(next);
    return true;
  }, []);

  // The subjects with a send out. Kept per subject, so one Widget account's pending swap does
  // not swallow the press of the account that replaced it. The ref guards a second press in the
  // same tick, which a state update that press has not seen yet cannot; the state draws `busy`.
  const inFlight = useRef<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<ReadonlySet<string>>(inFlight.current);
  const setInFlight = useCallback((key: string, out: boolean) => {
    const next = new Set(inFlight.current);
    if (out) next.add(key);
    else next.delete(key);
    inFlight.current = next;
    setPending(next);
  }, []);
  const available = Boolean(contracts) && accounts.length > 0;
  // Waits for the receipts of the External wallet's transactions.
  const walletReceipts = useMemo(() => {
    const chain = getFluentChainForNetwork(network);
    return {
      chain,
      client: createPublicClient({ chain, transport: createFluentRpcTransport(chain) }),
    };
  }, [network]);
  // An External wallet pays its own gas in ETH, whatever User settings name for the Fluent ID.
  const paidIn = account?.kind === "external-wallet" ? "ETH" : gasSymbol;

  const send = useCallback<FluentSwap["send"]>(
    async ({ quote, amountText }) => {
      if (!contracts || !available || !address || !subjectKey) return;
      if (inFlight.current.has(subjectKey)) return;
      setInFlight(subjectKey, true);
      const { tokenIn, tokenOut } = quote;
      const leg: FluentSwapLeg = {
        from: { symbol: tokenIn.symbol, decimals: tokenIn.decimals, amount: quote.amountIn },
        to: { symbol: tokenOut.symbol, decimals: tokenOut.decimals, amount: quote.amountOut },
      };
      setDraft({ sell: tokenIn.symbol, buy: tokenOut.symbol, amountText });
      commit(subjectKey, { phase: "swapping", leg });

      try {
        const { calls } = buildFluentSwapCalls({ quote, contracts, recipient: address });
        let hash: Hash;
        if (sendsFromWallet) {
          if (!wallet) throw new Error("useFluentSwap: the External wallet is missing");
          ({ hash } = await sendCallsViaExternalWallet(
            calls.map(encodeBatchCall),
            wallet,
            walletReceipts.chain,
            walletReceipts.client,
          ));
        } else {
          const operation = widget.createBatchOp({
            id: FLUENT_SWAP_FORM_OP_ID,
            reviewTitle: `Swap ${tokenIn.symbol} to ${tokenOut.symbol}`,
            calls,
          });
          // Always explicit: the executor drops its default for native ETH when the App sets no
          // sponsorship policy, and this operation pays with the choice in User settings, ETH too.
          ({ hash } = await operation.execute({ gasPayment: { symbol: gasSymbol } }));
        }
        if (subjectRef.current === subjectKey) setDraft(undefined);
        if (!commit(subjectKey, { phase: "settled", leg, hash })) return;
        observe(() => {
          refreshBalances();
          track("swap_sent", {
            from_symbol: leg.from.symbol,
            to_symbol: leg.to.symbol,
            gas_symbol: paidIn,
          });
        });
      } catch (error) {
        if (
          error instanceof FluentReviewRejectedError ||
          (account?.kind === "external-wallet" && isWalletRefusal(error))
        ) {
          // A refused Review, or a transaction declined in the External wallet, is a decision,
          // not a failure: the form comes back as it was.
          commit(subjectKey, { phase: "idle" });
          observe(() => track("swap_failed", { reason: "rejected" }));
          return;
        }
        debugError("[FluentSwap] swap failed", error);
        if (isInclusionTimeout(error) || error instanceof WaitForTransactionReceiptTimeoutError) {
          // The bundler took the operation, or the External wallet sent a transaction, and no
          // receipt came back in time: it may still land.
          if (subjectRef.current === subjectKey) setDraft(undefined);
          commit(subjectKey, {
            phase: "unconfirmed",
            leg,
            message:
              "The swap was sent, but no confirmation came back in time. " +
              "Check Activity before swapping again.",
          });
          observe(() => track("swap_failed", { reason: "unconfirmed" }));
          return;
        }
        commit(subjectKey, {
          phase: "idle",
          error: describeFluentExecutionFailure(error, paidIn, "The swap was not sent."),
        });
        observe(() => track("swap_failed", { reason: "execution_failed" }));
      } finally {
        setInFlight(subjectKey, false);
      }
    },
    [
      account?.kind,
      address,
      available,
      commit,
      contracts,
      gasSymbol,
      observe,
      paidIn,
      refreshBalances,
      sendsFromWallet,
      setInFlight,
      subjectKey,
      track,
      wallet,
      walletReceipts,
      widget,
    ],
  );

  const dropDraft = useCallback(() => setDraft(undefined), []);
  const reset = useCallback(() => {
    setDraft(undefined);
    commit(subjectRef.current, { phase: "idle" });
  }, [commit]);

  const busy = state.phase === "idle" && subjectKey !== undefined && pending.has(subjectKey);
  return useMemo(
    () => ({
      state,
      available,
      accounts,
      account,
      selectAccount: setPickedKind,
      busy,
      gasSymbol,
      draft,
      send,
      dropDraft,
      reset,
    }),
    [state, available, accounts, account, busy, gasSymbol, draft, send, dropDraft, reset],
  );
}
