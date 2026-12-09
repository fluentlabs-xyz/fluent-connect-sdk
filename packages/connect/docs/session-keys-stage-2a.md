# Session keys: the Wallet login opt-in

> **Experimental.** The session key login is a 0.9.x opt-in on testnet. Its three options,
> `sessionKeys`, `redirectUri` and `walletLoginUrl`, are `@experimental` and may change or be
> removed in a minor release ([experimental.md](experimental.md#sessionkeys)).
> The 0.10.0 default is deferred: without the opt-in the widget logs in with Direct login, as before.

With the opt-in on, a person who picks X, Google or email in the connect dialog leaves the App's
page for Fluent's wallet login page and comes back to the App with a one-time code: a Wallet
login. The widget redeems the code for the App account's Auth token, keeps a Session key for that
account in the browser, and renews and ends the App's session itself. The terms are defined in
[concepts.md](concepts.md) and the repository's glossary.

This stage covers the login and the credentials only. The App account cannot execute or sign
yet: see [the incomplete execution gate](#the-incomplete-execution-gate).

## Turn the opt-in on

Set three options of `FluentWidgetConfig` ([configuration.md](configuration.md)):

- `sessionKeys: true` turns the opt-in on. It is refused on any `network` but `"testnet"`.
- `redirectUri` is the page of the App the wallet login page returns the tab to: an `https:` URL
  with no credentials, no query and no fragment.
- `walletLoginUrl` is the address of Fluent's wallet login page: an `https:` URL with no
  credentials and no fragment.

Both may be `http:` only on `localhost`, `127.0.0.1` or `[::1]`, for local development; any other
host needs `https:`.

`privyClientId` is not read with the opt-in on, and the connect dialog offers X, Google and email
but no passkey. An External wallet connects and works as it does without the opt-in.

`<FluentWidget>` throws `FluentWidgetConfigError` from its render when these options cannot be
used: `invalid_option` naming `sessionKeys` on a network other than testnet or for a value that
is not a boolean, `missing_option` naming `redirectUri` or `walletLoginUrl` when it is absent, and
`invalid_option` naming it when it is not a URL of the shape above
([errors.md](errors.md#fluentwidgetconfigerror)).

## The wallet redirect login

Picking a method first creates the Session key, then navigates the tab to `walletLoginUrl` with
exactly these query parameters:

| Parameter | Value |
|---|---|
| `app_id` | the App's `appId` |
| `method` | `x`, `google` or `email` |
| `redirect_uri` | `redirectUri`, verbatim |
| `state` | 32 random bytes, base64url, fresh for each attempt |
| `code_challenge` | the base64url SHA-256 of a fresh code verifier (PKCE S256) |

The state and the code verifier stay in the tab's `sessionStorage` for 10 minutes (600000 ms);
they never leave the browser in the URL. When `sessionStorage` cannot keep them, or the Session
key cannot be created, the login rejects with `FluentAuthError` `unsupported_host`, shown in the
dialog, and the tab does not leave.

The wallet login page returns the tab to `redirectUri` with `code` and `state` in the query. On
load, the widget redeems the code only when all of these hold: the page is the exact origin and
path of `redirectUri`, the tab holds an attempt younger than 10 minutes for the same `appId` and
`redirectUri`, and the returned `state` equals the attempt's. A matching attempt is used once, also
when it has expired or its code is then refused, and `code` and `state` are removed from the
address bar; every other query parameter and the hash stay. A callback that matches no attempt is
left as it is and redeems nothing, and a code or state in the fragment is ignored.

A login whose callback returns after the App's session on the chain ended in this browser, by a
logout in any tab or a renewal that ended it, redeems nothing: its attempt is used up, the App
account stays disconnected, and the person logs in again.

## Callback prerequisites

The redemption is a `POST /auth/token` to the service from the App's page, with exactly
`{ code, code_verifier }` and no bearer. For it to happen:

- Fluent registers the exact `redirectUri` for the App: the wallet login page sends the tab back
  only to a registered value, compared character for character, case included.
- The page at `redirectUri` renders `<FluentWidget>` with the same `appId`, `redirectUri` and
  `walletLoginUrl` as the page the login started from, in the same tab: the attempt lives in that
  tab's `sessionStorage`, so a callback opened in another tab or for another App is not redeemed.
- The service accepts requests from the App's origin, as it does for Auth tokens.

A refused redemption, for example an expired code (`401`), is sent once and not retried; the tab
is not sent back to the wallet. The App account stays disconnected and `getAuthToken()` rejects
with `not_connected` until the person logs in again.

## Key loss

The Session key is a non-extractable ECDSA P-256 key pair in the App origin's IndexedDB: its
private key cannot be read or exported by any script. The browser holds one current key per App and
chain, bound to the App account it was made for, and a separate pending key for each Wallet login
in progress, which becomes the current key only when that login's own callback completes. A pending
key whose login never completes is deleted only when the App's session on that chain ends, by a
logout or by a renewal that ends it. When the browser evicts the current
key, or the stored key no longer signs, the App account stays connected and the widget creates a
new key in its place on the next page load. Nothing restores the old key: anything granted to it is lost, and
`execute()`, `signMessage()` and `signTypedData()` keep rejecting with `consent_required`. Logging
out, or logging in as another account, also ends with a new key.

## Private tabs and refused storage

Before it creates a Session key, the widget checks once per page that IndexedDB keeps a write. A
browser that refuses IndexedDB (site data blocked, or storage that fails its transactions) gets
`FluentAuthError` `unsupported_host` from `getAuthToken()`, `execute()`, `signMessage()`,
`signTypedData()` and from the login itself, which never reaches the wallet login page. A browser
without Web Locks (`navigator.locks`), which the App's tabs share one session through, gets
`unsupported_host` from the login, before it leaves the page, and from every `getAuthToken()` that
needs a renewal; nothing is sent then. No private
key is written anywhere else, and nothing falls back to Direct login.

A private window that keeps IndexedDB for its lifetime logs in normally; its Session key and
credentials last as long as the window. A new private window starts with neither, and a login there
creates a new key.

## Renewal and logout failures

`getAuthToken()` returns the redeemed Auth token while it is valid. Within
`authTokenRenewalOffsetSeconds` of its expiry the next call renews it with one
`POST /auth/refresh` carrying `{ refreshToken }`, without leaving the page; concurrent callers on
the page share that one renewal, and so do the other tabs of the App, through Web Locks
(`navigator.locks`). A browser without Web Locks is refused with `unsupported_host` and sends
nothing ([above](#private-tabs-and-refused-storage)). The rotated refresh credential replaces the
spent one. A renewal fails as follows:

| Answer | What happens |
|---|---|
| `401` (`invalid_refresh_token`, `refresh_token_reused`) | The session in this browser ends; the call rejects with that code. |
| no answer (the request failed or its response was lost) | The session in this browser ends, since the credential may already be spent; the call rejects with `request_failed`. It is never sent again. |
| `403`, `429`, `5xx` | The credential is kept for the next call; the call rejects with the service's code. |
| an answer that arrives after a logout or a login as another account | It is neither returned nor stored; the call rejects with `not_connected`. |
| `localStorage` refuses to record that the credential is being presented | Nothing is sent and the credential is kept for the next call; the call rejects with `unsupported_host`. |
| `localStorage` refuses to keep the renewed credentials | The session in this browser ends, the renewed refresh credential is revoked, and the spent one is never sent again; the call rejects with `unsupported_host`. |

A Wallet login whose new credentials `localStorage` refuses to keep connects nothing: the session
it would have replaced ends in this browser, and both refresh credentials are revoked. The login
reports `unsupported_host` in the dialog.

`disconnect()` first ends the session in this browser. Before it waits on anything, it retires the
App account's credentials, so no call on the page returns their Auth token and the account is shown
disconnected; then it deletes the App's Session keys on the chain, current and pending. Then, when
the browser knows of a grant to the current Session key, it asks the service to delete it
(`DELETE /me/grant` with the Auth token, renewed first when it has expired), and it revokes the
refresh credential with `POST /auth/revoke`. Every step runs whatever the one before it answered,
and `disconnect()` resolves only when all of them succeeded.

The credentials are retired durably when `localStorage` removes them, or, when it refuses the
removal, overwrites them with a record no page reads: other tabs and later page loads then find no
session either. When `localStorage` refuses both, the credentials stay stored and only the page that
called `disconnect()` stops using them: another tab or a reload still reads them, and their Auth
token stays valid at the service until it expires. A Session key whose deletion IndexedDB does not
commit stays stored too, and when `localStorage` refuses to record the session's end, a login
started before the logout can still complete. In each case `disconnect()` still runs the remote
steps, then rejects with `FluentAuthError` `unsupported_host`. To recover, ask the person to clear the site data of the App's
origin in the browser's settings, or to use a browser that lets the App's page write its storage,
and to log in again.

Otherwise, when a remote step fails, `disconnect()` rejects with the first failure, after the local
cleanup has finished, and the person is logged out of this browser. The remote cleanup is then
incomplete: a grant that was not deleted stays at the service, and a refresh credential that was
not revoked stays valid until it expires on its own. Where the browser has Web Locks and the Auth
token had expired while another tab of the App was renewing it, the logout waits for that renewal,
and the tab that receives the renewed token deletes the grant and revokes the credential for it; if
that tab closes first, `disconnect()` rejects with `not_connected` and the grant is not deleted.
Without Web Locks, a logout whose grant deletion needs a renewal deletes no grant, still revokes the
refresh credential, and rejects with `unsupported_host`.

## The incomplete execution gate

The App account is shown as connected, but `widget.account.executionReady` stays `false`: its
Session key has no grant yet, and this stage has no consent step to ask for one. So
`createBatchOp(...).execute()`, `signMessage()` and `signTypedData()` reject with
`FluentAuthError` `consent_required` (or `unsupported_host`, as above) before any Review, gas
estimate, Sponsorship request or wallet window, in Prompt mode and in Silent mode alike. An
operation created before a logout keeps refusing after it. Nothing is routed to Direct login's
signing instead.

An External wallet connected with the opt-in on is the Widget account as usual, and executes and
signs as without the opt-in ([errors.md](errors.md#fluentautherror)).
