# Errors

Every error the widget hands an App on purpose is an instance of one of six classes, each with
a string `code`. This page lists every code of each class, the call that throws it today, what it
means and what to do. The [API reference](api.md#auth-and-errors) holds the declarations.

## How to branch

Check the class with `instanceof`, then `switch` on `code`. Keep a `default` branch in every
`switch` over a code or status union: a later release may add a code, and a `switch` without a
`default` branch would then fall through in silence.

```ts
import {
  FluentAuthError,
  FluentReviewRejectedError,
  FluentSponsorshipFallbackError,
} from "@fluent.xyz/connect";

export function describeError(error: unknown): string {
  if (error instanceof FluentReviewRejectedError) return "You dismissed the request.";
  if (error instanceof FluentSponsorshipFallbackError) {
    switch (error.code) {
      case "unreachable":
        return "Fluent could not be reached. Check your connection and try again.";
      default:
        return "The operation could not be sent.";
    }
  }
  if (error instanceof FluentAuthError) {
    switch (error.code) {
      case "not_connected":
        return "Connect first.";
      case "rate_limited":
        return "Too many requests; try again in a minute.";
      default:
        return `Sign-in failed (${error.code}).`;
    }
  }
  return "Something went wrong.";
}
```

An error a call does not list here (a wallet's own refusal, a reverted call outside the session key opt-in, a network failure)
reaches the App as it was thrown: keep a fallback for it too. The exception is
[`FluentSponsorshipFallbackError`](#fluentsponsorshipfallbackerror), which wraps such errors.

The calls named in "Thrown by":

| Call | Where it is |
|---|---|
| `<FluentWidget>` | rendering the widget with its `config` |
| `execute()` | `widget.createBatchOp({ calls }).execute()` |
| `signMessage()`, `signTypedData()` | `widget.signMessage(…)`, `widget.signTypedData(…)` |
| `getAuthToken()`, `linkX()` | the render context, or `useFluentWidget()` |
| `useLinkX()` | its `linkX()`, which also keeps the error in `error` |

## `FluentWidgetConfigError`

Thrown during the render of `<FluentWidget>` when its `config` cannot be used, so the nearest
error boundary catches it. The config is resolved again on every render that passes a new
`config` object: keep `config` stable (a module constant or a memo). The message names the
option to fix. See [configuration.md](configuration.md).

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `missing_option` | `<FluentWidget>` | A required option is absent: `config` itself `undefined` or `null`, `appId` or `privyClientId` absent or empty (`privyClientId` is not read with the experimental `sessionKeys` on), `redirectUri` or `walletLoginUrl` absent with `sessionKeys` on, or `network` `undefined` or `null` (an empty `network` is `invalid_option`). | Pass the option; `network` has no default. |
| `invalid_option` | `<FluentWidget>` | An option holds a value the widget cannot use: an `appId` or `privyClientId` of the wrong shape, a `network` other than `"testnet"` and `"mainnet"`, a `customOAuthRedirectUrl` that is not an absolute HTTPS URL, a `gasPayment.defaultToken` that names no Gas token of the Network, an `enabledAuthMethods` or `quickSign.whitelistAddresses` that is not a list, a `quickSign.whitelistAddresses` entry that is not an address, an `avatar.defaultLogoUrl` that is not a string, a `sessionKeys` that is not a boolean or is `true` on a `network` other than `"testnet"`, a `consentAtLogin` that is set and not a boolean, a `redirectUri` or `walletLoginUrl` that is not an `https:` URL without credentials and fragment, or an `http:` one on a host other than `localhost`, `127.0.0.1` and `[::1]`, or a `redirectUri` with a query. | Fix the value the message names. |
| `removed_option` | `<FluentWidget>` | An option an earlier release removed is still passed: `clientId`, `partnerId`, or an `authMode` other than `"direct"` (`"direct"` only logs a warning). | Remove the option. |
| `invalid_fee_source` | `<FluentWidget>` | The experimental `execution.feeSource` is neither `"chain"` nor `"bundler"`. | Fix it, or leave `execution` out. |
| `invalid_receipt_source` | `<FluentWidget>` | The experimental `execution.receiptSource` is neither `"chain"` nor `"bundler"`. | Fix it, or leave `execution` out. |
| `invalid_chain_check_before_sign` | `<FluentWidget>` | The experimental `execution.chainCheckBeforeSign` is not a boolean. | Fix it, or leave `execution` out. |

## `FluentAuthError`

A refused Auth token, signature or X link, or a refused Batch operation of the App account under
the experimental session key opt-in, the only account whose `execute()` rejects with it. `code` is a `FluentAuthErrorCode`; `status` is the
service's HTTP status when the service refused. Where the service answers with a code of its
own, this package names it here. A service code this package does not name arrives as
`service_refused` from `getAuthToken()`, and as `link_failed` from `linkX()`. Not every rejection
of `getAuthToken()` is a `FluentAuthError`: a failure to read a Fluent ID's Direct-login
credential arrives as it was thrown.

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `not_connected` | `getAuthToken()`, `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | No Widget account is connected, an External wallet's client is not ready, or the account is no longer authorized when its Sign-in challenge is about to be signed. | Wait for `widget.account.executionReady` to be `true`; reconnect if the External wallet's account changed. |
| `root_signer_required` | `signMessage()`, `signTypedData()` | Neither of a Fluent ID's signing paths signs with its root Signer. A guard: no configuration of the widget reaches it today. | Report it to Fluent. |
| `login_credential_missing` | `getAuthToken()` | A Fluent ID's Direct login left no credential in the page, or the renewal of an expired one brought none. | Ask the person to connect again. |
| `origin_mismatch` | `getAuthToken()` | The Sign-in challenge names an origin other than the page's, so the External wallet was not asked to sign. | Report it to Fluent with the page's origin. |
| `request_failed` | `getAuthToken()`, `execute()`, `signMessage()`, `signTypedData()` | The request did not reach the service, its answer carried no code or no token, the Sign-in challenge names an unknown chain, the External wallet could not switch to its chain or sign it, or the renewal of a Fluent ID's expired Direct-login credential failed or brought no new credential to the page within 10 seconds. From `execute()`: the chain, the bundler or the App's Sponsorship did not answer or refused a request, or its answer does not read, or the included operation reverted. With the experimental session key opt-in, `execute()`, `signMessage()` and `signTypedData()` also reject with it when the wallet's Review ends with an error other than `sponsorship_refused` (`not_configured`, `not_signed`, `not_sent`, `not_confirmed`, `reverted`) or with an answer that does not read; its message names the wallet's code and its `cause` carries the `userOpHash` and `transactionHash` the wallet named. `execute()` also rejects with it when the wallet received the calls of its Review and did not answer within ten minutes, or the session changed first: whether the wallet sent them is not known. | Retry once the network is back; approve the chain switch or switch by hand before retrying. Report a challenge for an unknown chain to Fluent. After a session key `execute()`, see [session-keys-stage-2a.md](session-keys-stage-2a.md#execution-refusals): a message that names a user operation means it was sent, and a `transactionHash` in `cause` that it reverted. After the wallet's Review, neither its code nor a hash says whether the operation was sent: read the chain by the hashes in `cause`, or the App's state, before repeating it. |
| `service_refused` | `getAuthToken()`, `execute()` | The service refused with a code this package does not name; the message carries that code, and from `execute()` the `cause` too. | Log the message and report it. |
| `unknown_app` | `getAuthToken()`, `execute()` | The service does not know the App's `appId`. | Check `appId`. |
| `app_not_auth_enabled` | `getAuthToken()` | Auth tokens are not enabled for the App. | Ask Fluent to enable them. |
| `origin_not_allowed` | `getAuthToken()`, `execute()` | The page's origin is not registered on the App. | Ask Fluent to add the origin. |
| `origin_missing` | `getAuthToken()`, `execute()` | The request carried no origin. | Call from a page, not from a worker or a server. |
| `bad_request` | `getAuthToken()`, `linkX()`, `useLinkX()`, `execute()` | The service refused the request body. | Report it to Fluent: the request is this package's. |
| `challenge_unknown` | `getAuthToken()` | The service does not know the Sign-in challenge the External wallet signed. | Call again. |
| `challenge_used` | `getAuthToken()` | The Sign-in challenge was already used. The call retries once with a fresh one, which prompts the External wallet again, and rejects with whatever the retry fails with. | Call again. |
| `challenge_expired` | `getAuthToken()` | The Sign-in challenge expired before it was signed. Retried once, as above. | Call again. |
| `app_mismatch` | `getAuthToken()`, `execute()` | The credential or challenge belongs to another App. | Check `appId`. |
| `invalid_signature` | `getAuthToken()` | The External wallet's signature over the Sign-in challenge does not verify. | Call again; a smart-contract wallet must be deployed to sign the Sign-in challenge. |
| `signature_prefix_rejected` | `getAuthToken()` | The External wallet signed with a prefix the service refuses. Retried once, as above. | Call again. |
| `address_already_linked` | `getAuthToken()` | The External wallet is already bound to another person. | Tell the person to use the account it is bound to. |
| `invalid_login_credential` | `getAuthToken()` | The service did not accept a Fluent ID's Direct-login credential. | Ask the person to connect again. |
| `no_signer` | `getAuthToken()` | The service finds no Signer for the Fluent ID. | Ask the person to connect again; report it if it persists. |
| `invalid_refresh_token` | `getAuthToken()`, `execute()` | Delivered only for the App account of the experimental session key opt-in: the service refused its refresh credential, and the session in this browser has ended. Elsewhere it is not delivered: when the service refuses the stored refresh credential, `getAuthToken()` forgets it and opens a new Service session within the same call, which can prompt an External wallet. | With the opt-in, ask the person to log in again. |
| `refresh_token_reused` | `getAuthToken()`, `execute()` | As `invalid_refresh_token`: delivered only for the App account of the session key opt-in, whose session has ended. | With the opt-in, ask the person to log in again. |
| `rate_limited` | `getAuthToken()`, `execute()` | Too many requests. | Retry later. |
| `internal` | `getAuthToken()`, `execute()` | The service failed. | Retry later. |
| `not_authenticated` | `linkX()`, `useLinkX()` | No Fluent ID or External wallet is connected, or the External wallet's client is not ready yet. | Connect first, or wait and call again. |
| `user_rejected` | `linkX()`, `useLinkX()`, `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | The person said no at X, closed the flow, or declined a signature the link needed. With the experimental session key opt-in, `execute()`, `signMessage()`, `signTypedData()` and `requestConsent()` also reject with it when the person refuses or closes the wallet's consent window or its Review; its `cause` is then `4001`. A wallet that does not serve signing in its Review yet shows the request as one it cannot read, and the person's close settles the signature this way. | Nothing; offer the button again. |
| `linked_to_another_user` | `linkX()`, `useLinkX()` | That X account is already linked to another person. | Tell the person. |
| `link_failed` | `linkX()`, `useLinkX()` | Anything else under the link, including a refusal from the Auth token it mints (its message is kept) and a link record left in the tab for another account, which is discarded. | Call again. |
| `consent_required` | `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | The App account of the experimental session key opt-in has no Session grant ready for the chain that covers the request. A grant is ready only when the service's manifest matches the modules the SDK trusts: the nine reviewed modules of chain `20994`, and of no other chain. An `execute()` that asks for another Gas payment, `sponsorship: "never"` or fixed gas limits rejects with `consent_required`, even with a ready grant, or with `unsupported_host` in a browser that cannot keep the session key: the wallet's Review, where `signMessage()`, `signTypedData()`, a Review and an uncovered call go, is always paid by the App's Sponsorship. Those four reject with it when the session or the Widget account changed, the window did not answer within ten minutes, or the operation's `signal` aborted, before the wallet received the Review's request, and when the App account is not connected; a signature rejects with it also when the session changes or the window times out after the wallet received it. A covered `execute()` with no grant kept first asks for one in the wallet's consent window and, once the person allows, executes; it rejects with `consent_required` when the window times out, the session or the Widget account changed before the operation was sent, or its `signal` aborted. `requestConsent()` rejects with it in the same cases, and when the browser lost the session key or the grant is not ready for the chain. Nothing was sent. | Nothing automatically: never retry the same call. When the person acts again, call `execute()` or `requestConsent()` from that click; see [session-keys-stage-2a.md](session-keys-stage-2a.md#the-incomplete-execution-gate). |
| `out_of_policy` | `execute()`, `signMessage()`, `signTypedData()` | With the experimental session key opt-in, the App's Sponsorship rules do not allow the operation, whether the session key or the wallet's Review (its `sponsorship_refused`) asked, or the service refuses a session key operation as outside the Session grant. A call outside the App's policy or the grant, or gas above the ceiling of a session key operation, is not refused: it goes to the wallet's Review. Nothing was sent. | Change the operation, or the App's policy or rules; see [session-keys-stage-2a.md](session-keys-stage-2a.md#the-wallet-review). |
| `budget_exhausted` | `execute()` | With the experimental session key opt-in, the Session grant's cap for the period, the App's Sponsorship budget or one of its limits is used up. Nothing was sent. | Wait for the next period, or raise the budget. |
| `window_blocked` | `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | With the experimental session key opt-in, the browser blocked the wallet's consent window: `execute()` was not called inside the person's click, or a popup blocker refused it. The widget shows "Click to continue", whose click opens the window to ask for consent alone: the blocked operation does not run. A blocked Review window instead keeps the call pending behind its own "Click to continue", which opens the Review of the same request once; the call rejects with `window_blocked` only when the person dismisses that notice, or when the window it opens is blocked too. | Call `execute()` or `requestConsent()` from the click itself, before any `await`; see [session-keys-stage-2a.md](session-keys-stage-2a.md#the-consent-window). |
| `opener_lost` | `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | With the experimental session key opt-in, the browser cut the consent or Review window's link to the App page, so its answer cannot arrive: the page is served with `Cross-Origin-Opener-Policy: same-origin`. | Serve the App page with `Cross-Origin-Opener-Policy: same-origin-allow-popups`, or without the header. |
| `unsupported_host` | `getAuthToken()`, `execute()`, `signMessage()`, `signTypedData()`, `requestConsent()` | The session key opt-in is on and the browser cannot keep the session key durably: a private tab, or IndexedDB refused or failing. `execute()` also rejects with it, before it sends, when the browser has no Web Locks or `localStorage` refuses the record of the operation. With the opt-in, `getAuthToken()` also rejects with it when a renewal is needed and the browser has no Web Locks or `localStorage` refuses to record the renewal, before anything is sent, or refuses to keep the renewed credentials, after which the session in this browser has ended. With the opt-in, `disconnect()` also rejects with it, after its remote steps, when the browser's storage kept the session: `localStorage` would neither remove nor overwrite the credentials, which another tab or a reload can still read, or would not record the session's end, or IndexedDB did not commit the Session keys' deletion; and without Web Locks, when the known grant's deletion needed a renewal. | Ask the person to use a regular browser window; after a `disconnect()` that rejects with it, to clear the App origin's site data and log in again; see [session-keys-stage-2a.md](session-keys-stage-2a.md#private-tabs-and-refused-storage) and [its logout failures](session-keys-stage-2a.md#renewal-and-logout-failures). |

`getAuthToken()` throws the codes of its rows today, and `linkX()` throws its five.
`unsupported_host`, `window_blocked` and `opener_lost` are raised by this package itself, not by
the service. They, `consent_required`, `out_of_policy` and `budget_exhausted` appear only with the
experimental session key opt-in on. A code a later release adds arrives in the `default` branch. Keep a fallback outside the `instanceof` check too:
not every rejection is a `FluentAuthError`.

## `FluentReviewRejectedError`

The person dismissed a Review instead of confirming it. `review` is `"transaction"` or
`"signature"`, and `code` says the same as a `FluentReviewRejectedErrorCode`. When a Fluent ID
shows a Review is in [concepts.md](concepts.md#prompt-mode-and-silent-mode). A Review that a
newer one replaces, or that closes because the widget unmounts, rejects with a plain `Error`.

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `transaction_review_rejected` | `execute()` | The person dismissed the Review of a Batch operation. An External wallet shows its own prompt instead, and its refusal arrives as the wallet's error. | Nothing: the person said no. |
| `signature_review_rejected` | `signMessage()`, `signTypedData()` | The person dismissed the Review of a signature, which an External wallet always shows. | Nothing: the person said no. |

## `FluentSponsorshipFallbackError`

A Fluent ID's sponsored submission failed, and the own-gas submission after it failed too
([which failures become this error](guides/sponsorship.md#both-failed-fluentsponsorshipfallbackerror)).
`code` (equal to `sponsorshipReason`) says why the sponsored submission failed; `fallbackError`
is the own-gas submission's error, and `cause` the sponsored submission's.

`cause` and `fallbackError` are not the errors the submissions threw, and not `Error` instances.
Each is a plain object with these fields and no others:

- `name`, a `string`: the name of the error the submission threw, such as `HttpRequestError`;
  `Error` when what it threw is not an `Error`.
- `message`, a `string`: the text of the innermost error along the thrown error's `cause`
  chain that has any, usually the vendor's own sentence, such as `AA21 didn't pay prefund`. An
  `AggregateError` with `errors` contributes the texts of its first four, joined by `; `. A viem
  error's text is its `details`, or its short message when `details` is empty; when `details` is
  a JSON object with a string `message`, that `message`.
- `status`, a `number`: the first integer `status` along the error's cause chain, such as the
  sponsorship service's HTTP status. Absent when the chain has none.

The cause chain under the thrown error is not kept: its text is in `message` and its status in
`status`. When the thrown value cannot be read without an exception, for example a getter that
throws, the summary is `{ name: "Error", message: "[unreadable error]" }` and the App still
receives a `FluentSponsorshipFallbackError` with its `code`.

In `message`, here and in the error's own `message`, these forms are replaced by a placeholder:

| Form | Placeholder |
|---|---|
| A `{…}` or `[…]` span that balances, brackets inside double-quoted strings not counted (a request or response body). Each span is replaced on its own, so the text between two bodies is kept. | `[body]` |
| A URL with a scheme (`https://…`), up to the first character a URL cannot hold | `[url]` |
| `Bearer` followed by spaces, `%20` or `+` and a token, quoted or not | `[token]` |
| Three dot-separated base64url segments, the first at least 16 characters long and the second at least 2 (a JWT) | `[token]` |
| A `did:` id | `[id]` |
| An email address | `[email]` |
| A UUID | `[id]` |
| `0x` and 40 hex digits, or 64 | `[address]`, `[hash]` |
| `0x` and any other number of hex digits from 40 up (call data, a signature, revert data) | `[data 0x…]` with its first four bytes, the selector of a revert; for an `Error(string)` revert, `[data 0x08c379a0: <reason>]` with the decoded reason, redacted in the same way |

A Privy DID, an Auth token, an address, a user operation hash or an RPC key in one of these
forms does not reach a log of the whole error. Other forms are not looked for and are kept as
the vendor wrote them unless they happen to match a listed one, for example a URL without a
scheme, a URL-encoded `did:` id (`did%3Aprivy%3A…`), 40 hex digits without `0x`, a `Basic`
credential or an `x-api-key` header value.

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `denied` | `execute()` | Any failure of the sponsored submission the other codes do not name: the sponsorship service refused the operation, or the operation itself failed, for example a call that reverts. | Check the fallback's error in `fallbackError`: the account may lack the ETH to pay itself. |
| `unauthorized` | `execute()` | The sponsorship service refused the App (HTTP 403) or its Auth token (HTTP 401, also after one fresh token). | Ask Fluent whether Sponsorship is enabled for the App. |
| `unreachable` | `execute()` | A request of the sponsored submission, to the sponsorship service or to the bundler, failed with an HTTP status other than 401 and 403, got no HTTP response, or timed out. `message` is "Fluent could not be reached. Check your connection and try again." and names neither submission's failure; the own-gas one stays in `fallbackError`. | Ask the person to check the connection and send again. A request that timed out may still have been accepted, so check the chain for the operation's effect before sending again. |
| `no_token` | `execute()` | The service refused the Auth token, and minting a fresh one failed. | Retry; check that `getAuthToken()` works for this person. |
| `not_requested` | none | Never this error's code: it is the reason for an operation that did not ask for Sponsorship, which has no sponsored submission to fail. | Nothing. |

### What the submissions threw

The errors that reach the widget before it builds `cause` and `fallbackError`, on each of the two
paths that end in this error, as measured against viem 2.52.0 and `@zerodev/sdk` 5.5.10. Each
chain runs from the error thrown to the innermost `cause`. "Identifiers" says what the raw error
carried in its fields or its `message`. Of each raw error only the name, the text chosen for
`message` (redacted as above) and the status reach the error the App receives.

| Path | Error | Raw error | Vendor | Identifiers |
|---|---|---|---|---|
| After a failed forced token refresh (`no_token`) | `cause` | `HttpRequestError` with `status` 401, the paymaster's refusal of the first Auth token. The refusal of the fresh token's exchange is not part of the error. | The sponsorship paymaster, through viem's HTTP transport | Yes: `url` is the paymaster URL with the App's `appId`; `body`, repeated in `message`, is the `zd_sponsorUserOperation` request with the user operation: the smart account's address as `sender`, its call data and its signature. `details` is the paymaster's error text, whatever it holds. The Auth token is not carried: viem keeps the response's headers, not the request's. |
| After a failed forced token refresh (`no_token`) | `fallbackError` | `UserOperationExecutionError`, then the bundler error viem maps the refusal to (for example `InsufficientPrefundError`), then `InvalidParamsRpcError`, then `RpcRequestError`, then the JSON-RPC error object `{ code, message }`. | The ZeroDev bundler, through viem's HTTP transport; viem wraps it | Yes: `UserOperationExecutionError`'s `message` lists the user operation (`sender`, call data, signature, paymaster fields); `RpcRequestError`'s `url` is the bundler URL with the ZeroDev project id, and its `message` repeats the URL and the `eth_sendUserOperation` request body. The bundler's text is in `details`. |
| After a failed sponsored submission (`denied`, `unauthorized`, `unreachable`) | `cause` | For `unauthorized` and `unreachable`: `HttpRequestError` with `status` 401 (the fresh Auth token refused too), 403 or another status, or without a status when the request did not reach the paymaster, with the same fields as above; for `unreachable` also a `TimeoutError`, which has no `status`, alone when the paymaster's request timed out and under a `UserOperationExecutionError` when the bundler's did. For `denied`, when the paymaster refuses the operation: an `RpcError` such as `InvalidParamsRpcError`, then `RpcRequestError`, then `{ code, message }`. For `denied`, when the operation itself fails, such as a call that reverts during gas estimation, or when the bundler refuses the sponsored submission: a `UserOperationExecutionError` chain as for `fallbackError`. | The sponsorship paymaster, through viem's HTTP transport; the ZeroDev bundler for the estimation | Yes: the paymaster URL with the App's `appId`, and the request body with the smart account's address, call data and signature, in `url`, `body` and `message`; the paymaster's or bundler's text in `details`. |
| After a failed sponsored submission (`denied`, `unauthorized`, `unreachable`) | `fallbackError` | The same `UserOperationExecutionError` chain as on the first path. | The ZeroDev bundler, through viem's HTTP transport; viem wraps it | Yes, as on the first path. |
| Either path | `fallbackError` | When the Signer refuses to sign the own-gas submission, Privy's provider error, unwrapped: viem signs outside the part of the submission it wraps. Its `name` is `Error`, its `message` `The user rejected the request.`, with `type` `provider_error`, `code` 4001 and `details`, an entry of Privy's error table. The summary is `{ name: "Error", message: "The user rejected the request." }`. | Privy, the Signer | No: a fixed sentence, a code and a table entry. |

None of the raw errors measured carried a Privy DID or a user operation hash in a field of its own;
either can still reach one inside a vendor's text, which is why `message` is redacted. The
sponsored submission signs too, once the paymaster has answered, so a Signer's refusal there
reaches `cause` the same way, with the code `denied`; that case was read from viem's code, not
measured.

## `FluentGasPaymentError`

A Fluent ID's Batch operation paid in a Gas token could not be prepared. Before the operation is
signed, the widget reads the address of the paymaster that charges Gas tokens, because the
approval it may add to the operation names that paymaster as the spender, and it asks the
paymaster to charge the fee in the token. It throws before any signature is requested and before
anything is sent. The widget does not read the account's balance of the Gas token first: an
operation may acquire the fee itself, such as a swap into the Gas token, and only the paymaster's
simulation of the operation decides whether the fee can be charged. `cause` holds the error of the
failed request when there was one,
and `message` names the Gas token for `insufficient_gas_token` and `paymaster_rejected`. An
External wallet pays its own gas and an operation paid in ETH has no Gas token, so neither throws
it.

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `paymaster_unavailable` | `execute()` | The request for the paymaster's address on the operation's Network failed, or its answer held no address, so the widget has no spender to approve the Gas token to. | Try again later, or pay in ETH (`gasPayment: { symbol: "ETH" }`). |
| `insufficient_gas_token` | `execute()` | The paymaster's simulation of the operation could not charge the fee in the Gas token. | Ask the person to pay the fee in ETH (`gasPayment: { symbol: "ETH" }`) or to add more of the Gas token, then send the operation again. The widget's own flows say "Not enough {symbol} to pay the network fee. Pay the fee in ETH or add {symbol}." |
| `paymaster_rejected` | `execute()` | The paymaster refused to charge the fee in the Gas token for another reason; `cause` holds its answer. | Pay in ETH (`gasPayment: { symbol: "ETH" }`) or try again later; report `cause` if it persists. |

## `FluentUserOperationGasError`

*Experimental*: may change or be removed in a minor release, with the `userOperationGas` option
it belongs to ([experimental.md](experimental.md#useroperationgas)).

| `code` | Thrown by | What it means | What to do |
|---|---|---|---|
| `invalid_policy` | `execute()` | A `skipEstimation` policy cannot be used: `skipEstimation` is not a boolean, is combined with `callGasBuffer`, comes with fixed gas limits that are missing or out of range, or, for a Gas token payment, gives only one of the two paymaster gas limits. A bad `callGasLimit` or `callGasBuffer` without `skipEstimation` throws a plain `Error` instead. | Fix the option, or leave it out to let the widget estimate. |
| `paymaster_gas_mismatch` | `execute()` | With estimation skipped, the paymaster's authorization of a Gas token payment does not match the fixed gas limits. | Leave `userOperationGas` out for Gas token payments. |
