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

This stage covers the login, the credentials and the Session grant: the wallet's consent to the
session key, which a covered call asks for in [the consent window](#the-consent-window). The App
account cannot execute or sign yet: see [the incomplete execution gate](#the-incomplete-execution-gate).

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

The App account is shown as connected, but `widget.account.executionReady` stays `false`: this
stage obtains and keeps a Session grant, and does not execute with it. So
`createBatchOp(...).execute()`, `signMessage()` and `signTypedData()` reject with
`FluentAuthError` `consent_required` (or `unsupported_host`, as above) before any Review, gas
estimate, Sponsorship request or root signing, in Prompt mode and in Silent mode alike:
`execute({ confirmation: "silent" })` and `execute({ confirmation: "prompt" })` both reject. A
call the App's policy covers, with no grant kept, first opens [the consent window](#the-consent-window)
and still rejects with `consent_required` once the grant is kept; with a grant kept it opens no
window and rejects with `consent_required` at once. An operation created before a logout, or
before the grant was kept, keeps refusing after it. Nothing is routed to Direct login's signing
or to a redirect instead.

An External wallet connected with the opt-in on is the Widget account as usual, and executes and
signs as without the opt-in, with no consent window ([errors.md](errors.md#fluentautherror)).

## The consent window

Once the App account is connected, the widget reads the App's policy from
`GET /wallet/apps/{app_id}?chain_id=` (see [the testnet configuration](#the-testnet-configuration-for-consent)).
A `createBatchOp(...).execute()` whose every call that policy covers, while no Session grant is
kept for the session key, opens the wallet's consent page, the `/consent` path of the origin of
`walletLoginUrl`, with `window.open` before `execute()` returns: call it inside the person's click,
before any `await`, or the browser blocks the window. No URL of the window names the session key
or the account. A login, a call the policy does not cover, and `signMessage()` or
`signTypedData()` open no window.

The window and the App page exchange version-1 messages with `postMessage` (the A.4 contract):

1. The wallet page sends `{ "v": 1, "type": "ready" }` to its opener.
2. The App page answers that window once, with `targetOrigin` set to the wallet origin:
   `{ "v": 1, "type": "consent_request", "app_id", "chain_id", "account", "session_pubkey": { "x", "y" } }`.
3. The wallet answers `{ "v": 1, "type": "granted", "grant": { … } }` with the Session grant, or
   `{ "v": 1, "type": "refused", "code": 4001 }`.

A message counts only when it comes from the window this request opened and from the wallet
origin: a message from another frame, another origin or a window a later click replaced is
ignored. A `granted` grant is kept only once it verifies (see [the Session grant](#the-session-grant));
one that does not is ignored and the window stays open. A request settles once, removes its
listener and timers, and closes its window when it ends early.

How each outcome reaches the App, from the `execute()` that opened the window:

| What happened | `execute()` rejects with | What the person sees |
| --- | --- | --- |
| The wallet granted, and the grant verified and was kept | `consent_required` (this stage does not execute) | The window closes as the wallet leaves it |
| The wallet refused, or the person closed the window | `user_rejected`, with `cause` `4001` | Nothing more |
| The browser blocked the window | `window_blocked` | A notice with "Click to continue", whose click opens the window again |
| The browser cut the window's link to the App page | `opener_lost` | Nothing more; the message names `same-origin-allow-popups` |
| The browser cannot keep a session key | `unsupported_host` | A notice with "Open in browser", whose click opens the page in a new browser tab |
| No answer within ten minutes, or the session changed | `consent_required` | The window closes |

`opener_lost` is how a page served with `Cross-Origin-Opener-Policy: same-origin` fails: the
browser severs the window from its opener, so no message can reach the App. Serve the App page
with `Cross-Origin-Opener-Policy: same-origin-allow-popups` (or none). The widget tells it from
a person closing the window by its timing: a window that reads closed within about a second of
opening, before its `ready`, lost its opener; one closed later is a refusal.

A logout, or a change of the App, the network, the account or the session key, in this tab or
another, while the window is open settles the call without success, closes the window and keeps
nothing it returns; a "Click to continue" offered before the change opens nothing after it. No outcome falls back to a
redirect, a wallet login or root signing.

## The Session grant

A Session grant is the wallet's consent to one session key: what the App account lets it do, on
which chain, and until when. The wallet sends its twelve fields (the A.5 contract):

| Field | What it holds |
| --- | --- |
| `app_id` | The App the grant is for |
| `app_origin` | The App page origin the wallet saw; it must be this page's origin |
| `chain_id` | The chain the grant is for |
| `account` | The App account |
| `session_pubkey` | The session key, `{ "x", "y" }` |
| `revision` | The App's policy revision the grant was made under |
| `policy` | The rules, the native value and token caps, the `period`, the `paymaster`, the `permission_flag` and the `valid_after`/`valid_until` window |
| `permission_id` | The ZeroDev permission id of the policy and the session key |
| `enable_signature` | The root signature that enables the permission |
| `init_code` | The account's init code, or `0x` once deployed |
| `action` | The executor action the permission runs |
| `validity` | `valid_after` and `valid_until`, the policy's window |

The widget keeps a grant, from the window or from recovery, only when it names this App, this
page's origin, this chain, this App account and this session key, is valid now, carries exactly
these fields, and its `permission_id` is the id the installed `@zerodev/permissions` derives from
its policy and the session key with the `NOT_FOR_VALIDATE_SIG` flag: a changed rule, value,
expiry, paymaster or flag, another id, key or account, a missing paymaster pin, or any extra
field is refused. The policy's contracts are those of the App's `module_manifest`, the pinned
ZeroDev and Kernel modules of the chain.

The kept grant is stored in `localStorage` with the known grant record of the App account on its
chain, which a logout removes, as does a login that replaces the session.

## Recovering a lost Session grant

When the window's answer is lost (the tab closed or reloaded before it arrived), the grant still
lives at the service. A restored session whose key has no kept grant, while the App's policy is
active, reads it back with the App's Auth token: `GET /me/grant?chain_id=<chainId>&pubkey=<0x04…>`,
for the session key this browser still holds. A live and usable answer is verified as above and
kept; an absent, ended, expired or unusable one, or one that does not verify, is not, and the next
covered call opens the consent window again. A session key the browser lost is never looked up:
its replacement has no grant, and asks again. A logout, or a change of the App, the
network, the account or the session key while the lookup is in flight keeps nothing it returns, and a grant `localStorage` refuses to store is not kept either.
Until this stage executes, a kept grant still leaves every call with `consent_required`.

A logout ends the kept grant at the service with `DELETE /me/grant?chain_id=<chainId>&pubkey=<0x04…>`
before it revokes the refresh credential (see [renewal and logout failures](#renewal-and-logout-failures)).

## The testnet configuration for consent

Consent runs on Fluent testnet, chain `20994`. It needs the App registered at
fluent-connect-service with session keys on: `GET /wallet/apps/{app_id}?chain_id=20994` answers
the App's `origins`, `session_keys: true`, an active `policy_revision` (its `rules`, caps,
`period`, `max_grant_lifetime_seconds` and `paymaster`) and the chain's `module_manifest`. The
App page origin must be one of its `origins`, and `walletLoginUrl` must point at the wallet whose
`/consent` page answers. With no such App, or no active revision, no call is covered and every
call rejects with `consent_required` without a window.

No Session grant is ready for use on a chain yet. Before one is, the SDK requires every module of
the `module_manifest` to match, by address, `code_hash` and `source_commit`, a table of reviewed
modules the SDK pins for that chain. The table ships empty: the owner's reviewed values for each
module are required before chain use, and neither the service's manifest nor the presence of code
at an address replaces them.
