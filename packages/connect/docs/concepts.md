# Concepts

The widget gives your App one Widget account, and that account is one of two kinds. Most of what
the widget does depends on which kind is connected, so this page sets the two side by side. The
words in bold are the glossary's; the API reference ([api.md](api.md)) uses the same ones.

## The two account kinds

**Fluent ID.** A person's account on Fluent, created at Direct login, which happens inside your
App's own page. It is the primary identity the widget gives a person, and the address the
widget's actions target.

**External wallet.** A third-party wallet the person connects themselves. It signs for itself and
holds its own balances, independently of any Fluent ID.

Read the kind from `widget.account.type` (`useFluentWidget().widget`, or `widget` in the render
context): `"smart"` for a Fluent ID once its account is ready, `"eoa"` for an External wallet
that is the Widget account (even before its client is ready to sign), and absent otherwise. A
Fluent ID takes precedence over an External wallet connected beside it
([getting-started.md](getting-started.md#a-fluent-id-beside-an-external-wallet)). `FluentAccountType` may gain
values in a later release, so keep a `default` branch in any `switch` over it. To adapt your UI
without branching on the kind, read `widget.account.capabilities`
([api.md](api.md#fluentaccountcapabilities)).

## What differs by account kind

| Behaviour | Fluent ID | External wallet |
|---|---|---|
| Widget session (`session` in the render context) | Built at Direct login, and restored from storage on a later page load with its original `issuedAt`. `session.account.type` is `"smart"`. A session from an earlier visit stays in `session` until a disconnect through the widget or a new Direct login replaces it, even while `status` is `"disconnected"`: branch on `status`. | Not built for an External wallet: `session` is `null`, unless a Fluent ID's session from an earlier visit is still stored. Read the account from `widget.account`. |
| How a Batch operation lands | Atomically, in one transaction: `atomic` is `true` on the result. | One transaction per call, in order: `atomic` is `false`, and `hashes` holds one hash per call. When a call reverts, `execute()` rejects, sends none of the calls after it, and the calls before it stay included. A Safe connected through WalletConnect lands a call once its owners have signed, and `execute()` waits for that: see [guides/transactions.md](guides/transactions.md#a-safe-signs-with-several-owners). |
| Review before a Batch operation | Shown in Prompt mode, skipped in Silent mode: see [Prompt mode and Silent mode](#prompt-mode-and-silent-mode). | No widget Review: the wallet shows its own prompt, and `confirmation` is ignored. A refusal there rejects with the wallet's own error. |
| Review before a signature (`signMessage`, `signTypedData`) | Shown in Prompt mode, skipped in Silent mode. | Always shown, then the wallet's own prompt. |
| Quick sign and Silent mode | Apply. | Do not apply. |
| Gas payment | Native ETH, or a Gas token (`gasPayment` on `execute()`, or the person's choice in the widget). | Always the wallet's own native ETH; `gasPayment` is ignored. |
| Sponsorship | Asked for on an operation paid in native ETH, unless `sponsorship` is `"never"`. When it is refused, the account pays its own gas. Once the service refuses the App outright, the widget stops asking until it is mounted again. | Never sponsored. |
| `sponsored` on `FluentExecuteResult` | `false` for a Gas token payment; `true` when the receipt names a sponsoring paymaster; `false` when the receipt names no paymaster and the operation made no sponsored submission, which is an operation the account paid for itself in ETH; `null` when the receipt names no paymaster after a sponsored submission. | Always `false`. |
| `paymaster` on `FluentExecuteResult` | The paymaster the receipt names, when it names one. Experimental: see [experimental.md](experimental.md#paymaster-and-timing). | Always absent. |
| Export private key, in the widget's Settings | Offered once the Fluent ID is connected and its **Signer** belongs to the Direct login of the person signed in on this page. It opens the Private key page: a warning the person acknowledges, and two optional downloads, the **Recovery data** (the Fluent ID, its Signer and the chain; no key) and the **Recovery tool**, a page shipped inside this package and saved from it with no request to any host, which moves the Fluent ID's funds with that file and the key. Continue hands over to the Signer's provider, which shows the key in its own dialog: it reaches neither the widget nor your App. The key is the Signer's, and the address it controls is not the Fluent ID's. | Not offered: the wallet holds its own key. |
| `getAuthToken()` | Uses the Direct login: no signature is asked for. | Signs a Sign-in challenge when a Service session opens (a second time when the service refuses the first challenge and the call retries); renewals the service accepts ask the wallet for nothing. See [guides/backend-auth.md](guides/backend-auth.md#renewal). |

Every Sponsorship outcome, `FluentSponsorshipFallbackError`, and how to tell why an operation was
not sponsored are in [guides/sponsorship.md](guides/sponsorship.md).

The Auth token itself, and how a backend verifies it, are in
[guides/backend-auth.md](guides/backend-auth.md). Batch operations and their results are in
[guides/transactions.md](guides/transactions.md), signatures in
[guides/signing.md](guides/signing.md).

## Prompt mode and Silent mode

These two modes decide whether the widget shows its Review before a Fluent ID signs a Batch
operation or a signature (`signMessage`, `signTypedData`). They apply to a Fluent ID only: an
External wallet's Batch operation never shows the widget's Review and goes through the wallet's
own prompt, and its signatures always show the Review, then the wallet's own prompt.

- **Prompt mode** (`"prompt"`): the widget shows its Review and signs once the person confirms
  it. If the person dismisses it, `execute()` rejects with `FluentReviewRejectedError`, `code`
  `"transaction_review_rejected"`, and a signature with `code` `"signature_review_rejected"`
  ([errors.md](errors.md#fluentreviewrejectederror)).
- **Silent mode** (`"silent"`): the widget shows no Review and signs directly.

**Quick sign** is the person's choice of Silent mode: the "Quick sign" switch in the Settings of
the widget's account drawer; no option of the App sets it. It is kept in the person's User
settings, which the widget reads and saves with an Auth token. After every page load and every
connect, Quick sign is on until the widget has read the person's User settings, so until then a
Fluent ID signs in Silent mode, subject to the steps below. Without an Auth token the read and the
save fail: a person's choice to turn Quick sign off is not loaded, and lasts only until the next
page load or connect.

`widget.signingMode` is the current mode: `"silent"` while Quick sign is on, `"prompt"`
otherwise. Signatures follow it and take no option. Which mode a Batch operation gets is decided
once per `execute()` call:

1. The `confirmation` option of `execute()`, when you pass it. Only the exact value `"silent"`
   gives Silent mode; any other value gives Prompt mode, including `null` and the 0.5 values
   `"always"` and `"session"`.
2. When you leave `confirmation` out, `widget.signingMode`.
3. Then the App's `quickSign.whitelistAddresses`, when it is set: an operation in Silent mode with
   any call whose `to` is not on the list is switched to Prompt mode, so it shows the Review. This
   applies to an explicit `confirmation: "silent"` as well as to Quick sign, so a per-call option
   cannot lift the App's list. An empty list switches every operation to Prompt mode; leaving the
   option out lets Silent mode cover every address. Addresses are compared case-insensitively.
   The list does not apply to `signMessage` and `signTypedData`, which have no call target.

The option itself is in [configuration.md](configuration.md).

## User tokens

The Tokens tab of the account drawer lists the Default tokens, the App's Integrator tokens
(`tokens` in [configuration.md](configuration.md#fluentwidgetprops)) and the person's User
tokens, and ends with an Add token row that opens the add form. The form takes one contract
address on the current Network, reads the token's symbol, name and decimals from that contract,
and shows them with the full address before the person confirms: the metadata comes from the
contract, never from typed input. Adding is refused for an address that is not a contract or
holds no token, for a token already on the list under any Token source, and past 50 User tokens
on one Network. A symbol another Display token already carries is allowed, after a warning that
anyone can deploy a token with someone else's symbol. A User token is labelled "Added by you" in
the list, and its row's menu removes it.

User tokens are part of the person's User settings, read and saved on the service with an Auth
token; while the widget has not yet read that person's settings, an add lands in this browser's
storage instead. The service's refusal of an add is shown under the address field, and of a
removal next to the list; neither reaches your app. An External wallet keeps User tokens the same
way, through the Service session its `getAuthToken()` row above describes, although Quick sign and
the Gas token do not apply to it.

## What the Bridge page can do on mainnet

The drawer's Bridge page deposits from Ethereum into the user's Fluent smart
account; the other direction is
[a Withdrawal](#a-withdrawal-from-the-bridge-page). A user whose widget account is an external wallet has no smart account,
and the deposit is credited to that wallet's own address on Fluent instead. A
wallet that is a smart contract on Ethereum is the exception: its address may
belong to nobody on Fluent, so the page credits nothing to it and offers a login
to a Fluent ID. On **mainnet** its Receive side also offers the other tokens Fluent
ships — so a user can deposit ETH and end up holding USDnr. That is a **two-step
deposit**: the bridge runs first and credits the smart account, then the smart
account swaps what landed, on Fluent, through FluxFlow. The user signs the bridge
alone; once the deposit lands, the swap is priced and sent without a second
press, from whichever drawer page the user is on.

On mainnet the page opens on USDC, arriving as USDnr; a network where USDC
cannot be bridged opens on ETH. On mainnet a deposit of USDC is an **Order
deposit** where the Order deposit service quotes one: the External wallet approves USDC and opens one order on
Ethereum, and a solver pays USDnr to the account the deposit credits. The page shows the
network fee, the solver's flat fee, and what arrives before the user signs. It
warns when that fee takes a large share of a small deposit, hints that a larger
deposit pays a smaller share when it takes a modest one, and warns when the
wallet's ETH falls short of the gas. When the service has no
quote, or cannot be reached, the page converts USDC to USDnr on Ethereum and
sends that over the bridge instead. The service's URL is the experimental
`orderDepositUrl` option ([experimental.md](experimental.md#orderdepositurl)).

The page connects the External wallet that holds the funds by itself, on both
networks. For a person with a Fluent ID that wallet funds the Deposit, is paid a
Withdrawal, and does nothing else: the Widget account stays the Fluent ID, and
the render context's `wallet` does not report it as connected
([getting-started.md](getting-started.md#a-fluent-id-beside-an-external-wallet)).
A desktop browser offers the wallet extensions it announces; a phone or a tablet
offers MetaMask, Trust Wallet and Rainbow, each opened through a link that
carries the WalletConnect pairing, whether or not its browser asks for the
desktop site. An App that wants the page outside the drawer,
in a modal of its own, gets the same page from the render context's experimental
`renderBridge(onClose)` ([experimental.md](experimental.md#renderbridge)).

Five consequences reach your integration:

- **The swap is an operation from the smart account**, like a Send: it uses the
  user's gas token from Settings, it can be sponsored by your paymaster, and it
  shows the Fluent transaction review. Its calls go to the FluxFlow router
  (`0x23a8…3701`) and, for an ERC-20 input, to that token for an `approve` of
  exactly the amount being swapped. If you set
  `quickSign.whitelistAddresses` ([configuration.md](configuration.md)),
  those targets have to be on the list for Quick
  sign to cover it; otherwise the user sees the Review, which is the documented
  behaviour of that option and not a bug. Because the swap starts on its own, a
  user without Quick sign sees that Review open by itself when the deposit lands;
  dismissing it, or a swap that fails, leaves a button on the Bridge page to try
  again, and the widget does not reopen it on its own.
- **It needs a Fluent ID.** A user whose widget account is an external wallet
  sees the Receive side as it has always been — whatever the bridge delivers —
  because the widget sends the swap by itself for a smart account alone.
- **It keeps its place in `localStorage`.** From the moment the bridge is signed,
  the deposit's progress is stored under
  `fluent-connect:two-step-deposit:v1:<network>:<smart account>` in your page's
  origin, so another drawer page or a reload comes back to the same step. The
  entry is removed once the deposit is over. Where the browser refuses storage
  the deposit is still followed, but only while the page stays open.
- **The swap sells what landed, never more than the deposit was to deliver.** A
  smaller arrival is swapped as it is; a larger rise in the balance is other
  money and is left alone. A swap whose confirmation never came back is not
  offered again, because it may still land.
- **Testnet is unchanged.** FluxFlow runs on Fluent mainnet only, so on testnet
  the Bridge page offers the bridge alone.

Nothing here is configurable and no prop changed: a two-step deposit is the
user's choice on that page, made per deposit.

## Depositing a token the Bridge page does not list

The Deposit form's token list also takes a contract address. An address typed
into its search is looked up on Ethereum, and an ERC-20 found there can be
picked and deposited over the canonical bridge: an **Unverified token**.

- **The token is read from the chain.** Its symbol, name and decimals are what
  the contract answers, cut to a row's width and without control or formatting
  characters. Where Ethereum does not answer, the form says the token could not
  be looked up, and does not call the address no token. An address with no `symbol` or
  `decimals`, or with more than 18 decimals, is not offered. An address the page
  already lists (BLEND, USDnr, USDC) picks that token, with its own route.
- **It is labelled, and lent nothing by its name.** The row says "unverified" and
  shows the address; the form says where the token arrives. Whatever symbol the
  contract uses, the token gets no glyph, no USD figure and no Two-step deposit
  that a Default token of that symbol has.
- **It crosses like BLEND does.** The External wallet approves the bridge's
  ERC-20 gateway for exactly the amount and calls `sendTokens`, paying the
  bridge fee in ETH. A token that refuses to change one non-zero allowance into
  another, as USDT does, is first approved for zero when an earlier approval
  left a smaller allowance: one signature more. The widget does not know how a particular token behaves: one
  that takes a fee on transfer or rebases may deliver another amount than was
  sent.
- **It arrives as the gateway's token on Fluent.** That is the pegged token the
  gateway deploys for it, or the original where the token was bridged from
  Fluent. Once the Deposit has arrived the widget keeps that token as a User
  token, under the symbol, name and decimals its contract on Fluent answers, and
  the token list shows its balance. The widget waits for the arrival for as long
  as it stays mounted with the same account, on any of its pages, for up to two
  hours; after a reload, or for an account that signed out before the arrival,
  the user adds the address as a User token themselves. The user can remove the
  token as any other User token.
- **Activity gives it no glyph and no price.** A Deposit of a token that calls
  itself BLEND, USDnr or ETH is listed under that symbol with its first letter
  on the tile and no USD figure: the bridge's rows are told apart by the token's
  contract on Ethereum, never by its symbol.
- **WETH is not offered.** It crosses through a gateway of its own, which lands
  it as Fluent's WETH; the form says so for its address and offers no deposit.
- **The way back is the Portal.** The Withdrawal form carries ETH, BLEND and
  USDnr alone.
- **The pick is remembered in `localStorage`.** The last 12 are kept per network
  under `fluent-connect:bridge-unverified-tokens:v1:<network>` in your page's
  origin and listed again without the address. A stored token is only a row to
  pick: once picked it is looked up on Ethereum again, the form goes on with
  what the chain answers, and nothing is approved or deposited until it has. A
  stored address no token answers for is dropped. Where the browser refuses
  storage, a token is picked by its address each time.
- **Both networks.** The lookup runs wherever the bridge has an ERC-20 gateway.

Nothing here is configurable and no prop changed.

## A Withdrawal from the Bridge page

The Bridge page has a switch between a Deposit and a **Withdrawal**: money
crossing from Fluent to Ethereum. It is offered on both networks, in the drawer
and in the page `renderBridge` returns.

| Token withdrawn | Network | Paid out on Ethereum as | Crosses | Usually arrives in |
| --- | --- | --- | --- | --- |
| ETH | mainnet and testnet | ETH | over the canonical bridge | 5 to 15 minutes |
| BLEND | mainnet | BLEND | over the canonical bridge | 5 to 15 minutes |
| USDnr | mainnet | USDC | as an Order withdrawal | about a minute |
| USDnr | mainnet | USDnr | over the fast path | a few minutes |

On mainnet the form opens on USDnr, and USDnr is paid out as USDC by default,
the way back for a Deposit of USDC that landed as USDnr. That is an **Order withdrawal**: the Widget account approves
USDnr and opens one order on Fluent, and a solver pays USDC to the recipient on
Ethereum, keeping its fee out of the amount sent. The page shows that fee and
what arrives before the user presses, and says so when the fee would leave
nothing of a small amount. The user picks USDC or USDnr on the Receive side;
where the Order deposit service has no quote for the pair, or cannot be reached,
the page offers USDnr alone. The service is the one a Deposit of USDC uses, and
its URL the experimental `orderDepositUrl` option
([experimental.md](experimental.md#orderdepositurl)).

The user does nothing on Ethereum: the bridge, or the solver, pays the
Withdrawal out by itself.

The Widget account sends a Withdrawal, and an External wallet's address on
Ethereum is paid:

- **A Fluent ID** withdraws to the External wallet connected beside it, the one
  that funds its Deposits. With none connected the page asks for one first.
- **An External wallet that is the Widget account** withdraws to its own address.

The page shows that address before the user presses, and the Review names it
again, linked to its page in Ethereum's explorer. A wallet whose address holds
contract code on Fluent or on Ethereum is paid nothing, because that address may
belong to nobody on the other chain: the page says so and links to the Fluent
Portal, where the user names the recipient.

The following describes ordinary Withdrawals, including those with a projected Passport
reimbursement. A [Passport subsidy at execution](configuration.md#execution-on-testnet)
on testnet has its own Review, fee split and status checks.

- **It is one Batch operation from the Widget account**, like a Send: a Fluent ID
  pays its gas in the user's Gas token, it can be sponsored by your paymaster, and
  it shows the Review. Its calls go to the bridge's gateway on Fluent
  (`0x8976…56dd` for ETH, `0xFD4C…3B61` for BLEND) or, for USDnr, to the USDnr
  token for an `approve` of exactly the amount and to the fast-path portal
  (`0xD925…28fd`). Where the token pays the bridge's fee, as below, two calls
  come first: an `approve` of exactly what is sold, on the token, and the swap
  on the FluxFlow router (`0x23a8…3701`). An Order withdrawal is two calls the
  Order deposit service writes: an `approve` of the amount on the USDnr token,
  and the order on the order book (`0xe39B…D3E4`); the widget signs nothing
  that goes to another contract, and refuses a quote whose order does not say
  the tokens, the amounts, the sender and the recipient the page showed. With
  `quickSign.whitelistAddresses` set ([configuration.md](configuration.md)),
  those targets have to be on the list for Quick sign to cover a Withdrawal.
  A Fluent ID that withdraws its own Gas token is charged its gas in that token
  on top of the amount, so on mainnet the page keeps the worth of 0.0002 ETH of
  it out of the most a user can withdraw.
- **An Order withdrawal needs no ETH**: the solver's fee comes out of the amount
  sent, so a Fluent ID that holds USDnr alone can withdraw. The fee is the
  solver's to set and is read off each quote.
- **The bridge takes its fee in ETH on Fluent, from the Widget account**, beside
  the amount, whatever the Gas token is. The ETH of the wallet beside a Fluent ID
  does not pay it. A Fluent ID that holds less ETH than the fee pays it out of
  the BLEND or USDnr it withdraws, on mainnet: the same Batch operation first
  swaps that much of the token for ETH through FluxFlow, on top of the amount
  withdrawn, and the little ETH the swap delivers above the fee stays on the
  Fluent ID. The page shows the fee in the token, keeps five percent more than
  that out of the most a user can withdraw, and sends nothing when the fee costs
  more than that by the press. An External wallet that is the Widget account
  pays in ETH alone, and the page says what it holds when that falls short. The
  fee follows Ethereum's gas price, and for BLEND the bridge takes exactly its
  fee: when the fee moves between the press and the send, the bridge refuses
  the Withdrawal, nothing leaves the account, and the page asks the user to try
  again.
- **The page follows a Withdrawal while it stays open.** It calls one arrived
  when the bridge's indexer or the Order deposit service says so, or when the
  recipient's balance on Ethereum has risen by at least half of what is paid
  out. Nothing is stored: after
  a reload the page opens on the form again, and the Withdrawal still arrives. A
  Withdrawal over the canonical bridge is listed in the drawer's Activity while
  the wallet it pays is connected; an Order withdrawal and one over the fast
  path have no bridge row there.
- **Balance updates.** `onBalancesChange` reports the
  balance a Withdrawal leaves, as it does after any Batch operation.

## A Fluent swap from the Bridge page

On mainnet the same switch has a third choice, **Swap**: a trade between two of
the Default tokens (ETH, USDnr, BLEND) on Fluent, through FluxFlow. Nothing
crosses a chain.

- **It is sent by the account that holds the token.** That is the Widget
  account: a Fluent ID, or an External wallet. A user with a Fluent ID and an
  External wallet connected beside it picks which of the two swaps, from the
  menu after "Swap from" on the Sell card; the form opens on the Fluent ID. The account
  that sells is the one credited, and the "Buy" card names it.
- **For a Fluent ID it is one Batch operation.** The smart account approves
  exactly the amount being sold, where what is sold is an ERC-20, and calls the
  FluxFlow router
  (`0x23a8…3701`), atomically, through the Fluent transaction review. If you set
  `quickSign.whitelistAddresses` ([configuration.md](configuration.md)), the
  router and the token sold have to be on the list for Quick sign to cover it;
  otherwise the user sees the Review.
- **The price is a quote, and the swap has a floor.** The form shows what the
  pools would pay now and reads it again every 15 seconds. The swap is sent with
  a minimum of that quote less 0.5%: if the pools would pay less by the time it
  is mined, the swap is not made and nothing is sold. The slippage is fixed and
  the user cannot change it.
- **A Fluent ID's gas is its own.** It is sponsored or paid in the Gas token from
  User settings, as any Batch operation is. Selling ETH keeps 0.0002 ETH back
  for it, and selling the Gas token itself keeps that reserve's worth of the
  token back where FluxFlow prices it, so "Max" is then a little less than the
  balance.
- **An External wallet sends it itself.** Selling an ERC-20 is two transactions
  of that wallet, the approval of exactly the amount sold and then the swap, each
  confirmed in the wallet and paid for in its own ETH on Fluent; selling ETH is
  one. They are not atomic: an approval can be mined and the swap after it
  declined, which leaves that allowance and sells nothing. There is no Review,
  no Sponsorship and no Gas token, and Quick sign does not apply.
- **Mainnet only.** FluxFlow is not deployed on testnet, and the switch has no
  Swap there.
- **Nothing is stored.** A swap whose Review is dismissed returns to the form as
  it was typed. A finished swap is shown once on the page, with a link to the
  explorer, and is listed in the drawer's Activity as any swap of the account is.
- **Nothing is configurable and no prop changed.** `onBalancesChange` reports the
  balances a swap leaves, as it does after any Batch operation.
