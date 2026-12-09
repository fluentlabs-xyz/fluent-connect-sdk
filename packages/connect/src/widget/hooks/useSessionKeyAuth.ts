import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { FluentAuthError } from "../../core/authToken";
import { debugWarn } from "../../core/debugLogger";
import {
  completeWalletLogin,
  endAppSession,
  ensureSessionKey,
  getAppAuthToken,
  readAppCredentials,
  readSessionEnd,
  requireWebLocks,
  subscribeAppCredentials,
} from "../../core/sessionCredentials";
import {
  createSessionKey,
  probeSessionKeyStorage,
  sessionKeySlot,
} from "../../core/sessionKeyStore";
import {
  consumeWalletLoginCallback,
  type FluentWalletLoginMethod,
  prepareWalletLogin,
} from "../../core/sessionLogin";

/** What the session key opt-in needs from the resolved config. */
export type SessionKeySettings = {
  appId: string;
  publicApiUrl: string;
  renewalOffsetSeconds: number;
  chainId: number;
  redirectUri: string;
  walletLoginUrl: string;
};

/** The App's session under the session key opt-in, as the widget reads and drives it. */
export type SessionKeyAuth = {
  /** Whether the session this browser holds, or a callback in the URL, has been read yet. */
  restored: boolean;
  /** The App account of the session, while there is one. */
  account: `0x${string}` | undefined;
  /** Why the last Wallet login callback could not be completed, or `null`. */
  loginError: string | null;
  /**
   * Stores a new session key for this login attempt, beside the key of any session still held,
   * and navigates to the wallet's login page.
   *
   * @throws `FluentAuthError` with `code` `unsupported_host` when the browser cannot keep the
   * key or the attempt, or has no Web Locks; the page is not left then.
   */
  startLogin: (method: FluentWalletLoginMethod) => Promise<void>;
  /** The render context's `getAuthToken()` for the App account. */
  getAuthToken: () => Promise<string>;
  /** Ends the App's session; rejects after the local cleanup when a remote step failed. */
  endSession: () => Promise<void>;
  /**
   * The error every signature and Batch operation of the App account rejects with:
   * `consent_required`, or `unsupported_host` in a browser that cannot keep a session key.
   */
  refusal: () => Promise<FluentAuthError>;
};

/** Whether this browser keeps IndexedDB writes, probed once per page. */
let durableStorage: Promise<boolean> | null = null;

function hasDurableStorage(): Promise<boolean> {
  durableStorage ??= probeSessionKeyStorage();
  return durableStorage;
}

function unsupportedHost(): FluentAuthError {
  return new FluentAuthError(
    "unsupported_host",
    "This browser cannot keep a session key: IndexedDB is unavailable, refused or does not keep writes.",
  );
}

/**
 * Returns the App's session under the session key opt-in, or `null` when `settings` is `null`.
 * On mount it completes a Wallet login callback the URL carries for this App, or restores the
 * stored session of the App on its chain and keeps its session key usable; afterwards it follows
 * the session as this page and the origin's other tabs change it.
 */
export function useSessionKeyAuthState(settings: SessionKeySettings | null): SessionKeyAuth | null {
  const appId = settings?.appId;
  const publicApiUrl = settings?.publicApiUrl ?? "";
  const renewalOffsetSeconds = settings?.renewalOffsetSeconds ?? 0;
  const chainId = settings?.chainId ?? 0;
  const redirectUri = settings?.redirectUri ?? "";
  const walletLoginUrl = settings?.walletLoginUrl ?? "";
  const [snapshot, setSnapshot] = useState<{ appId?: string; restored: boolean }>({
    restored: false,
  });
  const [account, setAccount] = useState<`0x${string}` | undefined>(undefined);
  const [loginError, setLoginError] = useState<string | null>(null);

  useEffect(() => {
    if (!appId) return;
    let live = true;
    const sync = () => {
      if (live) setAccount(readAppCredentials(appId, chainId)?.account);
    };
    const unsubscribe = subscribeAppCredentials(appId, chainId, sync);
    void (async () => {
      try {
        const callback = consumeWalletLoginCallback({ appId, redirectUri });
        if (callback) await completeWalletLogin({ appId, chainId, publicApiUrl, callback });
        else if (readAppCredentials(appId, chainId)) await ensureSessionKey(appId, chainId);
      } catch (error) {
        debugWarn("[fluent widget] the Wallet login could not be completed", error);
        if (live) setLoginError(error instanceof Error ? error.message : "The login failed.");
      }
      if (!live) return;
      sync();
      setSnapshot({ appId, restored: true });
    })();
    return () => {
      live = false;
      unsubscribe();
    };
  }, [appId, chainId, publicApiUrl, redirectUri]);

  const startLogin = useCallback(
    async (method: FluentWalletLoginMethod) => {
      if (!appId) return;
      if (!(await hasDurableStorage())) throw unsupportedHost();
      requireWebLocks();
      const { url, attemptId } = await prepareWalletLogin({
        appId,
        method,
        redirectUri,
        walletLoginUrl,
        sessionEnd: readSessionEnd(appId, chainId),
      });
      await createSessionKey(sessionKeySlot(appId, chainId, attemptId));
      setLoginError(null);
      window.location.assign(url);
    },
    [appId, chainId, redirectUri, walletLoginUrl],
  );

  const getAuthToken = useCallback(async () => {
    if (!appId || !(await hasDurableStorage())) throw unsupportedHost();
    return getAppAuthToken({ appId, chainId, publicApiUrl, renewalOffsetSeconds });
  }, [appId, chainId, publicApiUrl, renewalOffsetSeconds]);

  const endSession = useCallback(async () => {
    if (!appId) return;
    await endAppSession({ appId, publicApiUrl, renewalOffsetSeconds, chainId });
  }, [appId, chainId, publicApiUrl, renewalOffsetSeconds]);

  const refusal = useCallback(
    async () =>
      (await hasDurableStorage())
        ? new FluentAuthError(
            "consent_required",
            "Signing for the App account needs the wallet's consent to its session key, which this release does not ask for yet.",
          )
        : unsupportedHost(),
    [],
  );

  // A snapshot of another App is not this one's: a new `appId` restores again.
  const restored = snapshot.restored && snapshot.appId === appId;
  return useMemo(
    () =>
      appId
        ? {
            restored,
            account: restored ? account : undefined,
            loginError,
            startLogin,
            getAuthToken,
            endSession,
            refusal,
          }
        : null,
    [appId, restored, account, loginError, startLogin, getAuthToken, endSession, refusal],
  );
}

/** The session key opt-in of the enclosing widget, or `null` with it off. */
export const SessionKeyAuthContext = createContext<SessionKeyAuth | null>(null);

/** Returns the enclosing widget's session key opt-in, or `null` with it off. */
export function useSessionKeyAuth(): SessionKeyAuth | null {
  return useContext(SessionKeyAuthContext);
}
