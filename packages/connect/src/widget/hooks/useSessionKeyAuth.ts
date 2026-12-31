import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Hex } from "viem";

import { toast } from "../../components/ui/toast";
import { FluentAuthError } from "../../core/authToken";
import { debugLog, debugWarn } from "../../core/debugLogger";
import {
  openSessionConsent,
  openWalletReview,
  type SessionConsent,
  type SessionConsentOutcome,
  type SessionConsentRequest,
  type WalletReview,
  type WalletReviewOutcome,
  type WalletReviewSubject,
  walletReviewCalls,
} from "../../core/sessionConsentWindow";
import {
  executeSessionCalls,
  forgetSessionOperations,
  OutsideSessionError,
  type SessionCall,
  type SessionExecutionContext,
  type SessionExecutionEnvironment,
} from "../../core/sessionExecution";
import {
  fetchSessionGrant,
  readSessionGrant,
  subscribeSessionGrant,
} from "../../core/sessionGrant";
import {
  fetchAppSessionMetadata,
  isSessionGrantReadyForChain,
  readActiveOperationGasCeiling,
  readActiveRevision,
  readActiveSessionRules,
} from "../../core/sessionGrantManifest";
import {
  type SessionGrant,
  type SessionGrantRule,
  sessionRulesCover,
  verifySessionGrant,
} from "../../core/sessionGrantPolicy";
import {
  adoptSessionKey,
  completeWalletLogin,
  endAppSession,
  ensureSessionKey,
  type FluentOpenedSession,
  getAppAuthToken,
  keepRecoveredSessionGrant,
  readAppCredentials,
  readSessionEnd,
  requireWebLocks,
  sessionEpoch,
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
import type { FluentExecuteResult } from "../batchOperation";

/** What the session key opt-in needs from the resolved config. */
export type SessionKeySettings = {
  appId: string;
  publicApiUrl: string;
  renewalOffsetSeconds: number;
  chainId: number;
  redirectUri: string;
  walletLoginUrl: string;
  /** Whether a completed Wallet login is followed by a notice that offers consent. */
  consentAtLogin: boolean;
};

/** A Batch operation of the App account, and where it runs. */
export type SessionKeyOperation = SessionExecutionEnvironment & {
  /** The calls encoded when the operation was created, a copy no App code holds. */
  encodedCalls: readonly SessionCall[];
  /** `"prompt"` sends the operation through the Wallet Review even when the session key could. */
  confirmation: "silent" | "prompt";
  /**
   * Whether the operation is still wanted: its Widget account is still the one shown and the App
   * has not aborted it. Read after consent and at every step up to the submission.
   */
  isCurrent: () => boolean;
  /** The App's abort: it ends an operation waiting for the Wallet Review until the wallet has it. */
  signal?: AbortSignal | undefined;
};

/** The App's session under the session key opt-in, as the widget reads and drives it. */
export type SessionKeyAuth = {
  /** Whether the session this browser holds, or a callback in the URL, has been read yet. */
  restored: boolean;
  /** The App account of the session, while there is one. */
  account: `0x${string}` | undefined;
  /**
   * Whether a covered call with no kept grant cannot open the consent for the App account: the
   * App's policy is not read yet, could not be read or has no active rules, or the browser has not
   * shown that it keeps a session key. The account is not ready to execute meanwhile.
   */
  consentUnavailable: boolean;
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
   * The error every Batch operation of the App account rejects with that asks for a Gas payment or
   * gas limits of its own: `consent_required`, or `unsupported_host` in a browser that cannot keep
   * a session key.
   */
  refusal: () => Promise<FluentAuthError>;
  /**
   * The Widget API's `requestConsent()` for the App account: the consent window of the session,
   * opened before this returns unless a Session grant is kept, and the grant it returns verified,
   * kept and checked ready for the chain. Sends nothing.
   */
  requestConsent: () => Promise<void>;
  /**
   * Executes a Batch operation of the App account with its session key under the kept Session
   * grant, silently and paid by the App's Sponsorship (`executeSessionCalls`). With no grant kept,
   * a call the App's policy covers first opens the wallet's consent window before this returns, so
   * it must be called inside the person's click; once the grant the window returns is kept, this
   * same operation executes, after every check again. Operations asking while a window is open
   * share it. A refusal or a closed window rejects with `user_rejected` and `cause` `4001`; a
   * blocked window with `window_blocked`, offering a "Click to continue" that asks for consent
   * alone; a cut opener with `opener_lost`. An operation in `"prompt"`, or with a call outside the
   * App's policy or the kept grant, opens the Wallet Review instead, as `sign` does, and resolves
   * with the operation the wallet sent; so does one whose gas turns out above the session ceiling,
   * or whose grant turns out not to cover it, once its window can open.
   */
  execute: (operation: SessionKeyOperation) => Promise<FluentExecuteResult>;
  /**
   * Signs a `message` or `typed_data`, in the form a Wallet Review request carries it, in the
   * Wallet Review, opened before this returns, and resolves with the wallet's signature. A blocked
   * window leaves the call pending behind a "Click to continue" that opens the Review for the same
   * request once; dismissing it rejects with `window_blocked`. A refusal or a closed window rejects
   * with `user_rejected` and `cause` `4001`, the wallet's `sponsorship_refused` with
   * `out_of_policy`, its other errors with `request_failed`.
   */
  sign: (request: Exclude<WalletReviewSubject, { calls: unknown }>) => Promise<Hex>;
};

/**
 * How long a wallet login waits on each IndexedDB step before it gives up with an error the
 * connect modal shows.
 */
export const WALLET_LOGIN_STORAGE_TIMEOUT_MS = 10_000;

/** The delay before the App's policy is read again after a read with no answer; it doubles. */
export const SESSION_POLICY_RETRY_DELAY_MS = 3_000;
/** The longest delay between two reads of the App's policy after reads with no answer. */
const SESSION_POLICY_RETRY_MAX_DELAY_MS = 60_000;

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

function notConnected(): FluentAuthError {
  return new FluentAuthError("not_connected", "The App account is not connected.");
}

/** The error a consent request that settled without a kept grant ends its callers with. */
function consentError(outcome: SessionConsentOutcome): FluentAuthError {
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
}

/** The error a Wallet Review that settled without a result ends its caller with. */
function reviewError(
  outcome: Exclude<WalletReviewOutcome, { kind: "reviewed" | "signed" }>,
  sentCalls = false,
) {
  if (outcome.kind === "refused") {
    const error = new FluentAuthError(
      "user_rejected",
      "The wallet's Review was refused, or its window was closed.",
    );
    error.cause = outcome.code;
    return error;
  }
  if (outcome.kind === "error") {
    const named = outcome.code ?? "an answer that does not read";
    // The App's Sponsorship pays for every Review: its refusal is the App's rules, as for a session key.
    if (outcome.code === "sponsorship_refused") {
      return new FluentAuthError(
        "out_of_policy",
        "The App's Sponsorship did not approve the operation of the wallet's Review.",
      );
    }
    const error = new FluentAuthError("request_failed", `The wallet's Review ended with ${named}.`);
    const { userOpHash, transactionHash } = outcome;
    if (userOpHash || transactionHash) {
      error.cause = {
        ...(userOpHash ? { userOpHash } : {}),
        ...(transactionHash ? { transactionHash } : {}),
      };
    }
    return error;
  }
  if (outcome.reason === "window_blocked") {
    return new FluentAuthError(
      "window_blocked",
      "The browser blocked the wallet's Review window; call again from a click.",
    );
  }
  if (outcome.reason === "opener_lost") {
    return new FluentAuthError(
      "opener_lost",
      "The wallet's Review window lost its link to this page: serve the App page with Cross-Origin-Opener-Policy same-origin-allow-popups or unsafe-none.",
    );
  }
  if (sentCalls) {
    return new FluentAuthError(
      "request_failed",
      "The wallet received the calls of its Review and did not answer before it timed out or the App's session changed: whether it sent them is not known, so read the chain before repeating them.",
    );
  }
  return new FluentAuthError(
    "consent_required",
    "The wallet's Review did not answer in time, or the App's session changed while it was open.",
  );
}

/**
 * One rendering of a consent scope and the session key it acts with: leaving a scope and coming
 * back to it starts another one, and so does a key this hook did not put in place. `keys` are the
 * session keys the generation counts as its own: the one it started with and each key its own
 * consent adopts, added while the adoption runs. A consent that keeps a grant for a new key moves
 * `pubkey` to it, so the generation outlives its own rotation.
 */
type ScopeGeneration = { scope: string; pubkey: string; keys: Set<string> };

/** The consent request of one scope generation and session epoch, which its callers share. */
type PendingConsent = {
  generation: ScopeGeneration;
  epoch: string;
  request: SessionConsent;
  kept: Promise<void>;
};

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
 * the session as this page and the origin's other tabs change it. With `consentAtLogin`, a
 * completed callback is followed by a notice whose button asks for consent.
 */
export function useSessionKeyAuthState(settings: SessionKeySettings | null): SessionKeyAuth | null {
  const appId = settings?.appId;
  const publicApiUrl = settings?.publicApiUrl ?? "";
  const renewalOffsetSeconds = settings?.renewalOffsetSeconds ?? 0;
  const chainId = settings?.chainId ?? 0;
  const redirectUri = settings?.redirectUri ?? "";
  const walletLoginUrl = settings?.walletLoginUrl ?? "";
  const consentAtLogin = settings?.consentAtLogin ?? false;
  const [snapshot, setSnapshot] = useState<{ appId?: string; restored: boolean }>({
    restored: false,
  });
  const [account, setAccount] = useState<`0x${string}` | undefined>(undefined);
  // The session key of the stored session, followed beside its account: a key replaced under the
  // same account ends what was asked for the old one.
  const [pubkey, setPubkey] = useState<string | undefined>(undefined);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [durable, setDurable] = useState<boolean | null>(null);
  const [rules, setRules] = useState<{
    key: string;
    rules: SessionGrantRule[] | null;
    revision: number | null;
    /** The `metadataRequests` number of the read these came from, `0` for a read that failed. */
    request: number;
  } | null>(null);
  /** Numbers each read of the App's metadata as it starts, so that an older answer never wins. */
  const metadataRequests = useRef(0);
  const consent = useRef<PendingConsent | null>(null);
  /** The "Click to continue" notice of a blocked window, while it is offered. */
  const blockedNotice = useRef<string | null>(null);
  /** Ends each Wallet Review of the scope still open or offered, with `consent_required`. */
  const openReviews = useRef(new Set<() => void>());
  /** The session consent may be asked for now; a call or an answer of another one is dropped. */
  const activeScope = useRef<ScopeGeneration | null>(null);
  /**
   * The settings the mount effect last ran for. Strict mode runs it twice with the same ones and
   * keeps this object; only a change of the settings replaces it.
   */
  const mountRun = useRef({ key: "" });
  /**
   * The Wallet login this page load completed, until its consent notice is offered or dropped.
   * State, so that a completion settling after its effect run was cleaned up still renders.
   */
  const [completedLogin, setCompletedLogin] = useState<
    ({ appId: string; chainId: number } & FluentOpenedSession) | null
  >(null);
  /** The notice that offers consent after a Wallet login, while it is shown. */
  const loginNotice = useRef<string | null>(null);
  const closeLoginNotice = useCallback(() => {
    if (loginNotice.current) toast.close(loginNotice.current);
    loginNotice.current = null;
  }, []);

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
    const key = `${appId}:${chainId}:${publicApiUrl}:${redirectUri}`;
    if (mountRun.current.key !== key) mountRun.current = { key };
    const run = mountRun.current;
    void (async () => {
      let expired = false;
      try {
        const callback = consumeWalletLoginCallback({ appId, redirectUri });
        if (callback === "expired") {
          expired = true;
          // Shown as a toast too: the connect dialog is closed when the tab comes back.
          setLoginError(LOGIN_EXPIRED);
          toast.add({ type: "error", title: LOGIN_EXPIRED });
        } else if (callback) {
          const opened = await completeWalletLogin({ appId, chainId, publicApiUrl, callback });
          // Not `live`: strict mode re-runs this effect and only the first run reads the callback.
          // Settings changed meanwhile, even back to these, leave this login unoffered.
          if (mountRun.current === run) setCompletedLogin({ appId, chainId, ...opened });
        }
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
  // The account cannot open a consent without it, so a read with no answer is tried again.
  useEffect(() => {
    if (!appId || !connected) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = (delay: number) => {
      const request = ++metadataRequests.current;
      void fetchAppSessionMetadata({ publicApiUrl, appId, chainId }).then((metadata) => {
        if (!live) return;
        // A failed read neither replaces an answer nor outranks one that started before it.
        setRules((known) =>
          known?.key === rulesKey && (metadata === null || known.request > request)
            ? known
            : {
                key: rulesKey,
                rules: readActiveSessionRules(metadata, appId, chainId),
                revision: readActiveRevision(metadata, appId, chainId),
                request: metadata === null ? 0 : request,
              },
        );
        if (metadata === null) {
          retry = setTimeout(
            () => read(Math.min(delay * 2, SESSION_POLICY_RETRY_MAX_DELAY_MS)),
            delay,
          );
        }
      });
    };
    read(SESSION_POLICY_RETRY_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [appId, chainId, publicApiUrl, rulesKey, connected]);
  const activeRules = rules?.key === rulesKey ? rules.rules : null;
  const activeRevision = rules?.key === rulesKey ? rules.revision : null;
  // What `awaitConsent` needs before it can open a window.
  const consentUnavailable = Boolean(connected && (activeRules === null || durable !== true));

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
      ? `${appId}:${chainId}:${publicApiUrl}:${walletOrigin}:${connected}`
      : null;
  const endScope = useCallback(() => {
    activeScope.current = null;
    consent.current?.request.invalidate();
    consent.current = null;
    if (blockedNotice.current) toast.close(blockedNotice.current);
    blockedNotice.current = null;
    closeLoginNotice();
    for (const end of [...openReviews.current]) end();
  }, [closeLoginNotice]);
  useEffect(() => {
    const generation = activeScope.current;
    // A key this hook's own consent put in place has already moved the generation to it.
    if (consentScope && pubkey && generation?.scope === consentScope && generation.keys.has(pubkey))
      return;
    endScope();
    if (consentScope && pubkey) {
      activeScope.current = { scope: consentScope, pubkey, keys: new Set([pubkey]) };
    }
  }, [consentScope, pubkey, endScope]);
  useEffect(() => endScope, [endScope]);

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
      // Checked and kept under the lock a consent's key adoption takes, so neither overwrites the
      // other's grant.
      return (
        grant !== null &&
        (await keepRecoveredSessionGrant({ appId, chainId, grant, holds: keyHeld }))
      );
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
    consent.current?.request.invalidate();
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
   * Whether the session `generation` and `epoch` were captured in is still the one rendered and
   * stored: the same App, chain, service, wallet and account, never left meanwhile, with the key
   * this rendering and the stored session name both one of the generation's own. A call made with
   * a key another tab replaced is not current, while one made before this hook's own consent
   * rotated the key still is.
   */
  const stillCurrent = useCallback(
    (generation: ScopeGeneration | null, epoch: string) => {
      const stored = appId ? readAppCredentials(appId, chainId) : null;
      return Boolean(
        appId &&
          connected &&
          pubkey &&
          generation &&
          generation.scope === consentScope &&
          activeScope.current === generation &&
          generation.keys.has(pubkey) &&
          sessionEpoch(appId, chainId) === epoch &&
          stored &&
          sameHex(stored.account, connected) &&
          generation.keys.has(stored.pubkey.toLowerCase()),
      );
    },
    [appId, chainId, connected, pubkey, consentScope],
  );

  /**
   * The Session grant kept for the session key `key`, while it is valid and of the App's active
   * revision once that is known; a grant of another revision asks for consent again, as an expired
   * one does.
   */
  const readyGrant = useCallback(
    (key: string | undefined) => {
      if (!appId || !connected || !key) return null;
      const grant = readSessionGrant({
        appId,
        account: connected,
        chainId,
        pubkey: key,
        now: nowSeconds(),
      });
      // Before the App's metadata is read, execution checks the revision itself.
      return grant && (activeRevision === null || grant.revision === activeRevision) ? grant : null;
    },
    [appId, chainId, connected, activeRevision],
  );

  /**
   * Resolves once a Session grant of the session is kept. With none kept, it opens the consent
   * window before it returns, so it must run inside the person's click, or joins the window still
   * open for the same session. Resolving says only that a grant is kept: execution checks it again.
   */
  const awaitConsent = useCallback((): Promise<void> => {
    if (durable !== true) {
      return hasDurableStorage().then((kept) => {
        if (kept) throw consentRequired();
        offerOpenInBrowser();
        throw unsupportedHost();
      });
    }
    if (!appId || !connected || !pubkey || !walletOrigin || !activeRules) {
      return refusal().then((error) => Promise.reject(error));
    }
    const generation = activeScope.current;
    const epoch = sessionEpoch(appId, chainId);
    // An operation, a retry or an answer of a session that changed since asks and keeps nothing.
    const isCurrent = () => stillCurrent(generation, epoch);
    if (!generation || !isCurrent()) return Promise.reject(consentRequired());
    if (readyGrant(generation.pubkey)) return Promise.resolve();
    const open = consent.current;
    if (open && open.generation === generation && open.epoch === epoch) return open.kept;

    const ask = (): Promise<void> => {
      consent.current?.request.invalidate();
      // Each consent asks for a key no grant was ever given to: the service grants a key once.
      // It waits in a pending slot until its grant is kept, so the session keeps its current key.
      const pending = sessionKeySlot(appId, chainId, crypto.randomUUID());
      const created = createSessionKey(pending);
      let verified: SessionGrant | null = null;
      let failure: unknown = null;
      let adopted = false;
      // Sent once the key exists; the window itself opens now, inside the click.
      const request = created.then(
        ({ pubkey: key }): SessionConsentRequest => ({
          app_id: appId,
          chain_id: chainId,
          account: connected,
          session_pubkey: { x: `0x${key.slice(4, 68)}`, y: `0x${key.slice(68)}` },
        }),
      );
      // Its failure is the key's, handled below; a blocked window never reads it.
      request.catch(() => {});
      const opened = openSessionConsent({
        walletOrigin,
        request,
        accept: async (raw) => {
          const { pubkey: key } = await created;
          const grant = await verifySessionGrant(raw, {
            appId,
            appOrigin: window.location.origin,
            chainId,
            account: connected,
            pubkey: key,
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
      // A key the browser cannot keep leaves the window nothing to ask for.
      created.catch((error: unknown) => {
        failure = error;
        opened.invalidate();
      });
      const kept = opened.outcome
        .then(async (outcome) => {
          const grant = verified;
          if (outcome.kind === "granted" && grant && isCurrent()) {
            const { pubkey: key } = await created;
            const replaces = generation.pubkey;
            const next = key.toLowerCase();
            // Counted as the generation's own before the stored session names it, so this
            // generation stays the current one through its own rotation, and a caller that comes
            // meanwhile still joins this consent.
            generation.keys.add(next);
            try {
              adopted = await adoptSessionKey({
                appId,
                chainId,
                epoch,
                replaces,
                pending,
                grant,
              });
            } finally {
              if (adopted) generation.pubkey = next;
              else generation.keys.delete(next);
            }
            if (!adopted) throw consentRequired();
            return;
          }
          if (outcome.kind === "failed" && outcome.reason === "window_blocked") offerFallback();
          throw failure ?? consentError(outcome);
        })
        .finally(() => {
          // Kept, refused, closed or blocked, a consent has answered what the notice offered.
          closeLoginNotice();
          // A newer request is not this one's to clear.
          if (consent.current?.request === opened) consent.current = null;
          // A key no grant was kept for is discarded; the current key and grant stay as they were.
          if (!adopted) {
            void created
              .then(() => deleteSessionKeys(pending))
              .then(
                (removed) => {
                  if (!removed)
                    debugWarn("[fluent widget] an unused pending session key was not removed");
                },
                () => {},
              );
          }
        });
      consent.current = { generation, epoch, request: opened, kept };
      return kept;
    };
    // The fallback of a blocked window asks for consent alone: the operations it was for ended.
    const offerFallback = () => {
      const id = toast.add({
        type: "warning",
        title: "The wallet window was blocked",
        description: "Allow it to give this App's session its consent.",
        actionProps: {
          children: "Click to continue",
          onClick: () => {
            toast.close(id);
            if (isCurrent()) ask().catch(() => {});
          },
        },
      });
      blockedNotice.current = id;
    };
    return ask();
  }, [
    appId,
    chainId,
    connected,
    pubkey,
    durable,
    walletOrigin,
    activeRules,
    refusal,
    stillCurrent,
    readyGrant,
    closeLoginNotice,
  ]);

  /**
   * Builds the `current` of `executeSessionCalls`: all an operation of the session may act with,
   * read at one moment, while the session `generation` and `epoch` name is current and `wanted`
   * holds; otherwise it rejects with `consent_required`. The session, the key and the grant are read
   * again on every call; the App's metadata, its active revision and module manifest, is read once
   * per built context, on its first call, so one operation asks the service for it once, and the
   * service still checks the grant's revision on every Sponsorship request. The App's active
   * revision that first call reads is kept for the next consent, which a grant of another revision
   * then asks for.
   */
  const sessionContext = useCallback(
    (generation: ScopeGeneration | null, epoch: string, wanted: () => boolean) => {
      let metadataRead: Promise<unknown> | undefined;
      let request = 0;
      return async (): Promise<SessionExecutionContext> => {
        // Read when the context is built: a consent kept for a new key has moved it there.
        const pubkey = generation?.pubkey;
        if (!appId || !connected || !pubkey) throw consentRequired();
        const heldGrant = () =>
          readSessionGrant({ appId, account: connected, chainId, pubkey, now: nowSeconds() });
        const reads = metadataRead === undefined;
        if (reads) {
          request = ++metadataRequests.current;
          metadataRead = fetchAppSessionMetadata({ publicApiUrl, appId, chainId });
        }
        const metadata = await metadataRead;
        const revision = readActiveRevision(metadata, appId, chainId);
        // Published by the call that read it only, and only over an older read's answer: a read
        // that started earlier and answered later would put back a revision since replaced.
        if (reads && metadata !== null && stillCurrent(generation, epoch)) {
          setRules((known) => {
            if (known?.key !== rulesKey || known.request > request) return known;
            return known.revision === revision
              ? { ...known, request }
              : {
                  key: rulesKey,
                  rules: readActiveSessionRules(metadata, appId, chainId),
                  revision,
                  request,
                };
          });
        }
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
          wanted() &&
          stillCurrent(generation, epoch) &&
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
        // The metadata is the grant's own revision: `isSessionGrantReadyForChain` held it so.
        return {
          grant,
          key,
          authToken,
          operationGasCeiling: readActiveOperationGasCeiling(metadata, appId, chainId),
        };
      };
    },
    [appId, chainId, connected, publicApiUrl, renewalOffsetSeconds, rulesKey, stillCurrent],
  );

  /**
   * Opens the Wallet Review of `subject` for the session before it returns, so it must run inside
   * the person's click, and resolves with the wallet's result. A blocked window leaves the call
   * pending behind a "Click to continue" notice whose click opens the Review of the same request
   * once; a notice dismissed without that click rejects with `window_blocked`. A session that
   * changed, `wanted` answering `false` or `signal` aborting before the window sends its request
   * rejects with `consent_required` and closes the window and the notice. Once the wallet has the
   * request, a change of the session closes the window and, as a timeout does, rejects calls with
   * `request_failed`: the wallet may have sent them.
   */
  const review = useCallback(
    (
      subject: WalletReviewSubject,
      wanted: () => boolean,
      signal?: AbortSignal,
    ): Promise<Extract<WalletReviewOutcome, { kind: "reviewed" | "signed" }>> => {
      if (!appId || !connected || !walletOrigin) {
        return refusal().then((error) => Promise.reject(error));
      }
      const generation = activeScope.current;
      const epoch = sessionEpoch(appId, chainId);
      const isCurrent = () => wanted() && stillCurrent(generation, epoch);
      if (!isCurrent()) return Promise.reject(consentRequired());
      const request = { app_id: appId, chain_id: chainId, account: connected, ...subject };
      return new Promise((resolve, reject) => {
        let opened: WalletReview | null = null;
        let notice: string | null = null;
        let done = false;
        let handedOff = false;
        const settle = (outcome: WalletReviewOutcome) => {
          if (done) return;
          done = true;
          openReviews.current.delete(end);
          signal?.removeEventListener("abort", end);
          if (notice) toast.close(notice);
          if (outcome.kind === "reviewed" || outcome.kind === "signed") resolve(outcome);
          else reject(reviewError(outcome, handedOff && "calls" in subject));
        };
        const end = () => {
          opened?.invalidate();
          settle({ kind: "failed", reason: "invalidated" });
        };
        // Read at the window's `ready`, just before it sends: a withdrawn operation never reaches
        // the wallet, and one the wallet has can no longer be withdrawn.
        const handOff = () => {
          if (!isCurrent()) return false;
          handedOff = true;
          signal?.removeEventListener("abort", end);
          return true;
        };
        const open = (offerAgain: boolean) => {
          opened = openWalletReview({ walletOrigin, request, wanted: handOff });
          void opened.outcome.then((outcome) => {
            if (offerAgain && outcome.kind === "failed" && outcome.reason === "window_blocked") {
              offer();
            } else settle(outcome);
          });
        };
        // The call stays pending: an App that awaited before it cannot call again from a click.
        const offer = () => {
          if (done) return;
          let clicked = false;
          notice = toast.add({
            type: "warning",
            title: "The wallet window was blocked",
            description: "Allow it to review this App's request in the wallet.",
            timeout: 0,
            onClose: () => {
              if (!clicked) settle({ kind: "failed", reason: "window_blocked" });
            },
            actionProps: {
              children: "Click to continue",
              onClick: () => {
                // The notice stays clickable while it animates out: one click opens one Review.
                if (clicked) return;
                clicked = true;
                if (notice) toast.close(notice);
                notice = null;
                if (done) return;
                if (isCurrent()) open(false);
                else settle({ kind: "failed", reason: "invalidated" });
              },
            },
          });
        };
        openReviews.current.add(end);
        signal?.addEventListener("abort", end, { once: true });
        open(true);
      });
    },
    [appId, chainId, connected, walletOrigin, refusal, stillCurrent],
  );

  const sign = useCallback(
    (subject: Exclude<WalletReviewSubject, { calls: unknown }>) =>
      review(subject, () => true).then((outcome) => {
        // A Review of a signature settles only with a signature; `openWalletReview` holds it so.
        if (outcome.kind !== "signed") throw reviewError({ kind: "error", code: null });
        return outcome.signature;
      }),
    [review],
  );

  const requestConsent = useCallback((): Promise<void> => {
    if (!appId || !connected) return Promise.reject(notConnected());
    const generation = activeScope.current;
    const epoch = sessionEpoch(appId, chainId);
    // Asked before any await: the consent window opens only inside the person's click.
    return awaitConsent()
      .then(sessionContext(generation, epoch, () => true))
      .then(() => {});
  }, [appId, chainId, connected, awaitConsent, sessionContext]);

  // Offered once per completed Wallet login, when its session's rules are read and the browser
  // keeps the key: the button opens the consent window, which a browser blocks outside a click.
  useEffect(() => {
    if (!consentAtLogin) closeLoginNotice();
    const login = completedLogin;
    if (!login) return;
    if (
      !consentAtLogin ||
      login.appId !== appId ||
      login.chainId !== chainId ||
      sessionEpoch(login.appId, login.chainId) !== login.epoch ||
      (connected && !sameHex(login.account, connected)) ||
      (pubkey && pubkey !== login.pubkey)
    ) {
      setCompletedLogin(null);
      return;
    }
    if (!consentScope || !pubkey || durable !== true || !activeRules) return;
    setCompletedLogin(null);
    // Each login brings a new session key, which a grant reaches only through recovery or consent.
    if (readyGrant(pubkey)) return;
    loginNotice.current = toast.add({
      type: "info",
      title: "Choose what this App can do without asking",
      description:
        "Pick the permissions in your wallet. Anything you leave out asks you each time.",
      timeout: 0,
      actionProps: {
        children: "Choose permissions",
        onClick: () => {
          closeLoginNotice();
          // Called before any await, so the consent window opens inside this click.
          requestConsent().catch((error: unknown) =>
            debugWarn("[fluent widget] the consent after the Wallet login ended", error),
          );
        },
      },
    });
  }, [
    completedLogin,
    consentAtLogin,
    appId,
    chainId,
    connected,
    consentScope,
    pubkey,
    durable,
    activeRules,
    readyGrant,
    requestConsent,
    closeLoginNotice,
  ]);

  // A grant kept for the key, by recovery or consent in this page or another tab, answers the
  // notice: a grant write changes no credentials, so nothing else re-renders for it.
  useEffect(() => {
    if (!appId || !connected || !pubkey) return;
    return subscribeSessionGrant(appId, connected, chainId, () => {
      if (readyGrant(pubkey)) closeLoginNotice();
    });
  }, [appId, chainId, connected, pubkey, readyGrant, closeLoginNotice]);

  const execute = useCallback(
    ({ encodedCalls, isCurrent, confirmation, signal, ...environment }: SessionKeyOperation) => {
      const generation = activeScope.current;
      const epoch = appId ? sessionEpoch(appId, chainId) : "";
      // The wallet signs the same calls with the App account's root Signer, paid by the App's
      // Sponsorship, and sends them itself.
      const inReview = (wanted: () => boolean) =>
        review({ calls: walletReviewCalls(encodedCalls) }, wanted, signal).then(
          (outcome): FluentExecuteResult => {
            // A Review of calls settles only with their hashes; `openWalletReview` holds it so.
            if (outcome.kind !== "reviewed") throw reviewError({ kind: "error", code: null });
            const { transactionHash, userOpHash } = outcome;
            return {
              hash: transactionHash,
              hashes: [transactionHash],
              userOpHash,
              atomic: true,
              sponsored: true,
            };
          },
        );
      const run = () =>
        executeSessionCalls({
          calls: encodedCalls,
          current: sessionContext(generation, epoch, isCurrent),
          environment,
        }).catch((error: unknown) => {
          // Found after awaits, so the browser may block this window: the notice opens it then.
          if (error instanceof OutsideSessionError) {
            return inReview(() => isCurrent() && stillCurrent(generation, epoch));
          }
          throw error;
        });
      if (confirmation === "prompt") return inReview(isCurrent);
      const grant = readyGrant(pubkey);
      if (grant) {
        return sessionRulesCover(grant.policy.rules, grant.account, encodedCalls)
          ? run()
          : inReview(isCurrent);
      }
      // No consent can cover a call outside the App's policy, so it asks for none.
      if (connected && activeRules && !sessionRulesCover(activeRules, connected, encodedCalls)) {
        return inReview(isCurrent);
      }
      // Asked before any await: the consent window opens only inside the person's click. Once the
      // grant is kept, this same operation runs, and `executeSessionCalls` checks it all again.
      return awaitConsent().then(() => {
        if (!isCurrent()) throw consentRequired();
        return run();
      });
    },
    [
      appId,
      chainId,
      connected,
      pubkey,
      activeRules,
      readyGrant,
      awaitConsent,
      sessionContext,
      stillCurrent,
      review,
    ],
  );

  return useMemo(
    () =>
      appId
        ? {
            restored,
            account: restored ? account : undefined,
            consentUnavailable,
            loginError,
            startLogin,
            getAuthToken,
            endSession,
            refusal,
            requestConsent,
            execute,
            sign,
          }
        : null,
    [
      appId,
      restored,
      account,
      consentUnavailable,
      loginError,
      startLogin,
      getAuthToken,
      endSession,
      refusal,
      requestConsent,
      execute,
      sign,
    ],
  );
}

/** The session key opt-in of the enclosing widget, or `null` with it off. */
export const SessionKeyAuthContext = createContext<SessionKeyAuth | null>(null);

/** Returns the enclosing widget's session key opt-in, or `null` with it off. */
export function useSessionKeyAuth(): SessionKeyAuth | null {
  return useContext(SessionKeyAuthContext);
}
