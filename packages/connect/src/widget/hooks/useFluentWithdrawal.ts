import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPublicClient, erc20Abi, type Address, type Hash, type PublicClient } from "viem";

import {
  getOrderDeposit,
  getOrderDeposits,
  type OrderDeposit,
  type OrderDepositQuote,
} from "../../bridge/orderDepositApi";
import { getFluentBridgeRoute } from "../../bridge/route";
import { usePassportAttemptSnapshot } from "../../bridge/passportAttempt";
import type { ConfirmSubsidy, Session } from "../../bridge/passportSubsidy";
import { getOrderSolverFee } from "../../bridge/orderDeposit";
import type { BridgeTokenSymbol, ListedBridgeToken } from "../../bridge/tokens";
import { findBridgeTxBySentHash, getBridgeTransactions } from "../../bridge/txHistory";
import {
  buildFluentWithdrawalCalls,
  buildOrderWithdrawalCalls,
  canWithdrawBridgeToken,
  FLUENT_WITHDRAWAL_OP_ID,
  isWithdrawalFeeChanged,
  quoteWithdrawalFeeSwap,
  readFluentWithdrawalFee,
} from "../../bridge/withdrawal";
import type { FluentAnalyticsTrack } from "../../core/analytics";
import { debugError } from "../../core/debugLogger";
import type { FluentGasTokenSymbol } from "../../core/gasPayment";
import type { FluentWidgetNetwork } from "../../core/network";
import { createFluentRpcTransport } from "../../core/rpc";
import {
  onFinalBroadcast,
  type FluentBatchApi,
  type FluentBatchOperation,
  type FluentWidgetAccount,
} from "../batchOperation";
import { describeFluentExecutionFailure } from "../gasTokenFee";
import { FluentReviewRejectedError } from "../reviewRejected";

/** How often a Withdrawal still on its way is read again. */
export const FLUENT_WITHDRAWAL_POLL_MS = 5_000;
/**
 * After this long on its way a Withdrawal is called slow. The canonical bridge pays out once
 * the batch holding the Withdrawal is on Ethereum, which takes minutes; the fast path and a
 * solver are quicker, and are given a shorter wait.
 */
export const FLUENT_WITHDRAWAL_SLOW_AFTER_MS = {
  bridge: 20 * 60_000,
  "fast-path": 10 * 60_000,
  order: 10 * 60_000,
};
/** How many more reads look for the payout's hash once the balance says it arrived. */
const RECEIVED_HASH_ATTEMPTS = 24;

/** The recipient's balance on Ethereum of the token a Withdrawal pays out. */
function readReceivedBalance(
  ethereum: PublicClient,
  token: FluentWithdrawalToken,
  recipient: Address,
): Promise<bigint> {
  return token.l1Address
    ? ethereum.readContract({
        address: token.l1Address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recipient],
      })
    : ethereum.getBalance({ address: recipient });
}

/**
 * Reports whether `balance` says the Withdrawal was paid out: it rose above the baseline by at
 * least half of what is paid. Half, because the recipient's address is a wallet in use: a
 * payment out of it, or ETH's payout drifting with the bridge fee, must not hide the arrival,
 * and a small transfer that has nothing to do with the Withdrawal must not pass for it.
 */
function hasPayoutArrived(withdrawal: FluentSentWithdrawal, balance: bigint): boolean {
  if (withdrawal.baseline === undefined) return false;
  return (balance - withdrawal.baseline) * 2n >= withdrawal.received.amount;
}

/** What the Bridge page asks to be withdrawn. */
export type FluentWithdrawalRequest = {
  token: ListedBridgeToken;
  /** In the token's smallest unit. */
  amount: bigint;
  /** The amount as the person typed it, kept so a refused Review returns to the same form. */
  amountText: string;
  /** Who is paid on Ethereum. */
  recipient: Address;
  /**
   * Present when the bridge fee is paid out of the withdrawn token, which the Widget account
   * holds beside too little ETH: the most of the token, in its smallest unit, that may be sold
   * for the fee's ETH. A fee that costs more by the press is not paid, and nothing is sent.
   */
  feeBudget?: bigint;
  confirmSubsidy?: ConfirmSubsidy;
  /**
   * Present for an Order withdrawal: the quote the form showed for `amount`, and the token the
   * solver pays on Ethereum.
   */
  order?: { quote: OrderDepositQuote; delivered: ListedBridgeToken };
};

/**
 * How a Withdrawal crosses: over the canonical `bridge`, which the bridge indexer lists, over
 * the `fast-path`, which nothing lists, or as an `order` the order API follows.
 */
export type FluentWithdrawalVia = "bridge" | "fast-path" | "order";

/** A withdrawn token named well enough to draw an amount of it and to find it on Ethereum. */
export type FluentWithdrawalToken = {
  symbol: BridgeTokenSymbol;
  decimals: number;
  /** The token on Ethereum; absent for ETH. */
  l1Address?: Address;
};

/** A Withdrawal from the moment its Batch operation is mined on Fluent. */
export type FluentSentWithdrawal = {
  /** The transaction on Fluent that sent it. */
  hash: Hash;
  /** The Widget account it left. */
  sender: Address;
  /** Who is paid on Ethereum. */
  recipient: Address;
  token: FluentWithdrawalToken;
  /** In the token's smallest unit. */
  amount: bigint;
  /**
   * What is paid out on Ethereum: the token withdrawn and its amount, or what the solver pays
   * for it on an Order withdrawal.
   */
  received: { token: FluentWithdrawalToken; amount: bigint };
  via: FluentWithdrawalVia;
  /** When it was mined on Fluent, in epoch milliseconds. */
  startedAt: number;
  /**
   * The recipient's balance of the token on Ethereum before the Withdrawal could be paid out,
   * read at the press. Absent where that read failed, until the first read after the send
   * comes back.
   */
  baseline?: bigint;
};

export type FluentWithdrawalState =
  /** `error` says why the last Withdrawal was not sent; nothing left the account. */
  | { phase: "idle"; error?: string }
  /** From the press until the Batch operation is mined, its Review included. */
  | { phase: "sending"; token: FluentWithdrawalToken; amount: bigint }
  /** Sent on Fluent and on its way to Ethereum. */
  | { phase: "relaying"; withdrawal: FluentSentWithdrawal }
  /** Paid out on Ethereum. `receivedHash` is absent until the indexer names the payout. */
  | { phase: "settled"; withdrawal: FluentSentWithdrawal; receivedHash?: Hash }
  /** The bridge could not pay it out on Ethereum. */
  | { phase: "failed"; withdrawal: FluentSentWithdrawal; message: string };

export type FluentWithdrawal = {
  state: FluentWithdrawalState;
  /** The Withdrawal has been on its way for longer than usual. Only ever true while `relaying`. */
  slow: boolean;
  /** Whether the Network has the Fluent-side bridge contracts a Withdrawal calls. */
  available: boolean;
  /** The Widget account a Withdrawal leaves. */
  account: FluentWidgetAccount;
  /** The Gas token a Fluent ID pays the send in, from User settings. */
  gasSymbol: FluentGasTokenSymbol;
  /**
   * The token and amount of the last press, until that Withdrawal is sent or the draft is
   * dropped: the Review unmounts the Bridge page, and a refused one returns to this.
   */
  draft?: { symbol: BridgeTokenSymbol; amountText: string; receive?: BridgeTokenSymbol };
  /**
   * Sends one Withdrawal for the Widget account through its own Review. Does nothing while
   * another is being sent, or when the Widget account has no address. The outcome is `state`.
   */
  send: (request: FluentWithdrawalRequest) => Promise<void>;
  dropDraft: () => void;
  /** Back to an empty form; a Withdrawal on its way is followed no further. */
  reset: () => void;
};

/**
 * Sends a Withdrawal for the Widget account and follows it until Ethereum pays it out.
 *
 * Held above the drawer rather than inside the Bridge page, which the Withdrawal's Review and
 * every other tab unmount. The state is kept in memory, per Network and Widget account: a
 * reload drops it, and Activity lists a Withdrawal over the canonical bridge from the bridge
 * indexer.
 */
export function useFluentWithdrawal({
  widget,
  network,
  passport,
  gasSymbol,
  track,
  refreshBalances,
  orderDepositUrl,
}: {
  widget: FluentBatchApi;
  network: FluentWidgetNetwork;
  passport?: Pick<Session, "api" | "subject" | "funded">;
  /** The widget's resolved `orderDepositUrl`, which follows an Order withdrawal; the Network's own when absent. */
  orderDepositUrl?: string;
  /** The Gas token from User settings, as it stands at the press. */
  gasSymbol: FluentGasTokenSymbol;
  track: FluentAnalyticsTrack;
  /** Called once the Withdrawal is sent, so the token list stops showing the old figures. */
  refreshBalances: () => void;
}): FluentWithdrawal {
  const route = useMemo(
    () => getFluentBridgeRoute(network, orderDepositUrl),
    [network, orderDepositUrl],
  );
  const clients = useMemo(() => {
    if (!route) return undefined;
    const client = (chain: typeof route.source) =>
      createPublicClient({ chain, transport: createFluentRpcTransport(chain) }) as PublicClient;
    return { ethereum: client(route.source), fluent: client(route.destination) };
  }, [route]);

  const { address } = widget.account;
  // The submit response can arrive after the Bridge page closes. Only the widget
  // outlives that page and can refresh the App's balance observer once per Withdrawal.
  const { balanceChangeId } = usePassportAttemptSnapshot(
    passport,
    network === "testnet" && widget.account.connected && widget.account.type === "smart"
      ? address
      : undefined,
  );
  const refreshed = useRef<string>();
  useEffect(() => {
    if (refreshed.current === balanceChangeId) return;
    refreshed.current = balanceChangeId;
    if (balanceChangeId) refreshBalances();
  }, [balanceChangeId, refreshBalances]);

  // Everything below is kept per Widget account on this Network.
  const subjectKey = address ? `${network}:${address.toLowerCase()}` : undefined;
  const subjectRef = useRef(subjectKey);
  subjectRef.current = subjectKey;

  const [state, setState] = useState<FluentWithdrawalState>({ phase: "idle" });
  const [draft, setDraft] = useState<FluentWithdrawal["draft"]>(undefined);
  // Another Widget account inherits neither the Withdrawal nor the draft of the previous one.
  const [stateSubject, setStateSubject] = useState(subjectKey);
  if (stateSubject !== subjectKey) {
    setStateSubject(subjectKey);
    setState({ phase: "idle" });
    setDraft(undefined);
  }

  /** Applies `next` only while `key` is still the current subject. Returns whether it was. */
  const commit = useCallback((key: string | undefined, next: FluentWithdrawalState): boolean => {
    if (!key || subjectRef.current !== key) return false;
    setState(next);
    return true;
  }, []);

  // Guards a second press in the same tick: a phase is a state update that press has not seen
  // yet, and a ref is written and read synchronously.
  const inFlight = useRef(false);

  const send = useCallback<FluentWithdrawal["send"]>(
    async ({ token, amount, amountText, recipient, feeBudget, order, confirmSubsidy }) => {
      if (!route || !clients || !address || !subjectKey || inFlight.current) return;
      inFlight.current = true;
      const named = (bridged: ListedBridgeToken): FluentWithdrawalToken => ({
        symbol: bridged.symbol,
        decimals: bridged.decimals,
        l1Address: bridged.route === "native" ? undefined : bridged.l1Address,
      });
      const sent = named(token);
      const received = order
        ? { token: named(order.delivered), amount: order.quote.amountOut }
        : { token: sent, amount };
      const via: FluentWithdrawalVia = order
        ? "order"
        : token.route === "fast-path"
          ? "fast-path"
          : "bridge";
      setDraft({ symbol: token.symbol, amountText, receive: received.token.symbol });
      commit(subjectKey, { phase: "sending", token: sent, amount });
      // Asked before anything is sent: a payout that lands ahead of the first read after the
      // send would otherwise be taken for the balance the recipient started with.
      const baselineRead = readReceivedBalance(clients.ethereum, received.token, recipient).catch(
        () => undefined,
      );

      const finish = async (hash: Hash, feeSymbol: string) => {
        const baseline = await baselineRead;
        track("bridge_withdrawal_sent", {
          symbol: token.symbol,
          received_symbol: received.token.symbol,
          gas_symbol: gasSymbol,
          account_type: widget.account.type,
          fee_symbol: feeSymbol,
        });
        if (subjectRef.current === subjectKey) setDraft(undefined);
        commit(subjectKey, {
          phase: "relaying",
          withdrawal: {
            hash,
            sender: address,
            recipient,
            token: sent,
            amount,
            received,
            via,
            startedAt: Date.now(),
            baseline,
          },
        });
        refreshBalances();
      };

      const execute = async (operation: FluentBatchOperation, fee: bigint, feeSymbol: string) => {
        const report = await confirmSubsidy?.(fee);
        if (subjectRef.current !== subjectKey || (confirmSubsidy && !report)) {
          commit(subjectKey, { phase: "idle" });
          return;
        }

        // An External wallet returns the transaction hash before the receipt wait can time out.
        // A Fluent ID first learns its transaction hash from the included user operation.
        const options = { gasPayment: { symbol: gasSymbol }, [onFinalBroadcast]: report };
        const { hash, atomic } = await operation.execute(options);
        if (atomic) report?.(hash);
        await finish(hash, feeSymbol);
      };

      try {
        if (order) {
          // The solver keeps its fee out of the amount, so no fee is read and no ETH is sent.
          const operation = widget.createBatchOp({
            id: FLUENT_WITHDRAWAL_OP_ID,
            reviewTitle: `Withdraw ${token.symbol}`,
            calls: buildOrderWithdrawalCalls({
              route,
              quote: order.quote,
              token,
              amount,
              delivered: order.delivered,
              sender: address,
              recipient,
            }),
          });
          await execute(operation, getOrderSolverFee(order.quote) ?? 0n, token.symbol);
          return;
        }
        if (!canWithdrawBridgeToken(route, token)) {
          throw new Error(`${token.symbol} cannot be withdrawn on this network`);
        }
        // The native gateway deducts the live fee from value. An ERC-20 gateway can reject
        // even a one-wei difference, so read as late as the calls allow.
        const fee = await readFluentWithdrawalFee(clients.fluent, route, token);
        // Priced for the fee just read: the swap has to deliver that fee, not the form's.
        const feeSwap =
          feeBudget === undefined
            ? undefined
            : await quoteWithdrawalFeeSwap({ client: clients.fluent, network, token, fee });
        if (feeBudget !== undefined && (!feeSwap || feeSwap.quote.amountIn > feeBudget)) {
          track("bridge_withdrawal_failed", { reason: "fee_price_moved" });
          commit(subjectKey, {
            phase: "idle",
            error:
              `The bridge fee now costs more ${token.symbol} than the form showed, so the ` +
              "withdrawal was not sent. Nothing left your account. Try again.",
          });
          return;
        }
        const operation = widget.createBatchOp({
          id: FLUENT_WITHDRAWAL_OP_ID,
          reviewTitle: `Withdraw ${token.symbol}`,
          calls: buildFluentWithdrawalCalls({
            route,
            token,
            amount,
            fee,
            sender: address,
            recipient,
            feeSwap,
          }),
        });
        await execute(operation, fee, feeSwap ? token.symbol : "ETH");
      } catch (error) {
        if (error instanceof FluentReviewRejectedError) {
          // A refused Review is a decision, not a failure: the form comes back as it was.
          track("bridge_withdrawal_failed", { reason: "rejected" });
          commit(subjectKey, { phase: "idle" });
          return;
        }
        debugError("[FluentBridge] withdrawal failed", error);
        const feeChanged = isWithdrawalFeeChanged(error);
        track("bridge_withdrawal_failed", {
          reason: feeChanged ? "fee_changed" : "execution_failed",
        });
        commit(subjectKey, {
          phase: "idle",
          error: feeChanged
            ? "The bridge fee changed before the withdrawal was sent, so the bridge refused it. " +
              "Nothing left your account. Try again."
            : describeFluentExecutionFailure(error, gasSymbol, "The withdrawal was not sent."),
        });
      } finally {
        inFlight.current = false;
      }
    },
    [
      address,
      clients,
      commit,
      gasSymbol,
      network,
      refreshBalances,
      route,
      subjectKey,
      track,
      widget,
    ],
  );

  const relaying = state.phase === "relaying" ? state.withdrawal : undefined;
  // Once the balance says the payout arrived, whoever lists the Withdrawal is still asked for
  // the payout's hash.
  const awaitingReceivedHash =
    state.phase === "settled" && !state.receivedHash && state.withdrawal.via !== "fast-path"
      ? state.withdrawal
      : undefined;
  const followed = relaying ?? awaitingReceivedHash;

  useEffect(() => {
    if (!followed || !route || !clients || !subjectKey) return;
    let active = true;
    let reading = false;
    let attemptsLeft = awaitingReceivedHash ? RECEIVED_HASH_ATTEMPTS : Number.POSITIVE_INFINITY;
    const controller = new AbortController();

    const readBalance = () =>
      readReceivedBalance(clients.ethereum, followed.received.token, followed.recipient);

    type Delivery = { status: "paid" | "failed"; receivedHash?: Hash; message?: string };

    /** The bridge indexer's word on a Withdrawal over the canonical bridge. */
    const readIndexer = async (): Promise<Delivery | undefined> => {
      const history = await getBridgeTransactions({
        baseUrl: route.indexerUrl,
        address: followed.sender,
        signal: controller.signal,
      });
      const item = findBridgeTxBySentHash(history, followed.hash);
      if (item && (item.status === "failed" || item.successful_call === false)) {
        return {
          status: "failed",
          message: `The bridge could not pay this withdrawal out on ${route.source.name}.`,
        };
      }
      return item?.status === "relayed"
        ? { status: "paid", receivedHash: item.received_tx_hash || undefined }
        : undefined;
    };

    /** The order API's word on an Order withdrawal: only its single-order read names the fill. */
    const readOrder = async (): Promise<Delivery | undefined> => {
      const baseUrl = route.orderApiUrl;
      if (!baseUrl) return undefined;
      const originChainId = route.destination.id;
      const sentHash = followed.hash.toLowerCase();
      // The API lists an order opened on Fluent under its sender's lowercase text today; the
      // checksummed text is asked for too, so the order is found if that changes.
      let order: OrderDeposit | undefined;
      for (const senderText of ["lowercase", "checksum"] as const) {
        const orders = await getOrderDeposits({
          baseUrl,
          sender: followed.sender,
          originChainId,
          senderText,
          signal: controller.signal,
        });
        order = orders.find((candidate) => candidate.openTxHash === sentHash);
        if (order) break;
      }
      if (order?.status === "cancelled") {
        return { status: "failed", message: "The order was cancelled before a solver filled it." };
      }
      if (order?.status !== "filled") return undefined;
      const filled = await getOrderDeposit({
        baseUrl,
        originChainId,
        orderId: order.orderId,
        signal: controller.signal,
      }).catch(() => null);
      return { status: "paid", receivedHash: filled?.fillTxHash };
    };

    /** What is known of the payout from whoever lists it; `undefined` while nothing is. */
    const readDelivery = async (): Promise<Delivery | undefined> => {
      // Nothing lists the fast path: its payout is known by the recipient's balance alone.
      if (followed.via === "fast-path") return undefined;
      try {
        return await (followed.via === "order" ? readOrder() : readIndexer());
      } catch (error) {
        if (!controller.signal.aborted) debugError("[FluentBridge] delivery read failed", error);
        return undefined;
      }
    };

    const poll = async () => {
      if (reading) return;
      reading = true;
      try {
        if (awaitingReceivedHash) {
          if (attemptsLeft-- <= 0) {
            clearInterval(timer);
            return;
          }
          const receivedHash = (await readDelivery())?.receivedHash;
          if (active && receivedHash) {
            commit(subjectKey, { phase: "settled", withdrawal: followed, receivedHash });
          }
          return;
        }

        const delivery = await readDelivery();
        if (!active) return;
        if (delivery?.status === "failed") {
          track("bridge_withdrawal_failed", {
            reason: followed.via === "order" ? "order_cancelled" : "bridge_failed",
          });
          commit(subjectKey, {
            phase: "failed",
            withdrawal: followed,
            message: delivery.message ?? "The withdrawal was not paid out.",
          });
          return;
        }
        if (delivery?.status === "paid") {
          commit(subjectKey, {
            phase: "settled",
            withdrawal: followed,
            receivedHash: delivery.receivedHash,
          });
          return;
        }

        // A read that fails is not an answer: the next poll asks again.
        const balance = await readBalance().catch(() => undefined);
        if (!active || balance === undefined) return;
        if (followed.baseline === undefined) {
          // Committing the baseline restarts this effect, which reads the arrival.
          commit(subjectKey, {
            phase: "relaying",
            withdrawal: { ...followed, baseline: balance },
          });
        } else if (hasPayoutArrived(followed, balance)) {
          commit(subjectKey, { phase: "settled", withdrawal: followed });
        }
      } finally {
        reading = false;
      }
    };

    const timer = setInterval(() => void poll(), FLUENT_WITHDRAWAL_POLL_MS);
    void poll();
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [awaitingReceivedHash, clients, commit, followed, route, subjectKey, track]);

  const [slow, setSlow] = useState(false);
  const relayingSince = relaying?.startedAt;
  const relayingVia = relaying?.via;
  useEffect(() => {
    if (relayingSince === undefined) {
      setSlow(false);
      return;
    }
    const left =
      relayingSince + FLUENT_WITHDRAWAL_SLOW_AFTER_MS[relayingVia ?? "bridge"] - Date.now();
    setSlow(left <= 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setSlow(true), left);
    return () => clearTimeout(timer);
  }, [relayingSince, relayingVia]);

  const dropDraft = useCallback(() => setDraft(undefined), []);
  const reset = useCallback(() => {
    setDraft(undefined);
    commit(subjectRef.current, { phase: "idle" });
  }, [commit]);

  const available = Boolean(route?.withdrawal);
  const { account } = widget;
  return useMemo(
    () => ({
      state,
      slow,
      available,
      account,
      gasSymbol,
      draft,
      send,
      dropDraft,
      reset,
    }),
    [state, slow, available, account, gasSymbol, draft, send, dropDraft, reset],
  );
}
