# Wallet login with the published SDK

How to add Fluent ID login to a React app on Fluent Testnet (chain `20994`) with Wallet login, the
SDK's experimental session key opt-in. Tested with `@fluent.xyz/connect` **0.10.1**, the version
npm tags `latest`, against the dev environment.

## The version

Install exactly the published version: `@fluent.xyz/connect@0.10.1`. A prerelease under the
`next` tag is not tested for this setup. In an existing project read the installed version first
(the lockfile or `node_modules/@fluent.xyz/connect/package.json`); when it differs, plan the
upgrade explicitly or follow the guides the installed package ships in
`node_modules/@fluent.xyz/connect/docs/`, which describe that exact version. The Wallet login
options are `@experimental` and may change in a minor release.

The package's peers are `react` and `react-dom` 18 or later, `viem` 2, `wagmi` 2 and
`@tanstack/react-query` 5; it declares Node `^22 || ^24`. Install them with the project's own
package manager.

## Two switches with similar names

| | SDK `sessionKeys: true` | The App's `session_keys` service switch |
| --- | --- | --- |
| Where | `FluentWidgetConfig`, in the App's code | The App's settings in the Dashboard (`app_get` shows it) |
| Who sets it | The developer, in this setup | A Fluent Admin alone (`session_keys_set`) |
| This setup | On | Off: leave it as it is and never call `session_keys_set` |

Turning the service switch on makes the App's name, logo, origins and Redirect URIs Admin-only for
its Owners, which would block this setup. It is not needed for Wallet login.

## Direct login and Wallet login

| | Direct login | Wallet login |
| --- | --- | --- |
| Config | `appId`, `privyClientId`, `network` | `appId`, `network: "testnet"`, `sessionKeys: true`, `redirectUri`, `walletLoginUrl` |
| Where the person signs in | In the App's own page | The tab moves to Fluent's wallet login page and comes back |
| What the App must register | Its origin on the App's own Privy client | Its origin and the exact Redirect URI on the App, through the Connect MCP or Dashboard |
| Network | Testnet and mainnet | Testnet only |

Use Wallet login for a new setup: it needs no Privy client. An App that already logs in with
Direct login keeps it; switching it to Wallet login is a change the approved plan has to name, and
its guides stay in the installed package (`docs/getting-started.md`, `docs/configuration.md`).

## Register the origin, then the callback

1. Pick the origin the App runs on and keep it stable: an `https:` origin, or for local work
   `http://localhost:<port>` or `http://127.0.0.1:<port>` on a port you checked is free, with the dev
   server bound to loopback and set to fail rather than move to another port (Vite:
   `server: { host: "localhost", port: <port>, strictPort: true }`).
2. **First-origin activation.** An App starts with `auth_enabled` off. The first `origins_add`
   on it also turns `auth_enabled` on for the whole App; the plan says so before the OK. A later
   origin leaves `auth_enabled` as it is. Read both back after the call.
3. Register the exact Redirect URI with `redirect_uris_add` only after its origin is registered.
   The wallet login page returns the tab only to a registered value, compared character for
   character, case and trailing slash included.
4. `app_auth_set` exists for an App whose auth is off after the read-back. Use it only when the
   approved plan names it; an App whose auth was turned off on purpose stays off.

## Configure the widget

```tsx
import "@fluent.xyz/connect/styles.css";
import { FluentWidget, useFluentWidget, type FluentWidgetConfig } from "@fluent.xyz/connect";

const config: FluentWidgetConfig = {
  appId: "app_0123456789abcdef0123456789abcdef", // the App's id from apps_list or apps_create
  network: "testnet",
  sessionKeys: true,
  redirectUri: `${window.location.origin}/`, // exactly the registered Redirect URI
  walletLoginUrl: "https://fluent-connect-wallet.vercel.app/login", // the dev wallet login page
};

function Account() {
  const { status, widget } = useFluentWidget();
  if (status !== "connected") return <p>Connect to continue.</p>;
  return <p>Your account: {widget.account.address}</p>;
}

export function App() {
  return <FluentWidget config={config} mode="page" renderPage={() => <Account />} />;
}
```

- `redirectUri` is an `https:` URL with no credentials, no query and no fragment; `http:` is
  accepted only on `localhost`, `127.0.0.1` and `[::1]`. Build it in the browser, from the page's
  own origin, and make it equal the registered value.
- `privyClientId` is not read with `sessionKeys: true`; leave it out of a new setup.
- `widget.account.address` is the address to show and to target: after a Wallet login it is the
  App account's address, and it is set once `status` is `"connected"`. Branch on `status`, which
  is `"restoring"` before a stored session is read back.
- The example reads `window` when its module loads, which only works where the module runs in
  the browser alone, as in a Vite app. Next.js renders Client Components on the server too, so
  there use the variant below.

### Next.js App Router

Mount the widget from a Client Component of your own (`"use client"`), so the function props never
cross a Server Component boundary. Build the config after mount, since a Client Component is also
rendered on the server, where `window` does not exist:

```tsx
"use client";

import "@fluent.xyz/connect/styles.css";
import { FluentWidget, useFluentWidget, type FluentWidgetConfig } from "@fluent.xyz/connect";
import { useEffect, useState } from "react";

function Account() {
  const { status, widget } = useFluentWidget();
  if (status !== "connected") return <p>Connect to continue.</p>;
  return <p>Your account: {widget.account.address}</p>;
}

export function FluentLogin() {
  const [config, setConfig] = useState<FluentWidgetConfig | null>(null);
  useEffect(() => {
    setConfig({
      appId: "app_0123456789abcdef0123456789abcdef",
      network: "testnet",
      sessionKeys: true,
      redirectUri: `${window.location.origin}/`,
      walletLoginUrl: "https://fluent-connect-wallet.vercel.app/login",
    });
  }, []);
  if (!config) return null;
  return <FluentWidget config={config} mode="page" renderPage={() => <Account />} />;
}
```

Render `<FluentLogin />` from the page the Redirect URI points to (`app/page.tsx` for `/`).

## The exact same-tab callback

The login leaves the tab for `walletLoginUrl` and comes back to `redirectUri` with `code` and
`state` in the query. The widget redeems the code only when all of these hold:

- The page the tab returns to is the exact origin and path of `redirectUri`.
- That page renders `<FluentWidget>` with the same `appId`, `redirectUri` and `walletLoginUrl` as
  the page the login started from.
- It is the same tab, within 10 minutes: the attempt lives in that tab's `sessionStorage`, so a
  callback opened in another tab, another browser or for another App redeems nothing.

On success `code` and `state` leave the address bar and the account connects. Simplest: make the
page that mounts the widget the callback, as `${window.location.origin}/` above does for an App
served at `/`.

## Verify

1. Build the project (`tsc` and the framework's build) and run it on the registered origin.
2. The developer opens the local link, connects, signs in on the wallet login page and lands back
   on the same page, connected, with `widget.account.address` shown.
3. After a reload the same address is shown.

If you cannot watch the browser, report the login as unverified until the developer confirms the
address and the reload. When the tab does not come back connected, compare the page's origin and
path with the registered Redirect URI character for character, and check that the callback opened
in the tab that started the login.
