/**
 * @vitest-environment jsdom
 *
 * The session key opt-in (`sessionKeys: true`) beside the default widget, through
 * `<FluentWidget>` and its render context as a host uses them: the opt-in config is validated
 * where config is resolved, never starts Privy or the smart account, and refuses every
 * execution and signature on a host with no durable key storage; an External wallet alone still
 * signs and executes as itself, with the opt-in on or off; the default widget keeps its config,
 * its Privy provider, its public call shapes and a Fluent ID's sponsored execution.
 *
 * jsdom has no IndexedDB, which makes it the host without durable key storage: the opt-in there
 * answers `unsupported_host` rather than falling back to a weaker key or to the Signer.
 *
 * Fakes, and nothing else (`test/fakes/fluentId.ts` says what each mirrors and how):
 * - `@privy-io/react-auth` 2.25.0, each export wrapped to record that it was called;
 * - `@zerodev/sdk` 5.5.10 `createKernelAccount` and `@zerodev/ecdsa-validator` 5.4.9
 *   `signerToEcdsaValidator`;
 * - `@reown/appkit/react` 1.8.20 `createAppKit` and `useAppKit`;
 * - `fetch`: the widget chain, the ZeroDev bundler, the sponsorship paymaster and
 *   fluent-connect-service;
 * - `posthog-js` 1.416.0 `init`: a client that records each captured event, with analytics on;
 * - the App's External wallet, passed as the `wallet` prop: its client answers a fixed signature
 *   and transaction hash, as viem 2.52.0's `WalletClient` does once the person approves.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boundary,
  methodsAt,
  PAYMASTER,
  resetBoundary,
  SMART_ACCOUNT,
  stubNetwork,
  TRANSACTION_HASH,
  USER_OP_HASH,
} from "../../test/fakes/fluentId";
import { resetFluentAnalytics } from "../core/analytics";
import type { FluentWidgetConfig } from "../core/config";
import type { FluentExternalWalletState } from "../core/types";

// The whole widget mounts per case; under the full parallel suite that can pass Vitest's 5 s
// default, so cases here get 30 s, as the other end-to-end widget tests give theirs.
vi.setConfig({ testTimeout: 30_000 });

const privyCalls = vi.hoisted(() => [] as string[]);
/** The analytics events the widget captured, in order. */
const tracked = vi.hoisted(() => [] as Array<{ event: string; properties: unknown }>);

vi.mock("posthog-js", () => ({
  default: {
    init: () => ({
      capture: (event: string, properties: unknown) => void tracked.push({ event, properties }),
    }),
  },
}));

vi.mock("@privy-io/react-auth", async () => {
  const fake = (await import("../../test/fakes/fluentId")).privyModule();
  return Object.fromEntries(
    Object.entries(fake).map(([name, value]) => [
      name,
      typeof value === "function"
        ? (...args: unknown[]) => {
            privyCalls.push(name);
            return (value as (...inner: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  );
});
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);
vi.mock("@reown/appkit/react", async () =>
  (await import("../../test/fakes/fluentId")).reownAppKitModule(),
);

const { FluentWidget } = await import("./FluentWidget");
const { useFluentWidget } = await import("./widgetContext");
type FluentWidgetRenderContext = import("./FluentWidget").FluentWidgetRenderContext;

const APP_ID = "app_00000000000000000000000000000000";
const LEGACY = {
  appId: APP_ID,
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
} as const;
const OPT_IN = {
  ...LEGACY,
  sessionKeys: true,
  redirectUri: "http://localhost:5173/",
  walletLoginUrl: "https://wallet.example/login",
};
const CALL = { to: "0x000000000000000000000000000000000000dEaD", value: 0n, data: "0x" } as const;

/**
 * A config a JavaScript host can pass: the opt-in options, or a missing `privyClientId`, are
 * not part of the type the default widget declares.
 */
function asConfig(value: object): FluentWidgetConfig {
  return value as FluentWidgetConfig;
}

/** The host's error boundary: keeps what the widget's render threw. */
class Boundary extends Component<{ children: ReactNode; onError: (error: unknown) => void }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Every line the widget wrote to the console, with its debug diagnostics on. */
let consoleLines: string[];
let host: { context: FluentWidgetRenderContext | null; hook: FluentWidgetRenderContext | null };

function HookProbe() {
  host.hook = useFluentWidget();
  return null;
}

const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222" as const;

const EXTERNAL_SIGNATURE = `0x${"33".repeat(65)}`;

/** What reached the External wallet's client, in order. */
let walletRequests: Array<{ method: string; request: unknown }>;

/** An External wallet the App connects itself, as `FluentWidgetProps.wallet` takes it. */
function externalWallet(): FluentExternalWalletState {
  const answer = (method: string, result: string) => async (request: unknown) => {
    walletRequests.push({ method, request });
    return result;
  };
  return {
    configured: true,
    connected: true,
    address: EXTERNAL_WALLET,
    chainId: 20994,
    // Only the members the widget calls; viem's client type has many more.
    walletClient: {
      account: { address: EXTERNAL_WALLET },
      signMessage: answer("signMessage", EXTERNAL_SIGNATURE),
      sendTransaction: answer("sendTransaction", TRANSACTION_HASH),
    } as never,
    open: () => {},
    disconnect: () => {},
    switchChain: async () => {},
  };
}

/** The diagnostics a smart-account execution writes: its stages and its timing. */
function executionDiagnostics(): string[] {
  return consoleLines.filter((line) => /^\[fluent (execution|inclusion)/.test(line));
}

/** The `wallet_gas_sponsored` events, once the widget's analytics are live. */
async function sponsorshipEvents() {
  await waitFor(() => expect(tracked.map(({ event }) => event)).toContain("widget_loaded"));
  return tracked.filter(({ event }) => event === "wallet_gas_sponsored");
}

/**
 * Nothing initialized Privy or the root account, asked for or tracked sponsorship, submitted a
 * user operation or reported the timing of one.
 */
async function expectNoRootNorSponsorship() {
  expect(await sponsorshipEvents()).toEqual([]);
  expect(privyCalls).toEqual([]);
  expect(boundary.accountDerivationCalls).toBe(0);
  expect(boundary.providerRequests).toEqual([]);
  expect(boundary.promptSignatures).toBe(0);
  expect(methodsAt("sponsorship")).toEqual([]);
  expect(methodsAt("bundler")).toEqual([]);
  expect(executionDiagnostics()).toEqual([]);
}

/** Signs and executes as the External wallet alone, approving the one Review it shows. */
async function signAndExecuteAsExternalWallet() {
  await renderedContext();
  await waitFor(() => expect(host.context?.widget.account.type).toBe("eoa"));
  const { widget } = host.context as FluentWidgetRenderContext;
  expect(widget.account.address).toBe(EXTERNAL_WALLET);
  const signing = widget.signMessage({ message: "hello" });
  const review = await screen.findByRole("dialog", { name: "Confirm Fluent signature" });
  fireEvent.click(within(review).getByRole("button", { name: /Confirm and sign/ }));
  expect(await signing).toBe(EXTERNAL_SIGNATURE);
  const executed = await widget.createBatchOp({ calls: [CALL] }).execute();
  expect(walletRequests.map((entry) => entry.method)).toEqual(["signMessage", "sendTransaction"]);
  expect(walletRequests[1]?.request).toMatchObject({ to: CALL.to, value: 0n, data: "0x" });
  return executed;
}

/** Renders the widget with `config`; returns what its render threw, or `undefined`. */
function renderWidget(
  config: FluentWidgetConfig,
  wallet?: FluentExternalWalletState,
): { error: () => unknown } {
  let caught: unknown;
  render(
    <Boundary onError={(error) => (caught = error)}>
      <FluentWidget
        config={config}
        wallet={wallet}
        debugLogging
        renderHome={(context) => {
          host.context = context;
          return <HookProbe />;
        }}
      />
    </Boundary>,
  );
  return { error: () => caught };
}

async function renderedContext(): Promise<FluentWidgetRenderContext> {
  await waitFor(() => expect(host.context).not.toBeNull());
  return host.context as FluentWidgetRenderContext;
}

async function rejection(run: () => Promise<unknown>): Promise<{ name?: string; code?: unknown }> {
  try {
    await run();
  } catch (error) {
    return error as { name?: string; code?: unknown };
  }
  return { name: "resolved" };
}

beforeEach(() => {
  resetBoundary({ signedIn: false });
  stubNetwork();
  privyCalls.length = 0;
  tracked.length = 0;
  resetFluentAnalytics();
  walletRequests = [];
  consoleLines = [];
  for (const level of ["log", "info", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      consoleLines.push(String(args[0]));
    });
  }
  host = { context: null, hook: null };
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FluentWidget with sessionKeys on", () => {
  it("runs on a host with no IndexedDB, which is the host this file covers", () => {
    expect(typeof (globalThis as { indexedDB?: unknown }).indexedDB).toBe("undefined");
  });

  it("mounts no Privy provider and calls no Privy hook", async () => {
    const view = renderWidget(asConfig(OPT_IN));
    await waitFor(() => expect(host.context?.status).toBe("disconnected"));
    expect(view.error()).toBeUndefined();
    await expectNoRootNorSponsorship();
  });

  it("accepts a config without privyClientId", async () => {
    const { privyClientId: _omitted, ...withoutClient } = OPT_IN;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = renderWidget(asConfig(withoutClient));
    expect(view.error()).toBeUndefined();
    await renderedContext();
    expect(privyCalls).toEqual([]);
  });

  it("refuses the opt-in on mainnet as an invalid sessionKeys", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = renderWidget(asConfig({ ...OPT_IN, network: "mainnet" }));
    expect(view.error()).toMatchObject({ name: "FluentWidgetConfigError", code: "invalid_option" });
    expect(String((view.error() as Error)?.message)).toContain("sessionKeys");
  });

  it.each(["walletLoginUrl", "redirectUri"])(
    "refuses the opt-in without %s, naming it",
    (option) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { [option as "walletLoginUrl"]: _omitted, ...rest } = OPT_IN;
      const view = renderWidget(asConfig(rest));
      expect(view.error()).toMatchObject({
        name: "FluentWidgetConfigError",
        code: "missing_option",
      });
      expect(String((view.error() as Error)?.message)).toContain(option);
    },
  );

  it.each(["walletLoginUrl", "redirectUri"])(
    "refuses a %s that is not an absolute URL",
    (option) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const view = renderWidget(asConfig({ ...OPT_IN, [option]: "not a url" }));
      expect(view.error()).toMatchObject({
        name: "FluentWidgetConfigError",
        code: "invalid_option",
      });
      expect(String((view.error() as Error)?.message)).toContain(option);
    },
  );

  it("rejects getAuthToken, execute, signMessage and signTypedData with unsupported_host", async () => {
    renderWidget(asConfig(OPT_IN));
    const context = await renderedContext();
    const typedData = {
      domain: { name: "Test", version: "1", chainId: 20994 },
      types: { Note: [{ name: "text", type: "string" }] },
      primaryType: "Note" as const,
      message: { text: "hello" },
    };
    const refusals = await Promise.all([
      rejection(() => context.getAuthToken()),
      rejection(() => context.widget.createBatchOp({ calls: [CALL] }).execute()),
      rejection(() => context.widget.signMessage({ message: "hello" })),
      rejection(() => context.widget.signTypedData(typedData)),
    ]);
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({ name: "FluentAuthError", code: "unsupported_host" });
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(privyCalls).toEqual([]);
    expect(boundary.requests.filter((entry) => entry.endpoint !== "other")).toEqual([]);
  });

  it('opens no consent window on a host with no durable key storage and offers "Open in browser"', async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderWidget(asConfig(OPT_IN));
    const context = await renderedContext();
    const transfer = {
      to: "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E",
      value: 0n,
      data: `0xa9059cbb${"0".repeat(128)}`,
    } as const;
    const refusal = await rejection(() =>
      context.widget.createBatchOp({ calls: [transfer] }).execute(),
    );
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "unsupported_host" });
    expect(open).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Open in browser", hidden: true }),
      ).not.toBeNull(),
    );
  });
});

describe("FluentWidget with sessionKeys on and an External wallet alone", () => {
  it("signs and executes as the External wallet, with no session key, Privy or sponsorship", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderWidget(asConfig(OPT_IN), externalWallet());
    const executed = await signAndExecuteAsExternalWallet();
    expect(executed).toMatchObject({
      hash: TRANSACTION_HASH,
      hashes: [TRANSACTION_HASH],
      atomic: false,
      sponsored: false,
    });
    expect(executed.receipt?.status).toBe("success");
    expect(executed.userOpHash).toBeUndefined();
    expect(executed.paymaster).toBeUndefined();
    expect(executed.timing).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
    await expectNoRootNorSponsorship();
  });
});

describe("FluentWidget with sessionKeys off", () => {
  it("signs and executes as an External wallet alone, with no sponsorship or timing, as before", async () => {
    renderWidget(asConfig(LEGACY), externalWallet());
    const executed = await signAndExecuteAsExternalWallet();
    expect(executed).toMatchObject({ hash: TRANSACTION_HASH, atomic: false, sponsored: false });
    expect(executed.userOpHash).toBeUndefined();
    expect(executed.timing).toBeUndefined();
    expect(boundary.accountDerivationCalls).toBe(0);
    expect(methodsAt("sponsorship")).toEqual([]);
    expect(methodsAt("bundler")).toEqual([]);
    expect(executionDiagnostics()).toEqual([]);
    expect(await sponsorshipEvents()).toEqual([]);
  });

  it("executes a Fluent ID's call sponsored through its Signer, with its timing, as before", async () => {
    resetBoundary({ signedIn: true, quickSign: true, paidBy: PAYMASTER });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderWidget(asConfig(LEGACY));
    await waitFor(() => expect(host.context?.status).toBe("connected"), { timeout: 20_000 });
    const { widget } = host.context as FluentWidgetRenderContext;
    expect(widget.account).toMatchObject({ type: "smart", address: SMART_ACCOUNT });
    const executed = await widget.createBatchOp({ calls: [CALL] }).execute();
    expect(executed).toMatchObject({
      hash: TRANSACTION_HASH,
      userOpHash: USER_OP_HASH,
      atomic: true,
      sponsored: true,
      paymaster: PAYMASTER,
    });
    expect(executed.timing).toBeDefined();
    expect(privyCalls).toContain("PrivyProvider");
    expect(boundary.accountDerivationCalls).toBeGreaterThan(0);
    expect(boundary.providerRequests).toContain("personal_sign");
    expect(methodsAt("sponsorship")).toContain("zd_sponsorUserOperation");
    expect(methodsAt("bundler").filter((name) => name === "eth_sendUserOperation")).toHaveLength(1);
    expect(executionDiagnostics()).toContain("[fluent execution timing]");
    const events = await sponsorshipEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.properties).toMatchObject({ sponsored: true });
    expect(open).not.toHaveBeenCalled();
  });

  it("still requires privyClientId", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { privyClientId: _omitted, ...withoutClient } = LEGACY;
    const view = renderWidget(asConfig(withoutClient));
    expect(view.error()).toMatchObject({ name: "FluentWidgetConfigError", code: "missing_option" });
    expect(String((view.error() as Error)?.message)).toContain("privyClientId");
  });

  it("treats sessionKeys: false as the default widget", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { privyClientId: _omitted, ...withoutClient } = LEGACY;
    const view = renderWidget(asConfig({ ...withoutClient, sessionKeys: false }));
    expect(view.error()).toMatchObject({ name: "FluentWidgetConfigError", code: "missing_option" });
  });

  it("mounts the Privy provider as before", async () => {
    renderWidget(asConfig(LEGACY));
    await renderedContext();
    expect(privyCalls).toContain("PrivyProvider");
    expect(privyCalls).toContain("usePrivy");
  });

  it("keeps the public call shapes of the render context and useFluentWidget", async () => {
    renderWidget(asConfig(LEGACY));
    const context = await renderedContext();
    await waitFor(() => expect(host.hook).not.toBeNull());
    for (const subject of [context, host.hook as FluentWidgetRenderContext]) {
      expect(typeof subject.getAuthToken).toBe("function");
      expect(subject.getAuthToken.length).toBe(0);
      expect(typeof subject.disconnect).toBe("function");
      expect(typeof subject.widget.createBatchOp).toBe("function");
      expect(typeof subject.widget.createBatchOp({ calls: [CALL] }).execute).toBe("function");
      expect(typeof subject.widget.signMessage).toBe("function");
      expect(typeof subject.widget.signTypedData).toBe("function");
    }
    const refusal = await rejection(() => context.getAuthToken());
    expect(refusal).toMatchObject({ name: "FluentAuthError", code: "not_connected" });
  });
});
