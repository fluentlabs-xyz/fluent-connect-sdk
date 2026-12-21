/// <reference types="vite/client" />

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FluentAuthError,
  useLinkX,
  type FluentWidgetRenderContext,
  type FluentXAccount,
} from "@fluent.xyz/connect";

import { APP_ID, FLUENT_AUTH_ISSUER, FLUENT_WIDGET_CONFIG } from "../consts";
import { appApi, type AppUser } from "../appApi";
import { verifyFluentToken, type FluentClaims } from "../verify";

/**
 * What `GET /api/v1/me/profile` answers: the person the Auth token names, and their Linked X
 * account.
 */
type FluentProfile = {
  subject: string;
  appId: string;
  x: FluentXAccount | null;
};

type Verification =
  | { status: "idle" }
  | { status: "verifying" }
  | { status: "ok"; claims: FluentClaims }
  | { status: "failed"; message: string };

/**
 * The App backend is a vite dev-server plugin (`server/appBackend.ts`), so it exists
 * only while `pnpm dev` is running. `import.meta.env.DEV` is that condition exactly — a
 * hostname check is not: `vite preview` serves the built app on localhost with no `/api`
 * routes behind it, and the panel would offer buttons that 404.
 */
const APP_BACKEND_MOUNTED = import.meta.env.DEV;

function describeAccount(type: "smart" | "eoa" | undefined) {
  if (type === "smart") return "Fluent ID (Privy embedded wallet → smart account)";
  if (type === "eoa") return "External wallet (EOA signs an EIP-712 challenge)";
  return "Not connected";
}

function formatError(err: unknown) {
  if (err instanceof FluentAuthError) return `${err.code}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

/**
 * The Linked X account block: one button, and the return trip from X. The page that comes back
 * from the redirect is a fresh page, and `useLinkX()` resumes the link when this block mounts.
 * Both account types press the same button; an External wallet first signs in to Privy with
 * SIWE and has its Auth token minted, signature prompts but no transaction, as the note warns.
 */
function LinkXBlock({
  accountType,
  executionReady,
  getAuthToken,
}: {
  accountType: "smart" | "eoa" | undefined;
  executionReady: boolean;
  getAuthToken: FluentWidgetRenderContext["getAuthToken"];
}) {
  const { linkX, status, error } = useLinkX();
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<FluentProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const tokenReader = useRef(getAuthToken);
  tokenReader.current = getAuthToken;

  // Read once the restored account has a signer, and after every settled link attempt,
  // including the hook's OAuth return. An address can arrive before its wallet client.
  // Cleanup prevents an earlier read from overwriting the result of a newer action.
  useEffect(() => {
    let current = true;
    setProfileError(null);
    if (!accountType || !executionReady || status === "pending") {
      setProfileLoading(false);
      return;
    }
    setProfileLoading(true);
    void (async () => {
      const token = await tokenReader.current();
      if (!current) return;
      const response = await fetch(`${FLUENT_AUTH_ISSUER}/api/v1/me/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error(`Could not read X profile (${response.status}).`);
      const next = (await response.json()) as FluentProfile;
      if (current) setProfile(next);
    })()
      .catch((failure) => {
        if (current) {
          setProfile(null);
          setProfileError(formatError(failure));
        }
      })
      .finally(() => {
        if (current) setProfileLoading(false);
      });
    return () => {
      current = false;
    };
  }, [accountType, executionReady, status]);
  const x = profile?.x;

  const link = useCallback(async () => {
    setBusy(true);
    setProfileError(null);
    try {
      await linkX();
    } catch {
      // Reported through `error` below; nothing here has to be done twice.
    } finally {
      setBusy(false);
    }
  }, [linkX]);

  return (
    <>
      <h2>Link an X account</h2>
      <p className="muted">
        One call — <code>linkX()</code>, for a Fluent ID and for an external wallet alike. A user
        who already has X is linked without leaving the page; a user who has none goes to X and
        comes back, and <code>useLinkX()</code> finishes the job on mount. Idempotent: pressing it
        again costs one request and changes nothing.
      </p>
      <div className="actions">
        <span
          className="tip"
          data-tip="linkX() resolves { status: 'linked', x } for a user who already has X, or { status: 'redirecting' } just before the browser leaves for X."
        >
          <button
            type="button"
            className="primary"
            disabled={busy || status === "pending" || status === "redirecting" || !accountType}
            onClick={link}
          >
            {status === "redirecting"
              ? "Taking you to X…"
              : busy
                ? "Working…"
                : x
                  ? "Link X again"
                  : "Link X"}
          </button>
        </span>
      </div>
      {profileLoading ? <p className="muted">Checking current X account…</p> : null}
      {status === "redirecting" ? (
        <p className="muted">
          Leaving for X. Come back to this page and the link completes itself.
        </p>
      ) : null}
      {accountType === "eoa" ? (
        <p className="muted">
          An external wallet is first signed in to Privy with SIWE: your wallet opens with a message
          to sign — a signature, not a transaction — then once more for the Fluent token's challenge
          unless you fetched the token above already, and only then the page leaves for X.
          Everything is signed before you leave; the page you come back to asks the wallet for
          nothing. The account, its kind and the Fluent token above are the wallet's before and
          after.
        </p>
      ) : null}
      {status === "error" && error ? (
        <p className="error">
          ✗ {error.code}: {error.message}
        </p>
      ) : profileError ? (
        <p className="error">✗ {profileError}</p>
      ) : null}
      {x ? (
        <dl className="rows">
          <dt>Linked X account</dt>
          <dd>
            <span className="ok">✓ @{x.handle}</span>
            <code className="block">id {x.id}</code>
          </dd>
        </dl>
      ) : null}
    </>
  );
}

export function AuthPanel({ ctx }: { ctx: FluentWidgetRenderContext }) {
  const { widget, getAuthToken } = ctx;
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [cached, setCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] = useState<Verification>({ status: "idle" });
  const [now, setNow] = useState(() => Date.now());
  // `result` survives a request in flight so the block never unmounts mid-click.
  const [appBusy, setAppBusy] = useState(false);
  const [appSession, setAppSession] = useState<
    | { status: "idle" }
    | { status: "ok"; user: AppUser; via: string; at: string }
    | { status: "failed"; message: string }
  >({ status: "idle" });

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const fetchToken = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await getAuthToken();
      setCached(next === token);
      setToken(next);
      setVerification({ status: "verifying" });
      try {
        setVerification({ status: "ok", claims: await verifyFluentToken(next) });
      } catch (err) {
        setVerification({ status: "failed", message: formatError(err) });
      }
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }, [getAuthToken, token]);

  const appCall = useCallback(async (via: string, run: () => Promise<{ user: AppUser }>) => {
    setAppBusy(true);
    try {
      const { user } = await run();
      setAppSession({ status: "ok", user, via, at: new Date().toLocaleTimeString() });
    } catch (err) {
      setAppSession({ status: "failed", message: formatError(err) });
    } finally {
      setAppBusy(false);
    }
  }, []);

  const appLogin = useCallback(
    () => token && appCall("POST /api/login — Bearer <Fluent token>", () => appApi.login(token)),
    [appCall, token],
  );
  const appMe = useCallback(
    () => appCall("GET /api/me — cookie only, no Fluent token", () => appApi.me()),
    [appCall],
  );
  const appLogout = useCallback(async () => {
    await appApi.logout().catch(() => undefined);
    setAppSession({ status: "idle" });
  }, []);

  const claims = verification.status === "ok" ? verification.claims : null;
  const secondsLeft = claims?.exp ? Math.max(0, Math.round(claims.exp - now / 1000)) : null;

  return (
    <section className="panel">
      <h1>Fluent auth token</h1>
      <p className="muted">
        One call — <code>getAuthToken()</code> — then this page verifies the result the way a App
        backend would: JWKS from the pinned issuer, ES256, <code>iss</code>, <code>aud</code>,{" "}
        <code>exp</code>. Fluent is not asked anything after the token is issued.
      </p>

      <dl className="rows">
        <dt>Signed in as</dt>
        <dd>
          {describeAccount(widget.account.type)}
          {widget.account.address ? <code className="block">{widget.account.address}</code> : null}
        </dd>
      </dl>

      <button
        type="button"
        className="primary"
        disabled={busy || !widget.account.type}
        onClick={fetchToken}
      >
        {busy ? "Working…" : token ? "Get token again" : "Get Fluent token"}
      </button>
      {error ? <p className="error">{error}</p> : null}

      {token ? (
        <dl className="rows">
          <dt>
            Token{" "}
            {cached ? <span className="tag">cached</span> : <span className="tag">fresh</span>}
          </dt>
          <dd>
            <code className="block wrap">{token}</code>
            {secondsLeft !== null ? <span className="muted">expires in {secondsLeft}s</span> : null}
          </dd>
        </dl>
      ) : null}

      {verification.status !== "idle" ? (
        <dl className="rows">
          <dt>Verified by this page</dt>
          <dd>
            {verification.status === "verifying"
              ? "Fetching JWKS and checking the signature…"
              : null}
            {verification.status === "failed" ? (
              <span className="error">✗ {verification.message}</span>
            ) : null}
            {claims ? (
              <>
                <span className="ok">✓ signature, issuer, audience and expiry all check out</span>
                <table className="claims">
                  <tbody>
                    <tr>
                      <th>iss</th>
                      <td>
                        <code>{String(claims.iss)}</code> (pinned: <code>{FLUENT_AUTH_ISSUER}</code>
                        )
                      </td>
                    </tr>
                    <tr>
                      <th>aud</th>
                      <td>
                        <code>{String(claims.aud)}</code> (this App: <code>{APP_ID}</code>)
                      </td>
                    </tr>
                    <tr>
                      <th>sub</th>
                      <td>
                        <code>{claims.sub}</code> — stable per user, per app
                      </td>
                    </tr>
                    <tr>
                      <th>auth_method</th>
                      <td>
                        <code>{claims.auth_method}</code>
                      </td>
                    </tr>
                    <tr>
                      <th>scopes</th>
                      <td>
                        <code>{JSON.stringify(claims.scopes)}</code>
                      </td>
                    </tr>
                    <tr>
                      <th>addresses</th>
                      <td>
                        {claims.addresses ? (
                          <code className="block">{JSON.stringify(claims.addresses, null, 2)}</code>
                        ) : (
                          <span className="muted">
                            absent — the app does not hold the <code>addresses</code> scope
                          </span>
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </>
            ) : null}
          </dd>
        </dl>
      ) : null}

      {/* Linking X needs a Privy session in this page, which a Wallet login does not start. */}
      {FLUENT_WIDGET_CONFIG.sessionKeys ? null : (
        <LinkXBlock
          key={[
            widget.account.type,
            widget.account.address,
            ctx.session?.account.address ?? "",
          ].join(":")}
          accountType={widget.account.type}
          executionReady={widget.account.executionReady}
          getAuthToken={getAuthToken}
        />
      )}

      <h2>App backend</h2>
      <p className="muted">
        What an App does with the token: send it once to its own backend (
        <code>server/appBackend.ts</code>, a dev-server route), which verifies it against the JWKS,
        keys a user row on <code>sub</code>, and answers with its <em>own</em> cookie session. Every
        later request — <code>/api/me</code> — carries that cookie and never the Fluent token.
      </p>
      {!APP_BACKEND_MOUNTED ? (
        <p className="muted">
          This half is not running here. The backend above ships as a dev-server plugin rather than
          a deployed service, because an App's backend is the App's own — the demo shows the shape,
          not a service you can sign in to. Everything the page verifies above needed no backend at
          all. To try this half, run the demo locally: <code>pnpm --filter app-auth-demo dev</code>,
          then read <code>apps/auth-demo/server/appBackend.ts</code> — it is under a hundred lines.
        </p>
      ) : null}
      {APP_BACKEND_MOUNTED ? (
        <div className="actions">
          <span
            className="tip"
            data-tip="POST /api/login with the Fluent token as a Bearer header. The backend verifies it against the JWKS, upserts the user row by sub (logins +1), and answers with its own HttpOnly session cookie."
          >
            <button
              type="button"
              className="primary"
              disabled={!token || appBusy}
              onClick={appLogin}
            >
              Sign in to App backend
            </button>
          </span>
          <span
            className="tip"
            data-tip="GET /api/me with the session cookie only — no Fluent token in the request. The backend answers from its own store; logins does not change."
          >
            <button type="button" disabled={appBusy} onClick={appMe}>
              GET /api/me
            </button>
          </span>
          <span
            className="tip"
            data-tip="POST /api/logout — the backend deletes the session and clears the cookie. /api/me then returns 401 until you sign in again."
          >
            <button type="button" disabled={appBusy} onClick={appLogout}>
              Log out of App
            </button>
          </span>
        </div>
      ) : null}
      {APP_BACKEND_MOUNTED && appSession.status === "failed" ? (
        <p className="error">✗ {appSession.message}</p>
      ) : null}
      {APP_BACKEND_MOUNTED && appSession.status === "ok" ? (
        <dl className="rows">
          <dt>{appSession.via}</dt>
          <dd>
            <table className="claims">
              <tbody>
                <tr>
                  <th>sub</th>
                  <td>
                    <code>{appSession.user.sub}</code>
                  </td>
                </tr>
                <tr>
                  <th>address</th>
                  <td>
                    {appSession.user.address ? (
                      <code>{appSession.user.address}</code>
                    ) : (
                      <span className="muted">none — token carried no addresses</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <th>logins</th>
                  <td>
                    {appSession.user.logins} — counts sign-ins only; <code>/api/me</code> reads,
                    never increments
                  </td>
                </tr>
                <tr>
                  <th>answered at</th>
                  <td>{appSession.at}</td>
                </tr>
              </tbody>
            </table>
          </dd>
        </dl>
      ) : null}
    </section>
  );
}
