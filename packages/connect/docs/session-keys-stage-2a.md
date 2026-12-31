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

This stage covers the login, the credentials, the Session grant, which is the wallet's consent to
the session key and which a covered call asks for in [the consent window](#the-consent-window), and
the execution of covered calls with that grant. The SDK trusts the nine reviewed modules of chain
`20994` and of no other chain, and a covered call executes only when the service serves the same
manifest and a ready grant exists. See [the incomplete execution gate](#the-incomplete-execution-gate).
A testnet procedure ran on 2026-12-15 against the deployed service and wallet:
[the testnet result](#the-testnet-result) lists what it covered and what it left uncovered.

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
in progress, which becomes the current key only when that login's own callback completes, and for
each consent window open, which becomes the current key only once its Session grant is kept (see
[the consent window](#the-consent-window)). A pending
key whose login never completes is deleted only when the App's session on that chain ends, by a
logout or by a renewal that ends it. When the browser evicts the current
key, or the stored key no longer signs, the App account stays connected and the widget creates a
new key in its place on the next page load. Nothing restores the old key: anything granted to it is lost, and
`execute()` rejects with `consent_required` until the wallet grants the new one. Logging
out, or logging in as another account, also ends with a new key.

## Private tabs and refused storage

Before it creates a Session key, the widget checks once per page that IndexedDB keeps a write. A
browser that refuses IndexedDB (site data blocked, or storage that fails its transactions) gets
`FluentAuthError` `unsupported_host` from `getAuthToken()`, `execute()`, `signMessage()`,
`signTypedData()` and from the login itself, which never reaches the wallet login page. A browser
without Web Locks (`navigator.locks`), which the App's tabs share one session through, gets
`unsupported_host` from the login, before it leaves the page, from every `getAuthToken()` that
needs a renewal, and from an `execute()` about to send; nothing is sent then. No private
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

A `createBatchOp(...).execute()` of the App account executes with the session key when all of these
hold, read again before each Sponsorship request, before the signature and before the operation is
sent. The App's metadata, its active policy revision and its `module_manifest`, is read once per
operation, when it starts: a change made while the operation runs is seen by the next operation,
and the service still refuses a grant of a revision it no longer takes on every Sponsorship
request:

- the App's session, its account and its Session key are the ones the operation started with;
- a Session grant is kept for that key, is valid now and verifies as in [the Session
  grant](#the-session-grant);
- the grant is ready for the chain: it repeats the App's active policy revision, and every module
  of the App's `module_manifest` is one the SDK's table of reviewed modules trusts. A revision
  with permission groups lets the person choose some of them: the grant then holds the rules of
  each chosen group whole, in the revision's order and unchanged, and a call of a group left out
  goes to [the Wallet Review](#the-wallet-review). A revision without groups is one group, so its
  grant holds every rule;
- the grant covers every call of the operation.

**The table trusts the nine reviewed modules of chain `20994` and of no other chain, so a covered
call executes only when the service serves the same manifest and a ready grant exists.** With a kept
grant that is not ready for the chain, every covered call is refused with `consent_required`,
before any estimate, Sponsorship request or signature, and a call outside the grant still goes to
[the Wallet Review](#the-wallet-review)
([the testnet configuration](#the-testnet-configuration-for-consent)). The rest of this guide
describes what execution does with a ready grant.
`widget.account.executionReady` is `true` for the App account once the App's session is restored
and the App's policy read, with or without a grant, so an App that waits for it can send the first
call, which opens the consent itself; `execute()` does not read it. It stays `false` while no
consent can open: the App's metadata could not be read or has no active policy, or the browser
cannot keep a session key. Metadata that could not be read is read again, after 3 seconds and then
at doubling intervals of up to a minute, so the account turns ready once the service answers.

Execution with the session key is always silent and always paid by the App's Sponsorship:
`execute()` and `execute({ confirmation: "silent" })` show no Review, whatever the widget's Quick
sign says. `execute({ confirmation: "prompt" })`, `signMessage()` and `signTypedData()` go to
[the Wallet Review](#the-wallet-review) instead. An `execute()` that asks for a Gas token,
`sponsorship: "never"` in its options or in the config, or `userOperationGas`, rejects with
`consent_required` (or `unsupported_host`, as above) and opens no window: the Wallet Review is
always paid by the App's Sponsorship, so it has no way to send what the account pays for itself.
The Gas token a person picked in the widget is not read.

A call the App's policy covers, with no grant kept, first opens [the consent window](#the-consent-window).
Once the person allows and the grant is kept, the same `execute()` checks everything above again
and executes the operation, and its Promise resolves with the result: one click, one window, one
operation. A call outside the App's policy or the kept grant, or an operation with one such call,
opens no consent window: it goes to [the Wallet Review](#the-wallet-review), as does an operation
whose gas turns out above [the session ceiling](#session-gas); `out_of_policy` stays for an
operation the App's Sponsorship rules refuse. Operations asking while a window is open share it, and each
then executes on its own, in turn. An operation created before a logout, or before the account
changed, keeps refusing after it. Nothing is routed to Direct login's signing, to a redirect or to
the account paying its own gas instead.

A call is covered when the first rule of the App's policy with the call's contract and function
allows it. The call carries exactly the rule's `native_value_per_call`, no more and no less. Its
calldata is the canonical ABI encoding of the rule's function: no trailing bytes, no unusual
offsets, no dirty padding and no integer outside its width. Each argument meets the rule's one
condition on it: `equals` one value (`"account"` is the App account itself), `lte` a bound (an
unsigned integer only), or `any` value. The service checks a call the same way, and the grant's
Call policy enforces the `equals` and `lte` conditions on chain.

**Changed in this release:** before it, the `execute()` that opened the window rejected with
`consent_required` after the person allowed, and the App had to call `execute()` again. That call
now executes. An App that caught `consent_required` and called `execute()` again drops that retry:
it would send a second operation. `consent_required` still means that nothing was sent.

`execute()` captures the calls when `createBatchOp()` encodes them: changing the input or the
operation's `encodedCalls` afterwards changes nothing that is sent. To withdraw an operation before
it is sent, when the action the person chose changes or its view unmounts, pass an `AbortSignal` as
`execute({ signal })` and abort it: the operation sends nothing and rejects with `consent_required`,
while another operation waiting on the same consent goes on. An operation going to the Wallet
Review is withdrawn the same way until the wallet receives it, also while it waits behind a blocked
window's notice, which closes. An operation already submitted, or already received by the wallet,
cannot be withdrawn.

### Consent before any operation

`widget.requestConsent()` asks for the session's consent alone, for an App that wants the person to
allow its session before they choose an operation:

```tsx
import { FluentAuthError, useFluentWidget } from "@fluent.xyz/connect";

export function GrantSessionAccess({ onReady }: { onReady: () => void }) {
  const { widget } = useFluentWidget();
  // Called in the click itself: the consent window opens before requestConsent() returns.
  const grant = () =>
    widget.requestConsent().then(onReady, (error: unknown) => {
      if (error instanceof FluentAuthError) console.warn("No consent:", error.code);
    });
  return (
    <button type="button" onClick={grant}>
      Grant session access
    </button>
  );
}
```

Call it inside the person's click, as `execute()`. It opens the consent window, then verifies and
keeps the grant and checks it is ready for the chain; it estimates, sponsors, signs and sends
nothing. With a ready grant kept it resolves without a window. An `execute()` called while its
window is open shares it. It rejects as the table of [the consent window](#the-consent-window)
says, with `not_connected` while the App account is not connected, and with `unsupported_host` when
the browser does not keep the grant. Under Direct login and for an External wallet it resolves at
once: they need no Session grant. A reload keeps the grant, not an operation: nothing waits to be
sent after it.

An External wallet connected with the opt-in on is the Widget account as usual, and executes and
signs as without the opt-in, with no consent window ([errors.md](errors.md#fluentautherror)).

### Consent after each Wallet login

With `consentAtLogin: true` beside `sessionKeys: true`, the widget offers the consent right after a
Wallet login: once the login has come back to the App page, the App's rules are read and the
browser keeps the session key, and while no grant ready for the chain is kept for the login's new
key, it shows the notice "Choose what this App can do without asking" with a "Choose permissions"
button. The button calls `requestConsent()` inside that click and closes the notice. Each login
brings a new session key, so the notice is shown after every Wallet login, also when an earlier
grant expired or was made under an older revision. It is shown once per login and never for a
session restored on a reload, which asks for consent at its first covered call as above.

The notice closes when a grant is kept, by consent or by recovery, when the consent window answers
in any other way, when the session ends or changes, and when the widget unmounts. A refused or
closed window leaves the person signed in with no grant: a covered call opens the window again. A
blocked window offers the "Click to continue" of the consent window instead.

### One operation at a time

The first operation under a grant also enables the grant's permission on the account, and deploys
the account when it has no code. Two such operations must not race, so the operations of one
permission are sent one after another, across the App's tabs, and each waits for the inclusion of
the one before it. `localStorage` keeps the hash of the last operation sent, so a reload continues
the wait. An operation the chain has not included within 150 seconds of its approval cannot be
included any more, since its approval lasts 120: the next one then uses a fresh nonce key.

`execute()` resolves once the operation is included, with `atomic: true`, `sponsored: true` and the
`userOpHash`. When the included operation reverted, it rejects with `request_failed`, whose `cause`
holds the `transactionHash`; none of the calls took effect, and nothing is sent again.

## The signature envelope

The operation is a user operation of EntryPoint 0.7 whose nonce selects the grant's permission on
Kernel v3.3. The Session key signs it as a WebAuthn assertion made in the page, with no
authenticator prompt. The account signature is `0xff` followed by the ABI encoding of:

| Field | Value |
| --- | --- |
| `authenticatorData` | 37 bytes: 32 zero bytes, the flags `0x05` (user present, user verified) and a zero 4-byte counter |
| `clientDataJSON` | `{"type":"webauthn.get","challenge":"<hash>"}`, the operation's hash as base64url; `"type"` is at byte 1 and `"challenge"` at byte 23 |
| `responseTypeLocation` | `1`, the byte `"type"` is at |
| `r`, `s` | the ECDSA P-256 signature over `authenticatorData` and the SHA-256 of `clientDataJSON`, with a low `s` |
| `usePrecompiled` | `true`: the signer verifies with the chain's P-256 precompile |

While the permission is not installed yet, that signature travels inside Kernel's enable envelope,
beside the grant's `enable_signature` and the permission's data.

## Session gas

The gas of an operation is the sum of five limits: `callGasLimit`, `verificationGasLimit`,
`preVerificationGas`, `paymasterVerificationGasLimit` and `paymasterPostOpGasLimit`. The service
refuses a sum above its ceiling, and the SDK sends no such operation with the session key: it
signs nothing and opens [the Wallet Review](#the-wallet-review) for the same calls instead:

| Operation | Ceiling |
| --- | --- |
| deploys the account and enables the permission | 2,500,000, provisional |
| enables the permission of a deployed account | 2,000,000 |
| any later operation | the `max_operation_gas` of the grant's revision; 600,000 when it sets none |

The SDK reads `max_operation_gas` from the App metadata's active `policy_revision`, which an
operation runs only under when it is the grant's own revision; a value that is not a positive
integer counts as none. The service keeps that value within its platform maximum. The 2,500,000 is provisional: it is projected from an estimate on a deployed account and is to be
replaced by a value measured on a real new account.

The SDK estimates the whole operation at the bundler with a stub in place of the signature, as long
as the real one and wrapped in the enable envelope when the real one is, and with the grant's
paymaster. It then asks `POST /paymaster/{app_id}` with the App account's Auth token, stating the
estimated `verificationGasLimit`, and `callGasLimit` only for an operation that deploys the account.
The service decides the other limits, and the SDK sends the five as answered. An approval that
leaves one out, gives one wider than its field or names another paymaster than the grant's is
refused. The fee per gas is the chain's own gas price.

When the service itself refuses the operation with `session_gas_limit_exceeded`, the SDK does the
same: that one call goes to [the Wallet Review](#the-wallet-review) and the Session grant is kept.
The SDK never asks Sponsorship for that operation again on its own; the App's next call is tried
with the session key as usual, so a call that fits is sent and one that does not goes to the Review
again.

## Execution refusals

Each refusal rejects `execute()` with a `FluentAuthError`, and nothing is sent afterwards:

| `code` | When | What the App does |
| --- | --- | --- |
| `consent_required` | No Session grant ready for the chain covers the operation, the session, the key, the Widget account or the grant changed while it ran, its `signal` aborted, or the service no longer takes the grant (`grant_absent`, `grant_ended`, `revision_invalid` and the like) | Nothing was sent. When the person acts again, a new `execute()` from their click asks for a grant when none is kept; never retry automatically |
| `out_of_policy` | The App's Sponsorship rules refuse the target, the gas or the account, or the service refuses the operation as outside the grant. A call outside the App's policy or the grant, or gas above the ceiling, goes to [the Wallet Review](#the-wallet-review) instead | Change the call, or the App's policy or rules |
| `budget_exhausted` | The grant's cap for the period, the App's budget or one of its limits is used up | Wait for the next period, or raise the budget |
| `rate_limited` | Too many operations or requests | Wait, then retry |
| `request_failed` | The chain, the bundler or the service did not answer, refused a request or gave an answer that does not read or contradicts itself, or the included operation reverted | Retry unless the operation was sent; see below |
| `internal` | The service failed | Retry later |
| `bad_request` | The service cannot sponsor the operation as it was sent, a reverted simulation included | Read `cause.message`; a call that reverts is the App's to fix |
| `service_refused` | The service refused with a reason this package does not name | Log the `cause` and report it |

`unknown_app`, `app_mismatch`, `origin_not_allowed` and `origin_missing` mean what they mean for
`getAuthToken()`, whose codes also arrive when the Auth token cannot be renewed first.

Four reasons behind `request_failed` behave differently:

- `call gas estimate unavailable`, or HTTP 503 with JSON-RPC `-32603` (an estimate that timed out,
  or a busy service): the service could not estimate the operation in time. The SDK asks twice
  more, 500 ms apart, while the context is still current, and then rejects with the message "The
  network was slow to estimate the operation, so it was not sent. Try again." Nothing was sent.
- `session_nonce_conflict`: the nonce will never be sponsored again. The call rejects, and the next
  `execute()` uses a fresh nonce key, after a reload too.
- The `cause` of a session key operation has a `transactionHash`: the operation was included and
  reverted. Read the transaction before repeating the call.
- The message of a session key operation names a user operation and the `cause` has no
  `transactionHash`: it was sent, and whether the chain included it is not known. Read the App's
  state before repeating the call.

A `request_failed` from [the Wallet Review](#the-wallet-review) says less: neither the wallet's code
nor a hash in `cause` tells whether the operation was sent or included. Read the chain by those
hashes, or the App's state, before repeating the call.

A refusal of the App's Sponsorship carries its provenance in `cause`: `status` (HTTP), `requestId`
(the JSON-RPC id of the request), and when the answer has them `rpcCode`, `message`, `dataCode` and
`retryAfter`. Branch on `code`, not on these: an answer whose parts contradict each other is
`request_failed` whatever reason it names. `message` is left out unless it is plain words, and no
token, signature, URL or request body is in the error.

## The consent window

Once the App account is connected, the widget reads the App's policy from
`GET /wallet/apps/{app_id}?chain_id=` (see [the testnet configuration](#the-testnet-configuration-for-consent)).
A `createBatchOp(...).execute()` whose every call that policy covers, or a `requestConsent()`,
while no Session grant is kept for the session key, opens the wallet's consent page, the `/consent`
path of the origin of `walletLoginUrl`, with `window.open` before it returns: call it inside the
person's click, before any `await`, or the browser blocks the window. The window, as the Wallet
Review's, is 440 × 720 and asks the browser for the top-right of the App's window, 16 px in from
its right and top edges and kept on the screen; a browser or a phone may place it elsewhere. One
window serves every call made while it is open, in this page; another tab opens its own. No URL of
the window names the session key or the account. A login opens no window; a call the policy does not cover,
`signMessage()` and `signTypedData()` open [the Wallet Review](#the-wallet-review) instead.

A new session key is generated for each Session grant: the service grants a key once, live or
ended, so every consent window asks for a key no grant was ever given to. The widget creates it in a
pending slot while the window opens, and sends it in the `consent_request` once it exists. When the
wallet grants it and the grant verifies, the grant is kept, the new key becomes the current one and
the old key is deleted. When the person refuses or closes the window, or the session changes before
the grant arrives, the new key is deleted, and the current key and the kept grant stay as they were.
A kept grant that has expired, that names another policy revision than the App's active one, or that
an execution forgot because the service reported it ended (`grant_absent`, `grant_ended`,
`revision_invalid`) is not used: the next covered call or `requestConsent()` opens the window for a
new key. A grant ended from the Dashboard is found out at the next execution, which forgets it.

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

How each outcome reaches the App, from every `execute()` and `requestConsent()` waiting on the
window; only the first row sends anything, and only from an `execute()`:

| What happened | The call settles with | What the person sees |
| --- | --- | --- |
| The wallet granted, and the grant verified and was kept | `execute()` executes its operation and resolves with the result; `requestConsent()` resolves once the grant is ready | The window closes as the wallet leaves it |
| The wallet granted, and the browser did not keep the grant | `unsupported_host` | Nothing more |
| The wallet refused, or the person closed the window | `user_rejected`, with `cause` `4001` | Nothing more |
| The browser blocked the window | `window_blocked` | A notice with "Click to continue", whose click asks for consent alone: the operation that was blocked does not run, and the person acts again once allowed |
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

## The Wallet Review

The Wallet Review is the wallet's own Review of a request of the App account, in the `/review` path
of the origin of `walletLoginUrl`: the person confirms it there, and the wallet signs with the App
account's root Signer and, for an operation, sends it paid by the App's Sponsorship. Under the
opt-in these open it, with `window.open` before the call returns, so call them inside the person's
click, before any `await`:

- `execute({ confirmation: "prompt" })`, with or without a grant;
- an `execute()` with a call outside the App's policy, or outside the kept grant;
- an `execute()` whose gas the SDK finds above [the session ceiling](#session-gas), or that the
  service refuses with `session_gas_limit_exceeded`, after its Sponsorship request: that is after
  an `await`, so the browser usually blocks the window and the notice below opens it;
- `signMessage()` and `signTypedData()`.

A Gas token, `sponsorship: "never"` and `userOperationGas` keep rejecting with `consent_required`:
today's Review is always sponsored by the App, so it cannot send an operation the account pays for.

The window follows the version-1 protocol of [the consent window](#the-consent-window), and a
message counts only from the window this request opened, from the wallet origin, and after the
request was sent:

1. The wallet page sends `{ "v": 1, "type": "ready" }` to its opener.
2. The App page answers once, to the wallet origin only:
   `{ "v": 1, "type": "review_request", "app_id", "chain_id", "account", "calls": [{ "to", "value", "data" }] }`,
   `value` the native wei as a hex quantity (`0x0` for none) and `data` hex bytes. A signature sends
   exactly one of `message` (the string, or `{ "raw": hex }`) or `typed_data` (the EIP-712 object,
   every integer as a decimal string) instead of `calls`.
3. The wallet answers `{ "v": 1, "type": "reviewed", … }` or `{ "v": 1, "type": "refused", "code": 4001 }`.

How each answer reaches the App:

| What happened | The call settles with |
| --- | --- |
| `reviewed` with `user_op_hash` and `transaction_hash` | `execute()` resolves with `hash` and `hashes` the transaction hash, `userOpHash` the user operation hash, `atomic` and `sponsored` `true` |
| `reviewed` with `signature` | `signMessage()` or `signTypedData()` resolves with it |
| `reviewed` with `error.code` `sponsorship_refused` | `out_of_policy`: the App's Sponsorship rules refuse it, as they would for the session key |
| `reviewed` with any other `error.code` (`not_configured`, `not_signed`, `not_sent`, `not_confirmed`, `reverted`), or an answer that does not read | `request_failed`, whose message names the wallet's code; its `cause` carries `userOpHash` and `transactionHash` when the wallet named them. Neither the code nor a hash says whether the operation was sent or included: read the chain by them before repeating it |
| `refused`, or the person closed the window | `user_rejected`, with `cause` `4001` |
| The browser blocked the window | The call stays pending behind a notice with "Click to continue", whose click opens the Review of the same request once and settles the call with its answer. Dismissing the notice rejects with `window_blocked` |
| The browser cut the window's link to the App page | `opener_lost` |
| The App aborted the operation's `signal`, the session changed, or no answer came within ten minutes, before the wallet received the request | `consent_required`: the wallet never had the request. The window and any notice close |
| The session changed, or no answer came within ten minutes, after the wallet received the request | For calls, `request_failed`: whether the wallet sent them is not known, so read the chain before repeating them. For a signature, `consent_required`. The window closes. An abort of the `signal` then changes nothing |

Any other refusal of the wallet (an unregistered origin, another account, a request it cannot read)
is shown in the wallet only: the App learns that the window closed, which settles as
`user_rejected`. Signing in the Wallet Review needs a wallet that serves it: until it does, the
wallet shows the request as one it cannot read, and the person's close settles the call as
`user_rejected`.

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
A recovered grant executes as one the window returned; like it, it leaves every call with
`consent_required` while it is not ready for the chain.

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

Before a Session grant is ready for use on a chain, the SDK requires every module of the
`module_manifest` to match, by address, `code_hash` and `source_commit`, a table of reviewed
modules the SDK pins for that chain. The table holds the nine reviewed modules of chain `20994` and
of no other chain. Neither the service's manifest nor the presence of code at an address replaces
the table: a manifest that differs from it in one value leaves every grant not ready.

## The demo App's configuration

The one App whose session keys are on for testing:

| Setting | Value |
| --- | --- |
| `appId` | `app_8908941315934a06b738c6804ce26132` |
| App page and `redirectUri` | `http://localhost:5173/` |
| Chain | `20994`, Kernel v3.3 and EntryPoint 0.7 |
| BLEND `0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E` | `transfer(account, 0)` |
| stBLEND `0xcd78874E6625557C3C50891969ac1040DE26E097` | `deposit(0, account)` |
| Paymaster | `0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56` |
| Longest grant | 86400 seconds |

`account` is the App account itself, and the two calls move no value. Any other recipient, amount,
function or contract is outside the policy: the session key sends none of them, and `execute()`
opens [the Wallet Review](#the-wallet-review) for it instead. It rejects with `out_of_policy` only
when the App's Sponsorship rules refuse it there too.

## What stays deferred

- **Trusted modules.** The SDK trusts the nine reviewed modules of chain `20994` and of no other
  chain. [The testnet result](#the-testnet-result) lists what ran against them and what did not.
- **The default.** The 0.10.0 default is deferred: the opt-in stays off unless the App sets it.
- **Stage 2b.** Signing messages and typed data with a session key, and consent by redirect for a
  browser that opens no window. Signatures go to [the Wallet Review](#the-wallet-review) today,
  and a browser that cannot keep a session key is refused with `unsupported_host`.
- **A Review the account pays for.** The Wallet Review is always paid by the App's Sponsorship, so
  a Gas token and `sponsorship: "never"` reject with `consent_required`.
- **Networks.** The opt-in runs on testnet only.

## The testnet result

The procedure ran on 2026-12-15 on Fluent testnet, chain `20994`, with
[the demo App](#the-demo-apps-configuration) served from a local build of SDK tree `2ce6831f`, pull
requests #266 and #267 combined, which trusts the nine reviewed modules, against the deployed
service at commit `b4ccd12e` and the deployed wallet. It sent real sponsored operations with the
explicit permission of the person who owns the accounts and the budget.

The first attempt, at 08:24Z, was refused with `session_gas_limit_exceeded`: the demo App's policy
needs more gas to enable than the ceiling then allowed. #267 and the service raised the
[Session gas](#session-gas) ceilings to 2,000,000 for an enable on a deployed account and
2,500,000 for an enable that deploys it, and every result below ran with them.

On a deployed account, it covered:

- **The first covered call.** It carried the enable envelope, was sponsored and was included in
  block 45339463.
- **A call with the permission installed.** The next call opened no window, carried no enable
  envelope and was included in block 45339473.
- **Two calls at once on a fresh grant.** One enabled the permission and the other followed its
  inclusion without enabling it again: blocks 45339658 and 45339664.
- **A lost consent answer.** The grant was stored and the browser's copy of the answer dropped.
  The reopened App found the grant live, and its next call opened no window.
- **A reload while an operation was pending.** The first send got no answer and was never included.
  After the reload the SDK waited out that operation's inclusion deadline and sent it again with the
  same nonce: one inclusion, in block 45339942, and one enable.
- **A lost Session key.** With the key deleted, the next call asked for consent again and nothing
  was sent.
- **A changed recipient, amount or target.** Each was refused as `out_of_policy`: no window opened
  and nothing was sent.

Later the same day it covered:

- **Logout.** After Disconnect in the widget, the SDK ended the Session grant on the service and the
  demo App could no longer start a covered call. Nothing was sent.
- **Login again.** The same person logged in again through the wallet.
- **A 15-minute grant.** The consent window offered 15 minutes, 1 hour and 24 hours. With 15 minutes
  chosen, the end the window showed, the end in the signed grant and the end the service stored
  were the same instant.
- **A covered call within the grant.** One sponsored operation ran with no consent window and was
  included in block 45347746.
- **Expiry.** After the grant's end the service reported it ended as expired, the next covered call
  asked for consent again, and nothing was sent.
- **Inclusion windows.** Checked in the code, not on chain: the SDK waits 150 seconds for
  inclusion, longer than the service's 120-second paymaster approval, and never resends an
  operation. When one was not included, the next operation uses a fresh nonce key, and the old one
  can no longer be included because its approval has ended.
- **iOS Safari in the Simulator.** A person logged in with X in Safari on the iOS Simulator, allowed
  a grant and ran a covered call with no window: transaction
  `0xf4bc98cf653d565b19d7870d88ef1ccbde89eebdb97e33bb8ebf56510c27b121`, block 45354468, status 1.
  That account was already deployed, so the factory path did not run. This ran the earlier flow,
  in which the call that opened the window rejected with `consent_required` and a second call
  executed; it is not evidence for the flow this release describes.

Every run above predates this release's consent flow, in which the `execute()` that opens the
consent window executes after the person allows. That flow, and `requestConsent()`, ran only
against fakes. Its live check is pending: the user runs click, window, Allow and the result on the
original invocation, and Cancel, in real macOS Safari and real iOS Safari, recording each
browser's version, under a send limit agreed for that check alone.

Uncovered:

- **A new account's first operation.** No operation went through the factory, so its 2,500,000 gas
  ceiling is not checked against a real first operation.
- **A real iPhone.** The iOS run used the Simulator only.
- **Ending a grant without logging out.** The SDK has no public API for it; only logout ends a
  grant.
- **Live consent refusals.** The wallet's refusals of a wrong origin, a wrong window and a wrong
  account are covered by its unit and browser tests with fakes only, never live against the
  deployed wallet.
- **Service session expiry in real time.** No Service session was left to reach its thirty-day
  end; that expiry is checked on fixtures only.

The SDK's own tests run on offline fixtures, where the chain, the bundler, the service and the
wallet window are faked. Such a run is not a chain receipt and says nothing about the deployed
modules.
