/*
 * An external App using the installed `@fluent.xyz/connect` tarball through its root entry and
 * its declared stylesheet only. Privy, the login boundary, is the e2e harness's fake adapter,
 * copied in beside this file by the test; the widget, its controller and its presentation run
 * for real. Each settlement of a signature call is recorded for the test to read.
 *
 * With `?shadow` in the URL the whole App, the widget included, renders inside an open shadow
 * root that carries its own hostile button rule, as an App built from Web Components would.
 */
import "@fluent.xyz/connect/styles.css";
import {
  FluentWidget,
  type FluentPrivyAdapter,
  type FluentWidgetConfig,
  type FluentWidgetRenderContext,
} from "@fluent.xyz/connect";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { createFakePrivyAdapter } from "./fakePrivy";

type Entry = { name: string; detail?: unknown };

declare global {
  interface Window {
    __consumer: { log: () => Entry[] };
    __consumerReady?: boolean;
  }
}

const entries: Entry[] = [];
window.__consumer = { log: () => entries.map((entry) => ({ ...entry })) };

const config: FluentWidgetConfig = {
  // Never reaches a service: every request this page makes is answered by the test.
  appId: "app_e2e00000000000000000000000000000",
  privyClientId: "client-e2e",
  network: "testnet",
  appName: "E2E Harness",
  disableAnalytics: true,
};

const MESSAGE = "Sign in to the presentation consumer";
const verifyingContract = "0x0000000000000000000000000000000000000001";

function settle(name: string, promise: Promise<unknown>) {
  promise.then(
    (value) => entries.push({ name: `${name}:resolved`, detail: value }),
    (error: unknown) => {
      const { name: errorName, code } = (error ?? {}) as { name?: string; code?: string };
      entries.push({ name: `${name}:rejected`, detail: { name: errorName, code } });
    },
  );
}

function Home({ context }: { context: FluentWidgetRenderContext }) {
  const { widget } = context;
  return (
    <section aria-label="Consumer controls">
      <output
        data-testid="account"
        data-connected={String(widget.account.connected)}
        data-account-type={widget.account.type ?? ""}
        data-signing-mode={widget.signingMode}
      >
        {widget.account.address ?? "signed out"}
      </output>
      <button type="button" onClick={context.openConnect}>
        Open connect
      </button>
      <button type="button" onClick={context.openAccount}>
        Open account
      </button>
      <button
        type="button"
        onClick={() => settle("signMessage", widget.signMessage({ message: MESSAGE }))}
      >
        Sign message
      </button>
      <button
        type="button"
        onClick={() =>
          settle(
            "signTypedData",
            widget.signTypedData({
              domain: { name: "Marketplace", version: "1", chainId: 20994, verifyingContract },
              types: {
                Order: [
                  { name: "maker", type: "address" },
                  { name: "price", type: "uint256" },
                ],
              },
              primaryType: "Order",
              message: { maker: verifyingContract, price: 100n },
            }),
          )
        }
      >
        Sign typed data
      </button>
    </section>
  );
}

function App() {
  const [adapter] = useState<FluentPrivyAdapter>(() => createFakePrivyAdapter({ chainId: 20994 }));
  const [mounted, setMounted] = useState(false);
  return (
    <main>
      <p id="host-probe">
        Host text <a href="#host">host link</a>{" "}
        <button id="host-button" type="button" onClick={() => setMounted((value) => !value)}>
          {mounted ? "Unmount widget" : "Mount widget"}
        </button>
      </p>
      {mounted ? (
        <FluentWidget
          config={config}
          privyAdapter={adapter}
          connectButton={false}
          renderHome={(context) => <Home context={context} />}
        />
      ) : null}
    </main>
  );
}

/** The shadow root's own copy of the host's button rule: the document's rules stop at its edge. */
const SHADOW_HOST_RULES = `button {
  font-family: "Courier New", monospace;
  color: rgb(0, 128, 0);
  background-color: rgb(255, 0, 255);
  border-radius: 0;
  text-transform: uppercase;
}`;

function container(): HTMLElement {
  if (!new URLSearchParams(window.location.search).has("shadow")) {
    const root = document.getElementById("root");
    if (!root) throw new Error("index.html has no #root");
    return root;
  }
  const host = document.createElement("div");
  host.id = "shadow-host";
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = SHADOW_HOST_RULES;
  const root = document.createElement("div");
  shadow.append(style, root);
  return root;
}

createRoot(container()).render(<App />);
window.__consumerReady = true;
