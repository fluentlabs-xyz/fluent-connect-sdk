import { useMemo } from "react";
import { isAddress, type Address } from "viem";

import type { FluentWidgetStatus } from "../../core/types";
import type { FluentAccountType, FluentWidgetAccount } from "../batchOperation";

/** Smart-account fields the derivation reads (subset of `useFluentZeroDevAccount`). */
export type WidgetSmartAccountState = {
  smartAccountReady: boolean;
  smartAccountAddress?: Address;
  error?: Error | null;
  privyReady: boolean;
  privyAuthenticated: boolean;
  embeddedWalletCount: number;
};

/** External wallet fields the derivation reads. */
export type WidgetExternalWalletSnapshot = {
  connected: boolean;
  address?: string;
  hasWalletClient: boolean;
  reconnecting?: boolean;
};

export type DeriveWidgetAccountInput = {
  smartAccount: WidgetSmartAccountState;
  wallet: WidgetExternalWalletSnapshot | null;
  sessionSmartAccountAddress?: string;
  /**
   * The live Privy session is an External wallet's, the kind `linkX()` makes through SIWE, and
   * not a Fluent ID's. No smart account follows such a session, so it is never a login in
   * flight: with the wallet connected the account is the External wallet, and with none the
   * status is `disconnected`, never `connecting`. `FluentWidgetContent` derives it from the
   * restored Privy user and the stored session, so a reload reads the same. Defaults to `false`.
   */
  walletUserPrivySession?: boolean;
  /**
   * The App's session under the session key opt-in, present only with it on: whether it has been
   * restored, its App account, and whether that account cannot open a consent yet
   * (`consentUnavailable`, defaults to `false`): the App's policy is not read or has no active
   * rules, or the browser has not shown that it keeps a session key. It stands in for the Fluent
   * ID: restoring until it is read, connected while it has an account, and ready to execute once a
   * consent can open, with or without a Session grant. The App account's first covered Batch
   * operation opens the wallet's consent itself.
   */
  sessionKeyAccount?: { restored: boolean; address?: Address; consentUnavailable?: boolean };
};

export type DerivedWidgetAccount = {
  widgetAccount: FluentWidgetAccount;
  fluentAccountAddress?: string;
  connectedAddress?: string;
  accountMenuAddress?: string;
  /**
   * `accountMenuAddress` is the External wallet's, not the Fluent ID's. Anything
   * else the menu shows about "this account" — the avatar above all — has to
   * follow the same account, or the header names one account and pictures
   * another.
   */
  accountMenuIsExternalWallet: boolean;
  fluentAccountReady: boolean;
  /**
   * A Fluent ID is the Widget account or is on its way to being it: its smart account is ready,
   * or the stored Widget session names one that Privy has restored or has not answered for yet.
   * A connected External wallet is then not the Widget account, whatever state the smart account
   * is in: it funds Deposits, and nothing executes or signs in through it.
   */
  fluentIdTakesPrecedence: boolean;
  hasConnectedAccount: boolean;
  connecting: boolean;
  status: FluentWidgetStatus;
};

/**
 * Derives the widget's account model from the smart account, the External wallet and the stored
 * session. Kept free of React so the readiness rules (`hasConnectedAccount`, `connecting`,
 * `widgetAccount`) are testable without a DOM; `useWidgetAccount` memoizes it.
 */
export function deriveWidgetAccount(input: DeriveWidgetAccountInput): DerivedWidgetAccount {
  const {
    smartAccount,
    wallet,
    sessionSmartAccountAddress,
    walletUserPrivySession = false,
    sessionKeyAccount,
  } = input;
  const appAccountAddress = sessionKeyAccount?.address;

  const fluentAccountAddress = sessionKeyAccount
    ? appAccountAddress
    : (smartAccount.smartAccountAddress ?? sessionSmartAccountAddress);
  // A connector may report connected before its account data is available, and an External
  // wallet without a valid address of its own is not an account.
  const externalAddress =
    wallet?.connected && wallet.address && isAddress(wallet.address, { strict: false })
      ? wallet.address
      : undefined;
  const externalConnected = Boolean(externalAddress);
  // Keep the Fluent ID on show when an External wallet funds a Deposit. Without a Fluent ID,
  // the validated External wallet is the displayed account.
  const connectedAddress = fluentAccountAddress ?? externalAddress;
  const accountMenuIsExternalWallet = externalConnected && !fluentAccountAddress;
  const accountMenuAddress = connectedAddress;

  const localPrivySignerReady = Boolean(
    smartAccount.privyReady &&
      smartAccount.privyAuthenticated &&
      smartAccount.embeddedWalletCount > 0,
  );
  const fluentAccountReady = Boolean(
    smartAccount.smartAccountReady && smartAccount.smartAccountAddress && localPrivySignerReady,
  );
  // The stored session is the widget's record of a Fluent ID login, stale once Privy has settled
  // signed out or on an External wallet's own session. Without one, as while a wallet's owner
  // logs in to a first Fluent ID, the wallet stays the account until the smart account is ready.
  const storedFluentIdLive = Boolean(
    sessionSmartAccountAddress &&
      (!smartAccount.privyReady || (smartAccount.privyAuthenticated && !walletUserPrivySession)),
  );
  const fluentIdTakesPrecedence = sessionKeyAccount
    ? Boolean(appAccountAddress)
    : fluentAccountReady || storedFluentIdLive;
  // Beside a Fluent ID the wallet only funds a Deposit: as the account it would execute and
  // sign in for an address the person is not shown.
  const externalIsAccount = externalConnected && !fluentIdTakesPrecedence;
  const hasConnectedAccount = Boolean(externalIsAccount || fluentAccountReady || appAccountAddress);
  // The window between Privy signing in and the ZeroDev smart account being ready, which the
  // button shows as pending. Not for a wallet user's Privy session: no smart account follows
  // it, so nothing would resolve that `connecting`.
  const connecting = Boolean(
    !sessionKeyAccount &&
      !hasConnectedAccount &&
      smartAccount.privyAuthenticated &&
      !walletUserPrivySession &&
      !smartAccount.error,
  );

  // A returning user's session, neither confirmed nor ruled out: apart from `disconnected` so an
  // App does not flash Connect at a signed-in person. Keyed on signals that resolve, not on a
  // stored session, which would pin a stale one to `restoring` once Privy settles unauthenticated.
  const restoring = Boolean(
    !hasConnectedAccount &&
      !connecting &&
      !smartAccount.error &&
      ((sessionKeyAccount ? !sessionKeyAccount.restored : !smartAccount.privyReady) ||
        wallet?.reconnecting),
  );

  const status: FluentWidgetStatus = hasConnectedAccount
    ? "connected"
    : connecting
      ? "connecting"
      : restoring
        ? "restoring"
        : "disconnected";

  // A Fluent ID takes precedence; otherwise a connected External wallet executes, without
  // atomic batches or Gas token fees.
  const externalReady = Boolean(externalIsAccount && wallet?.hasWalletClient);
  const type: FluentAccountType | undefined =
    fluentAccountReady || appAccountAddress ? "smart" : externalIsAccount ? "eoa" : undefined;
  const executionReady = Boolean(
    fluentAccountReady ||
      externalReady ||
      (appAccountAddress && !sessionKeyAccount?.consentUnavailable),
  );
  const connected = Boolean(externalIsAccount || executionReady || appAccountAddress);

  const widgetAccount: FluentWidgetAccount = {
    address: (type === "eoa" ? externalAddress : fluentAccountAddress) as Address | undefined,
    connected,
    executionReady,
    type,
    capabilities: {
      atomicBatch: type === "smart",
      erc20Gas: type === "smart",
    },
    executionStatus: executionReady
      ? "ready"
      : !connected
        ? "disconnected"
        : smartAccount.error
          ? "error"
          : "unavailable",
    executionError: smartAccount.error?.message,
  };

  return {
    widgetAccount,
    fluentAccountAddress,
    connectedAddress,
    accountMenuAddress,
    accountMenuIsExternalWallet,
    fluentAccountReady,
    fluentIdTakesPrecedence,
    hasConnectedAccount,
    connecting,
    status,
  };
}

/**
 * What the widget shows a connected person, kept apart from the account model
 * itself: addresses to label the button and the drawer header with, and the
 * session that says who they are.
 */
export type ConnectedPresentation = {
  sessionUserId?: string;
  sessionSmartAccountAddress?: string;
  fluentAccountAddress?: string;
  connectedAddress?: string;
  accountMenuAddress?: string;
  walletConnected: boolean;
};

/**
 * The last connected presentation and the one to hold, kept above the keyed `PrivyProvider`, like
 * the Auth token cache and the User settings state, so it outlives the rebuild a Network change
 * makes.
 */
export type ConnectedPresentationState = {
  /** The last render on which an account really was connected. */
  connected: ConnectedPresentation | null;
  /**
   * The presentation `presentWidgetAccount` holds while the account is absent, or `null`. The
   * widget clears it on connect, on disconnect and at sign-out, and sets it nowhere, so no hold
   * engages.
   */
  rebuilding: ConnectedPresentation | null;
};

export function createConnectedPresentationState(): ConnectedPresentationState {
  return { connected: null, rebuilding: null };
}

export type PresentedWidgetAccount = DerivedWidgetAccount & {
  /** What the connect button treats as an External wallet connection. */
  walletConnected: boolean;
};

/** Returns the snapshot to remember for a render on which the account is connected. */
export function captureConnectedPresentation(params: {
  derived: DerivedWidgetAccount;
  walletConnected: boolean;
  sessionUserId?: string;
  sessionSmartAccountAddress?: string;
}): ConnectedPresentation {
  const { derived, walletConnected, sessionUserId, sessionSmartAccountAddress } = params;
  return {
    sessionUserId,
    sessionSmartAccountAddress,
    fluentAccountAddress: derived.fluentAccountAddress,
    connectedAddress: derived.connectedAddress,
    accountMenuAddress: derived.accountMenuAddress,
    walletConnected,
  };
}

/**
 * Returns the account as the button, the drawer and the App's render context see it: `derived`,
 * with `rebuilding` filling in a connected presentation while the account is absent. The hold
 * ends when the account arrives, the smart account fails (`failed`), or the session stops naming
 * the person `rebuilding` was taken for, as a sign-out does.
 *
 * Presentation only: `fluentAccountReady` and `widgetAccount` stay as derived, so nothing
 * executes against an account that is not there.
 */
export function presentWidgetAccount(params: {
  derived: DerivedWidgetAccount;
  walletConnected: boolean;
  /** `ConnectedPresentationState.rebuilding`. */
  rebuilding: ConnectedPresentation | null;
  sessionUserId?: string;
  sessionSmartAccountAddress?: string;
  /** The smart account failed: the account is not coming back. */
  failed?: boolean;
}): PresentedWidgetAccount {
  const {
    derived,
    walletConnected,
    rebuilding,
    sessionUserId,
    sessionSmartAccountAddress,
    failed,
  } = params;

  const held =
    rebuilding !== null &&
    !derived.hasConnectedAccount &&
    !failed &&
    rebuilding.sessionUserId === sessionUserId &&
    rebuilding.sessionSmartAccountAddress === sessionSmartAccountAddress;
  if (!held) return { ...derived, walletConnected };

  return {
    ...derived,
    hasConnectedAccount: true,
    connecting: false,
    status: "connected",
    // An address the account already knows wins (the session hydrates synchronously); the
    // snapshot only fills the gaps, so the button keeps its label instead of "Connected".
    fluentAccountAddress: derived.fluentAccountAddress ?? rebuilding.fluentAccountAddress,
    connectedAddress: derived.connectedAddress ?? rebuilding.connectedAddress,
    accountMenuAddress: derived.accountMenuAddress ?? rebuilding.accountMenuAddress,
    walletConnected: walletConnected || rebuilding.walletConnected,
  };
}

/** Returns {@link deriveWidgetAccount}'s result, memoized on the fields it reads. */
export function useWidgetAccount(input: DeriveWidgetAccountInput): DerivedWidgetAccount {
  const { sessionSmartAccountAddress, walletUserPrivySession = false } = input;
  const sessionKeyOn = input.sessionKeyAccount !== undefined;
  const sessionKeyRestored = input.sessionKeyAccount?.restored ?? false;
  const sessionKeyAddress = input.sessionKeyAccount?.address;
  const sessionKeyConsentUnavailable = input.sessionKeyAccount?.consentUnavailable ?? false;
  const {
    smartAccountReady,
    smartAccountAddress,
    error,
    privyReady,
    privyAuthenticated,
    embeddedWalletCount,
  } = input.smartAccount;
  const hasWallet = input.wallet !== null;
  const { connected = false, address, hasWalletClient = false, reconnecting } = input.wallet ?? {};
  // Rebuilt from the fields: a caller may pass a new object with the same fields on any render.
  return useMemo(
    () =>
      deriveWidgetAccount({
        smartAccount: {
          smartAccountReady,
          smartAccountAddress,
          error,
          privyReady,
          privyAuthenticated,
          embeddedWalletCount,
        },
        wallet: hasWallet ? { connected, address, hasWalletClient, reconnecting } : null,
        sessionSmartAccountAddress,
        walletUserPrivySession,
        sessionKeyAccount: sessionKeyOn
          ? {
              restored: sessionKeyRestored,
              address: sessionKeyAddress,
              consentUnavailable: sessionKeyConsentUnavailable,
            }
          : undefined,
      }),
    [
      sessionKeyOn,
      sessionKeyRestored,
      sessionKeyAddress,
      sessionKeyConsentUnavailable,
      smartAccountReady,
      smartAccountAddress,
      error,
      privyReady,
      privyAuthenticated,
      embeddedWalletCount,
      hasWallet,
      connected,
      address,
      hasWalletClient,
      reconnecting,
      sessionSmartAccountAddress,
      walletUserPrivySession,
    ],
  );
}
