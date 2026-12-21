# Auth demo

Proves two things about `getAuthToken()` from `@fluent.xyz/connect`, and runs the Session keys
procedure on Fluent testnet (see *The Session keys procedure* below):

1. **An App does not need Fluent to verify the token.** After the widget hands over the JWT,
   this page does what an App backend would do: fetch the JWKS from the **pinned** issuer,
   verify the ES256 signature, check `iss`, `aud` (its own `appId`) and `exp`, then read
   `sub`. `src/verify.ts` is that code — `jose`, the issuer, the App id, no Fluent imports.
2. **Scopes are enforced by the service, not the client.** With the App's
   *Share wallet addresses* scope on, the token carries `addresses`; with it off, the claim is
   absent. The page says which.

3. **What an App does next.** `server/appBackend.ts` is a dev-server route set —
   the smallest App backend that is still one. `POST /api/login` takes the Fluent token as
   a bearer **once**, verifies it against the JWKS, upserts a user row keyed on `sub`, and
   answers with its own `HttpOnly` cookie. `GET /api/me` then serves `sub`, address and a login
   counter off that cookie alone; the Fluent token is never sent again. In-memory, dev only —
   `vite build` ships without it, and a deployed copy of this demo therefore replaces that
   panel with a pointer back to the source. Everything in points 1 and 2 works with no backend
   at all, which is the claim the demo exists to make.

The page turns on `sessionKeys`, so the widget runs on testnet only. A Fluent ID logs in by a
Wallet login: X, Google or email send the tab to Fluent's wallet login page at
`https://fluent-connect-wallet.vercel.app/login` and back to this page's own origin, which is the
`redirectUri`. An external wallet (MetaMask, Rabby, OKX, Coinbase, WalletConnect) connects as it
does without the opt-in and signs an EIP-712 challenge.

## Running it

```bash
pnpm --filter app-auth-demo dev
```

| Env | Default | Notes |
|---|---|---|
| `VITE_PORT` | `5173` | The only localhost origin registered for the Auth demo App on the auth service. The page's `redirectUri` is its own origin followed by `/`, and the wallet login page returns the tab only to a `redirectUri` registered for the App, so a Wallet login started on any other port does not come back to the page. `apps/chess`, `apps/erc4626-vault` and `apps/sponsorship-demo` share the port; run one at a time. |

The service side is dev (`https://api.fluent-connect.dev.gblend.xyz`), App *Auth demo*.
`src/appConfig.ts` pins the App's `appId` (identity — the token `aud`, what the backend
verifies against). It also holds the App's `privyClientId`, which the widget does not read while
`sessionKeys` is on: X, Google and email log in by a Wallet login, not in this page. Nothing to
run locally.

## The App session

1. Get a token, click **Sign in to App backend** — the response shows `sub`, address,
   `logins: 1`, and the browser now holds the App cookie.
2. **GET /api/me** — same row, no token in the request (check the Network tab).
3. Get a fresh token (wait for the cache margin or disconnect/reconnect), sign in again —
   `logins: 2` on the **same** `sub`: the pairwise id is what an App keys on.
4. Sign in with the other branch (Wallet login vs external wallet) — a different `sub`, a
   different row.

## The scope proof

1. Sign in, click **Get Fluent token** — `addresses` shows `{ account, signer? }`.
2. In the Fluent Dashboard, switch *Share wallet addresses* off for Auth demo.
3. Disconnect, sign in again, click **Get Fluent token** — `addresses` reads *absent*.

Re-login matters: the widget reuses a token until `authTokenRenewalOffsetSeconds` (default 30) before `exp`, and a token already issued is not re-scoped.
Clicking twice inside that window shows the same token tagged **cached** — the second call cost
no request and, for an external wallet, no signature prompt.

## The Session keys procedure

The **Stage 2a procedure** panel runs the Session keys path of
[session-keys-stage-2a.md](../../packages/connect/docs/session-keys-stage-2a.md) against the demo
App's policy rule for the covered call, BLEND `transfer(account, 0)` on chain 20994. Its
buttons are enabled once a Widget account is connected.

1. Log in with X, Google or email and come back from the wallet login page.
2. **Grant session access** asks for the Session grant alone, in the wallet's consent window;
   nothing is sent.
3. **Execute covered call** sends the covered call; **Two covered calls at once** sends two.
4. **Changed recipient** and **Changed amount** ask for calls outside the App's policy; the panel
   logs the `FluentAuthError` code each one is refused with (`out_of_policy` where the policy
   refuses it).

Each action and its outcome is listed in the panel and kept in `window.__stage2a`.

## What the errors mean

- `app_not_auth_enabled`, `origin_not_allowed` — App configuration on the service, not
  this page: auth switched off, or this origin not registered.
- `address_already_linked` — this wallet address is already bound to another Fluent identity for
  this app; sign in with the method that registered it.
- MetaMask refusing to sign — the challenge is bound to Fluent testnet (chain 20994); switch the
  wallet to that chain first.

An external wallet that is a **not-yet-deployed** smart-contract account cannot sign in: the
service verifies contract wallets via ERC-1271 and has no ERC-6492 path. EOAs and deployed
contract wallets are fine.
