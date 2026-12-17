import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { toast } from "../../components/ui/toast";
import { FluentAuthError } from "../../core/authToken";
import { debugLog, debugWarn } from "../../core/debugLogger";
import {
  openSessionConsent,
  type SessionConsent,
  type SessionConsentRequest,
} from "../../core/sessionConsentWindow";
import {
  executeSessionCalls,
  forgetSessionOperations,
  type SessionExecutionContext,
  type SessionExecutionEnvironment,
} from "../../core/sessionExecution";
import { fetchSessionGrant, readSessionGrant, storeSessionGrant } from "../../core/sessionGrant";
import {
  fetchAppSessionMetadata,
  isSessionGrantReadyForChain,
  readActiveSessionRules,
} from "../../core/sessionGrantManifest";
import {
  type SessionGrant,
  type SessionGrantRule,
  sessionRulesCover,
  verifySessionGrant,
} from "../../core/sessionGrantPolicy";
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
  deleteSessionKeys,
  loadSessionKey,
  probeSessionKeyStorage,
  sessionKeySlot,
} from "../../core/sessionKeyStore";
import {
  consumeWalletLoginCallback,
  type FluentWalletLoginMethod,
  prepareWalletLogin,
} from "../../core/sessionLogin";
import type {
  FluentBatchCallInput,
  FluentEncodedBatchCall,
  FluentExecuteResult,
} from "../batchOperation";

/** What the session key opt-in needs from the resolved config. */
export type SessionKeySettings = {
  appId: string;
  publicApiUrl: string;
  renewalOffsetSeconds: number;
  chainId: number;
  redirectUri: string;
  walletLoginUrl: string;
};

/** A Batch operation of the App account, and where it runs. */
export type SessionKeyOperation = SessionExecutionEnvironment & {
  /** The calls as the App gave them, and the same calls encoded. */
  calls: readonly FluentBatchCallInput[];
  encodedCalls: readonly FluentEncodedBatchCall[];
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
   * and navigates to the wallet's login page. Once `isCurrent` answers `false`, the attempt is
   * dropped: it stores no attempt and does not leave the page.
   *
   * @throws `FluentAuthError` with `code` `unsupported_host` when the browser cannot keep the
   * key or the attempt, or has no Web Locks, and an `Error` when IndexedDB does not answer a step
   * within `WALLET_LOGIN_STORAGE_TIMEOUT_MS`; the page is not left then.
   */
  startLogin: (method: FluentWalletLoginMethod, isCurrent?: () => boolean) => Promise<void>;
  /** The render context's `getAuthToken()` for the App account. */
  getAuthToken: () => Promise<string>;
  /** Ends the App's session; rejects after the local cleanup when a remote step failed. */
  endSession: () => Promise<void>;
  /**
   * The error every signature of the App account rejects with, and every Batch operation that asks
   * for more than a session key can do: `consent_required`, or `unsupported_host` in a browser
   * that cannot keep a session key.
   */
  refusal: () => Promise<FluentAuthError>;
  /**
   * The error a Batch operation of the App account rejects with while no Session grant is kept. A
   * call the App's policy covers first opens the wallet's consent window before this returns, so
   * it must be called inside the person's click: a grant the window returns is verified and kept,
   * and this operation still rejects with `consent_required`; the next one executes. A refusal or
   * a closed window gives `user_rejected` with `cause` `4001`; a blocked window `window_blocked`,
   * offering "Click to continue"; a cut opener `opener_lost`.
   */
  refuseExecution: (calls: readonly FluentBatchCallInput[]) => Promise<FluentAuthError>;
  /**
   * Executes a Batch operation of the App account with its session key under the kept Session
   * grant, silently and paid by the App's Sponsorship (`executeSessionCalls`). Rejects with
   * `refuseExecution(calls)` while no grant is kept, so it too must be called inside the person's
   * click.
   */
  execute: (operation: SessionKeyOperation) => Promise<FluentExecuteResult>;
};

/**
 * How long a wallet login waits on each IndexedDB step before it gives up with an error the
 * connect modal shows.
 */
export const WALLET_LOGIN_STORAGE_TIMEOUT_MS = 10_000;

/** Settles as `step` does, or rejects once `WALLET_LOGIN_STORAGE_TIMEOUT_MS` has passed. */
async function withinStorageTimeout<T>(step: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("This browser's storage did not answer in time. Please try again.")),
      WALLET_LOGIN_STORAGE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([step, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Leaves the page for the wallet's login; an object, so that a test can observe the call. */
export const walletNavigation = { assign: (url: string) => window.location.assign(url) };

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

function consentRequired(): FluentAuthError {
  return new FluentAuthError(
    "consent_required",
    "The App account acts only through its session key: a silent Batch operation, paid by the App's Sponsorship, that a Session grant ready for this chain covers.",
  );
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether the stored session of the App still names `account` and the session key `pubkey`. */
function sessionStillNames(appId: string, chainId: number, account: string, pubkey: string) {
  const credentials = readAppCredentials(appId, chainId);
  return Boolean(
    credentials && sameHex(credentials.account, account) && sameHex(credentials.pubkey, pubkey),
  );
}

/** The `loginError` of a Wallet login callback that came back after its attempt expired. */
const LOGIN_EXPIRED = "Your login took too long. Log in again to continue.";

/** Offers to open the App page in the browser itself, where a session key can be kept. */
function offerOpenInBrowser() {
  toast.add({
    type: "warning",
    title: "This browser cannot keep your session",
    description: "Open this page in your browser to continue.",
    actionProps: {
      children: "Open in browser",
      onClick: () => window.open(window.location.href, "_blank"),
    },
  });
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
  // The session key of the stored session, followed beside its account: a key replaced under the
  // same account ends what was asked for the old one.
  const [pubkey, setPubkey] = useState<string | undefined>(undefined);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [durable, setDurable] = useState<boolean | null>(null);
  const [rules, setRules] = useState<{ key: string; rules: SessionGrantRule[] | null } | null>(
    null,
  );
  const consent = useRef<SessionConsent | null>(null);
  /** The "Click to continue" notice of a blocked window, while it is offered. */
  const blockedNotice = useRef<string | null>(null);
  /** The session consent may be asked for now; a call or an answer of another one is dropped. */
  const activeScope = useRef<string | null>(null);

  useEffect(() => {
    if (!appId) return;
    let live = true;
    const sync = () => {
      if (!live) return;
      const credentials = readAppCredentials(appId, chainId);
      setAccount(credentials?.account);
      setPubkey(credentials?.pubkey.toLowerCase());
    };
    const unsubscribe = subscribeAppCredentials(appId, chainId, sync);
    void (async () => {
      let expired = false;
      try {
        const callback = consumeWalletLoginCallback({ appId, redirectUri });
        if (callback === "expired") {
          expired = true;
          // Shown as a toast too: the connect dialog is closed when the tab comes back.
          setLoginError(LOGIN_EXPIRED);
          toast.add({ type: "error", title: LOGIN_EXPIRED });
        } else if (callback) await completeWalletLogin({ appId, chainId, publicApiUrl, callback });
        // An expired callback still leaves the stored session to restore, so its key is repaired.
        if (callback === "expired" || !callback) {
          if (readAppCredentials(appId, chainId)) await ensureSessionKey(appId, chainId);
        }
      } catch (error) {
        debugWarn("[fluent widget] the Wallet login could not be completed", error);
        // The expiry message stays: the person's next step is to log in again either way.
        if (live && !expired) {
          setLoginError(error instanceof Error ? error.message : "The login failed.");
        }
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

  useEffect(() => {
    if (!appId) return;
    let live = true;
    void hasDurableStorage().then((value) => {
      if (live) setDurable(value);
    });
    return () => {
      live = false;
    };
  }, [appId]);

  // A snapshot of another App is not this one's: a new `appId` restores again.
  const restored = snapshot.restored && snapshot.appId === appId;
  const rulesKey = `${appId}:${chainId}:${publicApiUrl}`;
  const connected = restored ? account : undefined;

  // The App's policy, read once its account is connected, decides which calls ask for consent.
  useEffect(() => {
    if (!appId || !connected) return;
    let live = true;
    void fetchAppSessionMetadata({ publicApiUrl, appId, chainId }).then((metadata) => {
      if (live)
        setRules({ key: rulesKey, rules: readActiveSessionRules(metadata, appId, chainId) });
    });
    return () => {
      live = false;
    };
  }, [appId, chainId, publicApiUrl, rulesKey, connected]);
  const activeRules = rules?.key === rulesKey ? rules.rules : null;

  const walletOrigin = useMemo(() => {
    try {
      return new URL(walletLoginUrl).origin;
    } catch {
      return null;
    }
  }, [walletLoginUrl]);

  // A consent window outlives neither the session it asks for (App, chain, service, wallet,
  // account and key) nor this widget.
  const consentScope =
    appId && connected && pubkey
      ? `${appId}:${chainId}:${publicApiUrl}:${walletOrigin}:${connected}:${pubkey}`
      : null;
  useEffect(() => {
    if (!consentScope) return;
    activeScope.current = consentScope;
    return () => {
      activeScope.current = null;
      consent.current?.invalidate();
      consent.current = null;
      if (blockedNotice.current) toast.close(blockedNotice.current);
      blockedNotice.current = null;
    };
  }, [consentScope]);

  // A Session grant whose window return was lost is read back from the service, verified, and
  // kept only while the session still names the same account and key and the browser holds the key.
  useEffect(() => {
    if (!appId || !connected || !pubkey || !activeRules) return;
    let live = true;
    const known = { appId, account: connected, chainId, pubkey };
    const keyHeld = async () => {
      const key = await loadSessionKey(sessionKeySlot(appId, chainId));
      return (
        live &&
        key !== null &&
        sameHex(key.pubkey, pubkey) &&
        sessionStillNames(appId, chainId, connected, pubkey)
      );
    };
    const recover = async (): Promise<boolean> => {
      if (readSessionGrant({ ...known, now: nowSeconds() })) return true;
      if (!(await keyHeld())) return false;
      const authToken = await getAppAuthToken({
        appId,
        chainId,
        publicApiUrl,
        renewalOffsetSeconds,
      });
      if (!live) return false;
      const raw = await fetchSessionGrant({ publicApiUrl, authToken, chainId, pubkey });
      if (!live || !raw) return false;
      const grant = await verifySessionGrant(raw, {
        ...known,
        appOrigin: window.location.origin,
        now: nowSeconds(),
      });
      return grant !== null && (await keyHeld()) && storeSessionGrant(grant);
    };
    recover().then(
      (kept) => debugLog("[fluent widget] the Session grant recovery finished", { kept }),
      (error: unknown) =>
        debugWarn("[fluent widget] the Session grant could not be recovered", error),
    );
    return () => {
      live = false;
    };
  }, [appId, chainId, publicApiUrl, renewalOffsetSeconds, connected, pubkey, activeRules]);

  const startLogin = useCallback(
    async (method: FluentWalletLoginMethod, isCurrent: () => boolean = () => true) => {
      if (!appId) return;
      const probe = hasDurableStorage();
      const durable = await withinStorageTimeout(probe).catch((error: unknown) => {
        // A probe that has not answered is not kept for the page: the next click asks again.
        if (durableStorage === probe) durableStorage = null;
        throw error;
      });
      if (!durable) throw unsupportedHost();
      requireWebLocks();
      if (!isCurrent()) return;
      const { url, attemptId } = await prepareWalletLogin({
        appId,
        method,
        redirectUri,
        walletLoginUrl,
        sessionEnd: readSessionEnd(appId, chainId),
        isCurrent,
      });
      const slot = sessionKeySlot(appId, chainId, attemptId);
      const write = createSessionKey(slot);
      // Only a login that leaves for the wallet uses its pending key; any other removes it once
      // the write settles, without holding the modal or the next click.
      const discard = () => {
        void write
          .catch(() => {})
          .then(() => deleteSessionKeys(slot))
          .then((removed) => {
            if (!removed)
              debugWarn("[fluent widget] an unused pending session key was not removed");
          });
      };
      await withinStorageTimeout(write).catch((error: unknown) => {
        discard();
        throw error;
      });
      if (!isCurrent()) {
        discard();
        return;
      }
      setLoginError(null);
      walletNavigation.assign(url);
    },
    [appId, chainId, redirectUri, walletLoginUrl],
  );

  const getAuthToken = useCallback(async () => {
    if (!appId || !(await hasDurableStorage())) throw unsupportedHost();
    return getAppAuthToken({ appId, chainId, publicApiUrl, renewalOffsetSeconds });
  }, [appId, chainId, publicApiUrl, renewalOffsetSeconds]);

  const endSession = useCallback(async () => {
    if (!appId) return;
    consent.current?.invalidate();
    consent.current = null;
    const ending = readAppCredentials(appId, chainId);
    if (ending) forgetSessionOperations(appId, ending.account, chainId);
    await endAppSession({ appId, publicApiUrl, renewalOffsetSeconds, chainId });
  }, [appId, chainId, publicApiUrl, renewalOffsetSeconds]);

  const refusal = useCallback(
    async () => ((await hasDurableStorage()) ? consentRequired() : unsupportedHost()),
    [],
  );

  /**
   * Opens the consent window for `request` from the click running this, replacing any window
   * still open, and keeps the grant it returns while `isCurrent` holds.
   */
  const askConsent = useCallback(
    (request: SessionConsentRequest, pubkey: string, origin: string, isCurrent: () => boolean) => {
      consent.current?.invalidate();
      let verified: SessionGrant | null = null;
      const opened = openSessionConsent({
        walletOrigin: origin,
        request,
        accept: async (raw) => {
          const grant = await verifySessionGrant(raw, {
            appId: request.app_id,
            appOrigin: window.location.origin,
            chainId: request.chain_id,
            account: request.account,
            pubkey,
            now: nowSeconds(),
          });
          if (!grant) {
            debugWarn("[fluent widget] the consent window's Session grant does not verify");
            return false;
          }
          if (!isCurrent()) return false;
          verified = grant;
          return true;
        },
      });
      consent.current = opened;
      return opened.outcome.then((outcome) => {
        if (consent.current === opened) consent.current = null;
        if (outcome.kind === "granted" && verified && isCurrent()) storeSessionGrant(verified);
        return outcome;
      });
    },
    [],
  );

  const refuseExecution = useCallback(
    (calls: readonly FluentBatchCallInput[]): Promise<FluentAuthError> => {
      if (durable !== true) {
        return hasDurableStorage().then((kept) => {
          if (kept) return consentRequired();
          offerOpenInBrowser();
          return unsupportedHost();
        });
      }
      if (!appId || !connected || !pubkey || !walletOrigin || !activeRules) return refusal();
      // An operation, a retry or an answer of a session that changed since asks and keeps nothing.
      const isCurrent = () =>
        activeScope.current === consentScope &&
        sessionStillNames(appId, chainId, connected, pubkey);
      if (!isCurrent() || !sessionRulesCover(activeRules, connected, calls)) return refusal();
      if (readSessionGrant({ appId, account: connected, chainId, pubkey, now: nowSeconds() })) {
        return Promise.resolve(consentRequired());
      }
      const request: SessionConsentRequest = {
        app_id: appId,
        chain_id: chainId,
        account: connected,
        session_pubkey: { x: `0x${pubkey.slice(4, 68)}`, y: `0x${pubkey.slice(68)}` },
      };
      const ask = () => askConsent(request, pubkey, walletOrigin, isCurrent);
      return ask().then((outcome) => {
        if (outcome.kind === "refused") {
          const error = new FluentAuthError(
            "user_rejected",
            "The wallet's consent to the session key was refused, or its window was closed.",
          );
          // The wallet's own rejection code, as the standard `Error.cause`.
          error.cause = outcome.code;
          return error;
        }
        if (outcome.kind === "failed" && outcome.reason === "window_blocked") {
          const id = toast.add({
            type: "warning",
            title: "The wallet window was blocked",
            description: "Allow it to give this App's session its consent.",
            actionProps: {
              children: "Click to continue",
              onClick: () => {
                toast.close(id);
                if (isCurrent()) void ask();
              },
            },
          });
          blockedNotice.current = id;
          return new FluentAuthError(
            "window_blocked",
            "The browser blocked the wallet's consent window; call again from a click.",
          );
        }
        if (outcome.kind === "failed" && outcome.reason === "opener_lost") {
          return new FluentAuthError(
            "opener_lost",
            "The wallet's consent window lost its link to this page: serve the App page with Cross-Origin-Opener-Policy same-origin-allow-popups or unsafe-none.",
          );
        }
        return consentRequired();
      });
    },
    [
      appId,
      chainId,
      connected,
      pubkey,
      consentScope,
      durable,
      walletOrigin,
      activeRules,
      refusal,
      askConsent,
    ],
  );

  const execute = useCallback(
    ({
      calls,
      encodedCalls,
      ...environment
    }: SessionKeyOperation): Promise<FluentExecuteResult> => {
      const heldGrant = () =>
        appId && connected && pubkey
          ? readSessionGrant({ appId, account: connected, chainId, pubkey, now: nowSeconds() })
          : null;
      if (!appId || !connected || !pubkey || !heldGrant()) {
        // Asked before any await: the consent window opens only inside the person's click.
        return refuseExecution(calls).then((error) => {
          throw error;
        });
      }

      const current = async (): Promise<SessionExecutionContext> => {
        const metadata = await fetchAppSessionMetadata({ publicApiUrl, appId, chainId });
        const key = await loadSessionKey(sessionKeySlot(appId, chainId));
        const grant = await verifySessionGrant(heldGrant(), {
          appId,
          appOrigin: window.location.origin,
          chainId,
          account: connected,
          pubkey,
          now: nowSeconds(),
        });
        const isCurrent = () =>
          activeScope.current === consentScope &&
          sessionStillNames(appId, chainId, connected, pubkey) &&
          heldGrant()?.permission_id === grant?.permission_id;
        if (!grant || !key || !sameHex(key.pubkey, pubkey) || !isCurrent()) {
          throw consentRequired();
        }
        if (metadata === null) {
          throw new FluentAuthError("request_failed", "The App's configuration could not be read.");
        }
        if (!isSessionGrantReadyForChain(grant, metadata)) throw consentRequired();
        const authToken = await getAppAuthToken({
          appId,
          chainId,
          publicApiUrl,
          renewalOffsetSeconds,
        });
        // A renewal may outlast the session or the grant.
        if (!isCurrent()) throw consentRequired();
        return { grant, key, authToken };
      };
      return executeSessionCalls({ calls: encodedCalls, current, environment });
    },
    [
      appId,
      chainId,
      connected,
      pubkey,
      consentScope,
      publicApiUrl,
      renewalOffsetSeconds,
      refuseExecution,
    ],
  );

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
            refuseExecution,
            execute,
          }
        : null,
    [
      appId,
      restored,
      account,
      loginError,
      startLogin,
      getAuthToken,
      endSession,
      refusal,
      refuseExecution,
      execute,
    ],
  );
}

/** The session key opt-in of the enclosing widget, or `null` with it off. */
export const SessionKeyAuthContext = createContext<SessionKeyAuth | null>(null);

/** Returns the enclosing widget's session key opt-in, or `null` with it off. */
export function useSessionKeyAuth(): SessionKeyAuth | null {
  return useContext(SessionKeyAuthContext);
}
