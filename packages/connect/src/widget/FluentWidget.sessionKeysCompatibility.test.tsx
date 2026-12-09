/**
 * @vitest-environment jsdom
 *
 * The session key opt-in (`sessionKeys: true`) beside the default widget, through
 * `<FluentWidget>` and its render context as a host uses them: the opt-in config is validated
 * where config is resolved, never starts Privy or the smart account, and refuses every
 * execution and signature on a host with no durable key storage; the default widget keeps its
 * config, its Privy provider and its public call shapes.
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
 *   fluent-connect-service.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boundary, resetBoundary, stubNetwork } from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import type { FluentExternalWalletState } from "../core/types";

// The whole widget mounts per case; under the full parallel suite that can pass Vitest's 5 s
// default, so cases here get 30 s, as the other end-to-end widget tests give theirs.
vi.setConfig({ testTimeout: 30_000 });

const privyCalls = vi.hoisted(() => [] as string[]);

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
  disableAnalytics: true,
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

let host: { context: FluentWidgetRenderContext | null; hook: FluentWidgetRenderContext | null };

function HookProbe() {
  host.hook = useFluentWidget();
  return null;
}

const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222" as const;

/** An External wallet the App connects itself, as `FluentWidgetProps.wallet` takes it. */
function externalWallet(): FluentExternalWalletState {
  return {
    configured: true,
    connected: true,
    address: EXTERNAL_WALLET,
    chainId: 20994,
    open: () => {},
    disconnect: () => {},
    switchChain: async () => {},
  };
}

/**
 * How `run()` stands after 1 s: resolved, rejected with its name and code, or still pending
 * (waiting on the wallet or a Review).
 */
async function outcome(run: () => Promise<unknown>): Promise<{ name?: string; code?: unknown }> {
  const pending = new Promise<{ name: string }>((resolve) =>
    setTimeout(() => resolve({ name: "pending" }), 1_000),
  );
  return await Promise.race([rejection(run), pending]);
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
    await renderedContext();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(view.error()).toBeUndefined();
    expect(privyCalls).toEqual([]);
    expect(boundary.accountDerivationCalls).toBe(0);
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
});

describe("FluentWidget with sessionKeys on and an External wallet alone", () => {
  it("makes the External wallet the Widget account and signs through it, with no session key", async () => {
    renderWidget(asConfig(OPT_IN), externalWallet());
    const context = await renderedContext();
    await waitFor(() => expect(host.context?.widget.account.type).toBe("eoa"));
    expect(host.context?.widget.account.address).toBe(EXTERNAL_WALLET);
    const signed = await outcome(() => context.widget.signMessage({ message: "hello" }));
    expect(signed.code).not.toBe("consent_required");
    expect(signed.code).not.toBe("unsupported_host");
    const sent = await outcome(() =>
      (host.context as FluentWidgetRenderContext).widget.createBatchOp({ calls: [CALL] }).execute(),
    );
    expect(sent.code).not.toBe("consent_required");
    expect(sent.code).not.toBe("unsupported_host");
    expect(privyCalls).toEqual([]);
  });
});

describe("FluentWidget with sessionKeys off", () => {
  it("makes an External wallet alone the Widget account, as before", async () => {
    renderWidget(asConfig(LEGACY), externalWallet());
    await renderedContext();
    await waitFor(() => expect(host.context?.widget.account.type).toBe("eoa"));
    expect(host.context?.widget.account.address).toBe(EXTERNAL_WALLET);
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
