import { useCallback, useMemo, useRef } from "react";
import { createPublicClient, type Address, type Chain, type Hash, type PublicClient } from "viem";

import type { FluentAnalyticsTrack } from "../../core/analytics";
import { debugWarn } from "../../core/debugLogger";
import { createFluentRpcTransport } from "../../core/rpc";
import type { FluentExternalWalletState } from "../../core/types";
import {
  createFluentBatchOp,
  onFinalBroadcast,
  type FluentBatchApi,
  type FluentBatchOperationExecuteOptions,
  type FluentBatchOperationInput,
  type FluentBatchOperationReview,
  type FluentSigningMode,
  type FluentEncodedBatchCall,
  type FluentExecuteResult,
  type FluentWidgetAccount,
  type FluentWidgetGasPayment,
  normalizeSigningMode,
} from "../batchOperation";
import { createFluentSignApi, type FluentSignatureReview } from "../signRequest";
import { sendCallsViaExternalWallet } from "../sendCallsViaExternalWallet";
import type { useFluentZeroDevAccount } from "../zerodevSession";
import { walletReviewMessage, walletReviewTypedData } from "../../core/sessionConsentWindow";
import type { SessionKeyAuth, SessionKeyOperation } from "./useSessionKeyAuth";

/** Smart-account fields the execution path uses. */
type SmartAccountForExecution = Pick<
  ReturnType<typeof useFluentZeroDevAccount>,
  "sendCalls" | "smartAccountReady" | "ensureExecutionReady" | "kernel"
>;

/**
 * Whether what `options` ask for is paid by the App's Sponsorship with estimated gas, the one way
 * both a session key and the Wallet Review send. What the widget chose without the App, a Gas
 * token or the person's Quick sign, is not asked: neither applies to the App account.
 */
function appSponsorshipPays(
  options: FluentBatchOperationExecuteOptions = {},
  defaultSponsorship?: "auto" | "never",
): boolean {
  const { gasPayment, userOperationGas } = options;
  return (
    (gasPayment?.symbol ?? "ETH") === "ETH" &&
    (gasPayment?.sponsorship ?? defaultSponsorship) !== "never" &&
    userOperationGas === undefined
  );
}

/**
 * Returns the Widget API (`FluentBatchApi`). `createBatchOp().execute()` sends a Batch operation
 * as one atomic user operation from the Fluent ID once its smart account is ready, and otherwise
 * as one native-gas transaction per call from a connected External wallet; `signMessage` and
 * `signTypedData` sign for the Widget account. An App does not branch on the account type.
 */
export function useWidgetExecution(params: {
  chain: Chain;
  fluentAccountReady: boolean;
  wallet: FluentExternalWalletState | null;
  smartAccount: SmartAccountForExecution;
  widgetAccount: FluentWidgetAccount;
  defaultSigningMode: FluentSigningMode;
  selectedGasPaymentToken: FluentWidgetGasPayment;
  defaultSponsorship?: "auto" | "never";
  /** The config's `sponsorshipUrl`, which an operation of the App account is sponsored at. */
  sponsorshipUrl?: string;
  /** Config's `quickSign.whitelistAddresses`, already lowercased by the resolver. */
  quickSignWhitelist?: readonly Address[];
  confirmBatchOperation: (operation: FluentBatchOperationReview) => Promise<void>;
  confirmSignature: (review: FluentSignatureReview) => Promise<void>;
  refreshBalances: () => void;
  track: FluentAnalyticsTrack;
  /**
   * With the session key opt-in, the error a Batch operation asking for a Gas payment or gas limits
   * of its own rejects with, and every Batch operation or signature while `appAccountExecution` or
   * `appAccountSign` is missing, unless the Widget account is an External wallet; `null` with it off.
   */
  appAccountRefusal?: (() => Promise<Error>) | null;
  /**
   * With the session key opt-in, executes a Batch operation of the App account; called inside
   * `execute()` before any await, so a consent window it opens stays within the person's click.
   */
  appAccountExecution?: ((operation: SessionKeyOperation) => Promise<FluentExecuteResult>) | null;
  /**
   * With the session key opt-in, `requestConsent()` for the App account; called before any await,
   * so the consent window it opens stays within the person's click.
   */
  appAccountConsent?: (() => Promise<void>) | null;
  /**
   * With the session key opt-in, signs for the App account in the Wallet Review; called before any
   * await, so the window it opens stays within the person's click.
   */
  appAccountSign?: SessionKeyAuth["sign"] | null;
}): FluentBatchApi {
  const {
    chain,
    fluentAccountReady,
    wallet,
    smartAccount,
    widgetAccount,
    defaultSigningMode,
    selectedGasPaymentToken,
    defaultSponsorship,
    sponsorshipUrl = "",
    quickSignWhitelist,
    confirmBatchOperation,
    confirmSignature,
    refreshBalances,
    track: trackEvent,
    appAccountRefusal = null,
    appAccountExecution = null,
    appAccountConsent = null,
    appAccountSign = null,
  } = params;

  // A new value each time another Widget account is shown, so that an operation built while one
  // account was shown never runs after another one was, even once the first is shown again. Set
  // during render: the API built in the same render must capture it.
  const accountKey = `${widgetAccount.type}:${widgetAccount.address ?? ""}`;
  const shownAccount = useRef({ key: accountKey });
  if (shownAccount.current.key !== accountKey) shownAccount.current = { key: accountKey };

  // Waits for the receipts of an External wallet's transactions.
  const eoaPublicClient = useMemo<PublicClient>(
    () => createPublicClient({ chain, transport: createFluentRpcTransport(chain) }),
    [chain],
  );

  // Called once an operation is included: analytics that throw must not cost the App its result.
  const track = useCallback(
    (...event: Parameters<FluentAnalyticsTrack>) => {
      try {
        trackEvent(...event);
      } catch (error) {
        debugWarn("[fluent widget] analytics failed", error);
      }
    },
    [trackEvent],
  );

  const sendCalls = useCallback(
    async (
      calls: FluentEncodedBatchCall[],
      options: FluentBatchOperationExecuteOptions & { [onFinalBroadcast]?: (hash: Hash) => void },
      readyAccount?: unknown,
    ): Promise<FluentExecuteResult> => {
      // `fluentAccountReady` is this render's value: `execute()` awaits `ensureReady` and sends
      // with the flag still `false`. `readyAccount` is the kernel that await built, so a Fluent
      // account exists whenever it is set.
      if (fluentAccountReady || readyAccount) {
        const { hash, receipt, userOpHash, sponsored, sponsorshipReason, paymaster, timing } =
          await smartAccount.sendCalls(calls, options, readyAccount);
        track("wallet_gas_sponsored", { sponsored, reason: sponsorshipReason });
        refreshBalances();
        // `timing` is carried, not recomputed: the smart-account path is the only one that can
        // see the signing boundary, and this result is rebuilt field by field — so a field left
        // out here is a field no caller ever receives.
        return {
          hash,
          receipt,
          userOpHash,
          hashes: [hash],
          atomic: true,
          sponsored,
          paymaster,
          timing,
        };
      }
      if (wallet?.connected && wallet.walletClient) {
        const result = await sendCallsViaExternalWallet(
          calls,
          wallet,
          chain,
          eoaPublicClient,
          options[onFinalBroadcast],
        );
        refreshBalances();
        return result;
      }
      throw new Error("No Fluent account is available to execute this operation");
    },
    [
      wallet,
      chain,
      eoaPublicClient,
      fluentAccountReady,
      refreshBalances,
      smartAccount.sendCalls,
      track,
    ],
  );

  const createBatchOp = useCallback(
    (input: FluentBatchOperationInput) =>
      createFluentBatchOp(input, {
        account: widgetAccount,
        smartAccountReady: smartAccount.smartAccountReady,
        ensureReady: smartAccount.ensureExecutionReady,
        defaultSigningMode,
        defaultGasPayment: selectedGasPaymentToken,
        defaultSponsorship,
        quickSignWhitelist,
        confirm: confirmBatchOperation,
        sendCalls,
      }),
    [
      widgetAccount,
      smartAccount.smartAccountReady,
      smartAccount.ensureExecutionReady,
      sendCalls,
      defaultSigningMode,
      selectedGasPaymentToken,
      confirmBatchOperation,
      defaultSponsorship,
      quickSignWhitelist,
    ],
  );

  // Signatures follow Quick sign as Batch operations do: Silent mode with no Review, else the
  // Review and Prompt mode. Only the root Signer signs for a Fluent ID (see `signRequest`).
  const signApi = useMemo(
    () =>
      createFluentSignApi({
        account: widgetAccount,
        // The page asking, for the Review to show. A server render reaches no Review, since
        // `confirm` is a person's answer to a dialog, and the first client render recomputes this.
        origin: typeof window === "undefined" ? "" : window.location.origin,
        silentSigning: defaultSigningMode === "silent",
        confirm: confirmSignature,
        ensureReady: async (options) => {
          const kernel = await smartAccount.ensureExecutionReady(options);
          return {
            signerSource: kernel.signerSource,
            account: {
              signMessage: (params) => kernel.account.signMessage(params),
              signTypedData: (typedData) => kernel.account.signTypedData(typedData),
            },
          };
        },
        wallet: wallet?.connected ? wallet : undefined,
      }),
    [
      widgetAccount,
      defaultSigningMode,
      confirmSignature,
      smartAccount.ensureExecutionReady,
      wallet,
    ],
  );

  // Decided when the API is built, so an operation captured now stays the App account's after the
  // account changes: nothing it started reaches a Review, the root Signer or an External wallet.
  const refuseAppAccount = widgetAccount.type === "eoa" ? null : appAccountRefusal;
  const executeAppOperation = widgetAccount.type === "eoa" ? null : appAccountExecution;
  const signForAppAccount = widgetAccount.type === "eoa" ? null : appAccountSign;
  return useMemo<FluentBatchApi>(() => {
    const api: FluentBatchApi = {
      account: widgetAccount,
      signingMode: defaultSigningMode,
      gasPayment: selectedGasPaymentToken,
      createBatchOp,
      ...signApi,
      // Direct login and an External wallet act without a Session grant.
      requestConsent: async () => {},
    };
    if (!refuseAppAccount) return api;
    const refuse = async (): Promise<never> => {
      throw await refuseAppAccount();
    };
    const shown = shownAccount.current;
    return {
      ...api,
      createBatchOp: (input) => {
        const operation = createBatchOp(input);
        if (!executeAppOperation) return { ...operation, execute: refuse };
        // Kept apart from the operation the App holds: what it changes there is never sent.
        const encodedCalls = operation.encodedCalls.map(({ to, value, data }) => ({
          to,
          value,
          data,
        }));
        return {
          ...operation,
          // Not an async function: a consent window opens in the caller's own task, its click.
          execute: (options) => {
            if (!appSponsorshipPays(options, defaultSponsorship)) return refuse();
            const signal = options?.signal;
            return executeAppOperation({
              encodedCalls,
              // Only an omitted mode is silent: a JavaScript host's unknown one gets the Review.
              confirmation:
                options?.confirmation === undefined
                  ? "silent"
                  : normalizeSigningMode(options.confirmation),
              chain,
              sponsorshipUrl,
              isCurrent: () => shownAccount.current === shown && !signal?.aborted,
              signal,
            }).then((result) => {
              track("wallet_gas_sponsored", { sponsored: result.sponsored });
              refreshBalances();
              return result;
            });
          },
        };
      },
      // Not async functions: the Wallet Review opens in the caller's own task, its click.
      signMessage: signForAppAccount
        ? ({ message }) => signForAppAccount({ message: walletReviewMessage(message) })
        : refuse,
      signTypedData: signForAppAccount
        ? (typedData) => signForAppAccount({ typed_data: walletReviewTypedData(typedData) })
        : refuse,
      requestConsent: appAccountConsent ?? refuse,
    };
  }, [
    widgetAccount,
    defaultSigningMode,
    selectedGasPaymentToken,
    createBatchOp,
    signApi,
    refuseAppAccount,
    executeAppOperation,
    signForAppAccount,
    appAccountConsent,
    defaultSponsorship,
    chain,
    sponsorshipUrl,
    track,
    refreshBalances,
  ]);
}
