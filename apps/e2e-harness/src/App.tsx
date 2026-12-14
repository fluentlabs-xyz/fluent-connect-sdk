import {
  FluentWidget,
  type FluentWidgetConfig,
  type FluentWidgetRenderContext,
} from "@fluent.xyz/connect";
import { useState } from "react";
import { parseAbi } from "viem";
import { createFakePrivyAdapter } from "./fakePrivy";

/**
 * The page's query string is the scenario: `?signedInAs=<email>` starts with that
 * person already signed in, and no query starts signed out. `?sessionKeys=<trust>` turns the
 * session key opt-in on instead, with an App action the Session grant covers: `fictional`
 * compares the App's modules with a made-up trust table (`sessionTrustFixture.ts`), any other
 * value with the one the SDK ships.
 */
const params = new URLSearchParams(location.search);

const config: FluentWidgetConfig = {
  // Never reaches a service: every request this page makes is answered by the test.
  appId: "app_e2e00000000000000000000000000000",
  privyClientId: "client-e2e",
  network: "testnet",
  appName: "E2E Harness",
  disableAnalytics: true,
};

const sessionKeyConfig = {
  ...config,
  sessionKeys: true,
  redirectUri: `${location.origin}/`,
  walletLoginUrl: "https://wallet.example/login",
  // The opt-in's options are not part of the type the default config declares.
} as unknown as FluentWidgetConfig;

const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const blendAbi = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

/** One call the Session grant covers: BLEND's `transfer(account, 0)`. */
function AppAction({ widget }: Pick<FluentWidgetRenderContext, "widget">) {
  const [result, setResult] = useState("");
  const account = widget.account.address;
  const run = async () => {
    try {
      const calls = [
        { to: BLEND, abi: blendAbi, method: "transfer", args: [account, 0n] },
      ] as const;
      await widget.createBatchOp({ calls }).execute();
      setResult("done");
    } catch (error) {
      setResult(`refused ${(error as { code?: string }).code ?? "without a code"}`);
    }
  };
  return (
    <>
      <button type="button" disabled={!account} onClick={run}>
        Run the App action
      </button>
      <output aria-label="App action result">{result}</output>
    </>
  );
}

function SessionKeyApp() {
  return (
    <FluentWidget
      config={sessionKeyConfig}
      renderHome={({ widget }) => <AppAction widget={widget} />}
    />
  );
}

export default function App() {
  return params.has("sessionKeys") ? <SessionKeyApp /> : <DirectLoginApp />;
}

function DirectLoginApp() {
  const [adapter] = useState(() =>
    createFakePrivyAdapter({
      signedInAs: params.get("signedInAs") ?? undefined,
      chainId: 20994,
    }),
  );

  return (
    <main>
      <h1>Fluent widget E2E harness</h1>
      <FluentWidget config={config} privyAdapter={adapter} />
    </main>
  );
}
