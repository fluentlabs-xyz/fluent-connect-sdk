# Fluent Connect SDK

An embeddable widget and SDK that gives dapp builders a smart-account wallet experience on Fluent: login, account management, token balances and gas-sponsored execution.

## Language

### Identity

**Fluent ID**:
A person's account on Fluent, created at Direct login: the primary identity the person is given and the address user-facing actions target.
_Avoid_: smart wallet, kernel account, AA account, Fluent wallet

**Signer**:
The key that authorizes actions for a Fluent ID. Not shown in the widget's everyday screens; a person may export it, and an App's backend may see its address.
_Avoid_: embedded wallet, Privy wallet, owner, EOA

**Recovery data**:
A file naming a Fluent ID, its Signer, the chain and the account's configuration, saved from the widget's Private key page. Public details only: it never holds a key.
_Avoid_: backup, recovery backup, recovery metadata, recovery file

**Recovery tool**:
A self-contained page a person saves and opens from disk to move a Fluent ID's funds with its Recovery data and the Signer's exported key, with no Fluent service involved.
_Avoid_: recovery page, recovery app, AA recovery

**External wallet**:
A third-party wallet a user connects themselves. Acts both as a Signer and as an independent holder of balances.
_Avoid_: injected wallet, browser wallet, connected wallet

**Widget account**:
The unified account the widget renders, resolved from a Fluent ID and an optionally connected External wallet. A Fluent ID takes precedence: an External wallet connected beside one funds a Deposit and is not the Widget account.
_Avoid_: active account, current account

### Tokens

**Display token**:
A token the widget lists with its balance. An open set: any token from any Token source can become one.
_Avoid_: token, balance token, listed token

**Gas token**:
A Default token the paymaster can charge for fees. A closed subset of Display tokens that neither integrators nor users can extend.
_Avoid_: fee token, payment token, gas payment symbol

**Token source**:
Where a Display token came from. Exactly three exist, ordered by how much we trust them: Default, Integrator, User.
_Avoid_: token origin, token provider

**Default token**:
A Display token Fluent ships in the SDK. The most trusted Token source, and the only one whose members may be Gas tokens.
_Avoid_: curated token, builtin token, official token

**Integrator token**:
A Display token a builder adds for their own users. Extends the Default set, never replaces it.
_Avoid_: custom token, builder token, host token

**User token**:
A Display token an end user adds by contract address, or the widget adds for them when their Deposit of an Unverified token arrives. Its metadata is read from the chain, never accepted as typed input, and it is always labelled as user-added.
_Avoid_: custom token, imported token, manual token

**Token identity**:
The pair of chain and contract address that uniquely names a token. A symbol is not an identity: two tokens may share one.
_Avoid_: token symbol, token key, token hash

**User settings**:
What one person has chosen about how the widget behaves for them — Quick sign, their Gas token, and their User tokens. Held per person on the service, reached with an Auth token, and kept in browser storage only where no Auth token can exist.
_Avoid_: preferences, widget config, profile, user config

### Auth

**App**:
The builder whose app embeds the widget, named by the AppId the widget is configured with. The unit every auth, sponsorship and analytics decision is made for.
_Avoid_: partner, client, tenant

**Direct login**:
The default way to log in to a Fluent ID: it happens inside the App's own page. Requires the App's origin to be allow-listed beforehand.
_Avoid_: in-app login, embedded login, direct auth, native login

**Wallet login**:
The login of the experimental session key opt-in: the tab leaves for Fluent's wallet login page, which returns it to the App's registered redirect URI with a one-time code that the widget redeems for an App account's Auth token.
_Avoid_: OAuth login, hosted login

**App account**:
The account a Wallet login connects for one App, held in the App's page as an Auth token, a refresh credential and a Session key. It cannot execute or sign until its Session key is granted.
_Avoid_: app session, wallet account, session account

**Session key**:
A non-extractable key pair the widget creates in the App's browser storage for one App account; the private key never leaves the browser. Lost with the storage, and replaced by a new one, never restored.
_Avoid_: session signer, ephemeral key, local key, delegated key

**Session grant**:
The wallet's consent, signed by the App account's root Signer, to one Session key on one chain: the App's policy rules, caps, paymaster and validity window it may act within, and the ZeroDev permission that enforces them. Given in the wallet's consent window, kept in the App's page only once its permission id verifies, and ended by a logout. Not an Auth scope, which widens what an Auth token says, not what a key may sign.
_Avoid_: grant (alone), permission, session permission, delegation

**Wallet Review**:
The wallet's own Review of a request of the App account, in a window of the wallet's origin the App page opens: the person confirms it there, and the wallet signs with the App account's root Signer and sends an operation itself, paid by the App's Sponsorship. Where a Batch operation of the App account goes when it asks for a Review or its Session grant does not cover it, and every signature of the App account. Not the widget's Review, which the App account never shows.
_Avoid_: wallet confirmation, review popup, root fallback

**Sign-in challenge**:
A message the service mints for one origin and one address, which a user signs with an External wallet to prove control of it. Single-use.
_Avoid_: nonce, SIWE message, signature request

**Auth token**:
The short-lived credential the service issues to an App for a signed-in user. The App's backend verifies it once and issues its own session from it; it is not a session itself.
_Avoid_: JWT, access token, session token, Fluent token

**Client subject**:
The name an Auth token gives a user: one per user per App, stable across logins, and never the same across two Apps.
_Avoid_: user id, subject, pairwise id, account id

**Auth scope**:
A permission an App is granted that widens what its Auth tokens say about the user. Decided when the token is issued, so an issued token is never re-scoped.
_Avoid_: permission, claim, grant

### Signing

**Prompt mode**:
How a Signer signs when the person confirms each signature: the widget shows its own Review and signs once it is confirmed, with no second screen from the Signer's provider.
_Avoid_: interactive signing, confirmation mode, UI signing

**Silent mode**:
How a Signer signs with no Review: the widget asks the Signer's provider to sign directly. What Quick sign asks for.
_Avoid_: headless signing, background signing, auto signing

**Quick sign**:
A person's choice, kept in their User settings, to have operations signed in Silent mode. The App may narrow it to a list of call targets; it never applies to an External wallet.
_Avoid_: auto-confirm, one-click signing, session signing, silent signing

### Widget

**Batch operation**:
An ordered list of contract calls the widget executes for the Widget account as one unit: atomically in one transaction for a Fluent ID, one transaction per call for an External wallet. The one way an App sends anything.
_Avoid_: transaction, tx, bundle, UserOp, send

**Safe wait**:
The time from a Safe's answer to a send over WalletConnect until the Safe has executed it on chain, during which the widget keeps the send pending. A Safe is an External wallet that is a contract with one or more owners: where it needs several signatures, it answers with the hash of a proposal and executes it once enough owners have signed. The wait has no time limit; the person can stop it, which does not withdraw the proposal.
_Avoid_: multisig confirmation, pending signature, Safe timeout

**Review**:
The widget's own screen that shows what a Batch operation or a signature will do and waits for the person to confirm or dismiss it. Shown in Prompt mode, skipped in Silent mode.
_Avoid_: confirmation, confirmation popup, approval screen, signature request

**Presentation package**:
`@fluent.xyz/connect-ui`, the published package of the wallet's presentation components, their stylesheet and fonts, with no auth, wallet or network code: the caller owns every state it shows. Versioned apart from the SDK, with no compatibility promise.
_Avoid_: UI kit, headless widget, design package

**Widget API**:
What the widget gives an App's code to act for the Widget account: its state, Batch operations, signatures and the current Gas payment. Reached as `widget` in the render context or from `useFluentWidget()`.
_Avoid_: batch API, wallet API, SDK

**Widget session**:
What the widget tells an App about who is signed in: the Widget account's address and type, and when the widget built that snapshot. Not a credential: an App proves who the person is with an Auth token.
_Avoid_: session (bare), Fluent session, login session, identity

**Service session**:
The sign-in the service holds for one person in one browser, lasting up to thirty days and renewed by a refresh credential the widget stores; every Auth token is minted from it. Never exposed to the App.
_Avoid_: refresh family, Fluent session, Privy session

**Network**:
Which of Fluent's two deployments, testnet or mainnet, the widget runs on: one chain, its tokens and its service. Chosen once per deployment of the App.
_Avoid_: environment, env, stage, cluster

**Iframe bridge**:
The connection through which a page the App embeds in an iframe uses the Widget account as its wallet: the page's wallet requests are answered by the widget, with the same Review the App's own requests get.
_Avoid_: iframe provider, marketplace bridge, embedded wallet, postMessage provider

**Account avatar**:
The image that stands for the Widget account on the connect button and in the account drawer: the person's linked X picture when they have one, else the App's default logo, else the Fluent mark.
_Avoid_: user logo, profile picture, PFP, account tile

**Linked X account**:
The X account the service has bound to a person: at most one per person, used for their Account avatar and reputation. Linking it is the only identity change an App can start.
_Avoid_: Twitter account, social account, Privy linked account

**Auth method**:
A way a person proves who they are to reach a Fluent ID: X, Google, email, passkey or Telegram. X is always offered; the App chooses which of the others are.
_Avoid_: login method, sign-in method, login provider, OAuth provider

**Sponsorship**:
The App paying the gas of a Fluent ID's operation through Fluent's sponsorship service, asked for per operation. When it is refused the account pays its own gas instead, which is the fallback; an External wallet is never sponsored.
_Avoid_: gasless, free gas, gas sponsorship policy, paymaster (for the payer)

**Gas payment**:
How one operation's gas is paid: in native ETH or in a Gas token, and whether Sponsorship is asked for.
_Avoid_: fee payment, gas mode, payment token

**Connect**:
To give the widget a Widget account: log in to a Fluent ID by Direct login, or connect an External wallet. Its opposite is disconnect, which ends the Widget session and the Service session.
_Avoid_: sign in (for the whole act), log on, authenticate

**Internal entry**:
The package's second import path, `@fluent.xyz/connect/internal`: the helpers the widget is built from, importable by name and promised nothing, so any of them may change or go in any release. The root entry, `@fluent.xyz/connect`, is what is promised.
_Avoid_: headless API, headless SDK, private export, internal package

### Bridging

**Deposit**:
Money crossing from Ethereum to Fluent, signed by the External wallet that holds it and credited to the person's Fluent ID, or with no Fluent ID to that wallet's own address: over the canonical bridge, or as an Order deposit. Its opposite is a Withdrawal.
_Avoid_: bridge, top-up, transfer in

**Withdrawal**:
Money crossing from Fluent to Ethereum, sent by the Widget account that holds it as one Batch operation and paid out on Ethereum to an External wallet's address: the wallet connected beside a Fluent ID, or the Widget account's own address where an External wallet is the Widget account. It crosses the way a Deposit of the same token does, in the other direction: over the canonical bridge, or over the fast path for USDnr, with ETH paid out net of the fee at execution, or as an Order withdrawal. The bridge's fee is paid in ETH on Fluent; a Fluent ID that holds too little ETH pays it by swapping some of the withdrawn token for ETH in the same Batch operation.
_Avoid_: reverse bridge, bridge out, cash out, transfer out

**Order withdrawal**:
A Withdrawal that crosses as a limit order instead of over a bridge, the way back for an Order deposit: the Widget account opens the order on Fluent, and a solver fills it on Ethereum by paying another token to the recipient, keeping a fee out of the amount sent. Mainnet USDnr is the one token that crosses this way, and it is paid out as USDC.
_Avoid_: reverse order, USDC withdrawal, off-ramp

**Order deposit**:
A Deposit that crosses as a limit order instead of over a bridge: the External wallet opens the order on Ethereum, and a solver fills it on Fluent by paying the Delivered token to the account the Deposit credits, keeping a fee out of the amount sent. Mainnet USDC is the one token that crosses this way, and it lands as USDnr.
_Avoid_: single-step bridge, limit order bridge, M0 bridge, intent

**Delivered token**:
What a Deposit lands as on Fluent. The token that was sent, except on a route that converts it on Ethereum first, where it is what the conversion produced, and on an Order deposit, where it is what the solver pays.
_Avoid_: destination token, received token, target token

**Unverified token**:
An ERC-20 on Ethereum that the Bridge page does not list, named by its contract address to be carried by a Deposit over the canonical bridge. Its symbol, name and decimals are read from the chain, never accepted as typed input, and it is always labelled as unverified: its symbol is the contract's own claim, so it is lent no glyph, price or Fluent swap that a Default token of the same symbol has. It lands on Fluent as the token the bridge's gateway pairs it with, which the widget keeps as a User token once the Deposit has arrived.
_Avoid_: unlisted token, custom token, pasted token, imported token, unknown token

**Fluent swap**:
A trade between two Default tokens on Fluent through FluxFlow, sent by the account that holds the token sold: a Fluent ID as one Batch operation, or an External wallet, the Widget account or the one connected beside a Fluent ID, as one transaction per call. Fluent mainnet only: FluxFlow has no other deployment.
_Avoid_: exchange, trade, DEX swap, FluxFlow swap

**Two-step deposit**:
A Deposit whose Delivered token is turned into another token by a Fluent swap once it has landed. The person asks for it once, by picking the token to receive before signing the bridge in the External wallet; the swap is then sent by the widget when the Deposit lands, through its own Review, which Quick sign can skip.
_Avoid_: bridge and swap, combined deposit, auto swap, one-click swap

## Relationships

- An **Auth token** names its user by a **Client subject** and its App by that App's AppId.
- A **Wallet login** produces an **Auth token** for an **App account** without **Direct login**, and its **App account** holds one **Session key** at a time.
- **Direct login** is what produces an **Auth token** for a **Fluent ID**: it leaves the login's credentials in the App's page, which is where the widget exchanges them for one.
- An **External wallet** signs a **Sign-in challenge** to reach an **Auth token**; a **Fluent ID** does not, because its login already proves the same thing.
- **User settings** are keyed by the person an **Auth token** names, not by the **App**: the same person sees one set of them in every App they sign in to.
- **Quick sign** in a person's **User settings** decides whether an operation is signed in **Silent mode** or in **Prompt mode**; both sign for the same **Fluent ID**, and the **Signer** is the same one either way.
- A **Two-step deposit** needs a **Fluent ID**: the **Fluent swap** that follows is sent by the account holding the **Delivered token**, and the widget sends it by itself for a **Fluent ID** alone. There the **External wallet** funds the bridge leg and signs nothing after it; a **Deposit** credited to an **External wallet** stops at the bridge leg.
- A **Withdrawal** mirrors a **Deposit**'s two accounts: a **Deposit** is signed by the **External wallet** and credited to the **Fluent ID**, and a **Withdrawal** is sent by the **Fluent ID** and paid out to that **External wallet**. Where an **External wallet** is the **Widget account** it is both.
- An **Order deposit** can be the first leg of a **Two-step deposit**: what the solver pays is the **Delivered token** the **Fluent swap** then sells.
- Two sign-ins share one **Client subject** only where the service resolves them to the same person. An **External wallet** it has not seen before is a new person, and so a new **Client subject**; a wallet already bound to someone else is refused rather than merged.

## Flagged ambiguities

- "integrator", "builder" and "partner" were all used for **App**. Resolved: **App**, matching the AppId the SDK config carries since 0.3.0 (the 0.2.x name was Partner). The Tokens entries above still say "builder" and "integrator"; **Integrator token** keeps its name because it names a Token source, not a person.

**Passport subsidy**:
A contribution towards a Deposit or Withdrawal fee, subject to a Passport allowance and verification by the service. In reimbursement mode the person pays the full fee first. In execution mode Fluent contributes during the Withdrawal and the person funds their share. Network gas is separate.
