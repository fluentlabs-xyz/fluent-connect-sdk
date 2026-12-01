/**
 * @vitest-environment jsdom
 *
 * The widget, end to end, for a page load on which an External wallet is connected from the
 * first render: what the App's render context says of the Widget account and of that wallet,
 * and which fee the Send page offers, for a returning Fluent ID whose smart account arrives
 * later and for a person with no Fluent ID. The account derivation, the Auth token request and
 * the widget run for real.
 *
 * Fakes:
 * - Privy, `@privy-io/react-auth@2.25.0`, hydrating a few ticks after mount, signed in or not;
 * - Reown AppKit, `@reown/appkit@1.8.20`, behind `./reownAppKit`: a connected wallet whose client
 *   records every signature request;
 * - ZeroDev, behind `useFluentZeroDevAccount` of `./zerodevSession`: a smart account that is
 *   ready some ticks after Privy has hydrated;
 * - the network, `fetch`, recording every request and answering the Sign-in challenge as the
 *   service does.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluentWidgetConfig } from "../core/config";
import { FLUENT_WIDGET_SESSION_STORAGE_KEY } from "../core/storageKeys";
import { createLocalFluentSession } from "../utils/createLocalFluentSession";
import type { FluentWidgetRenderContext } from "./FluentWidget";

// The whole widget mounts per case; under the full parallel suite that can pass Vitest's 5 s
// default, so cases here get 30 s, as the other end-to-end widget tests give theirs.
vi.setConfig({ testTimeout: 30_000 });

const SMART_ACCOUNT = "0x092AE7564C6611a114C20C6df766B5B35A52334A" as const;
const SIGNER = "0x1111111111111111111111111111111111111111" as const;
const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222" as const;

/** Shared with the module factories below, which run before this file's body. */
const fixture = vi.hoisted(() => ({
  /** Every request that left the browser, in order. */
  requests: [] as { method: string; url: string }[],
  /** Every signature the External wallet was asked for, in order. */
  signatures: [] as unknown[],
}));

/**
 * Privy as it is on a page load: not ready for its first ticks, then hydrated, with the
 * returning person signed in or with nobody.
 */
const privyState = vi.hoisted(() => ({ hydrateMs: 10, signedIn: true }));

/** When the smart account of the signed-in person is ready, after Privy has hydrated. */
const zeroDevState = vi.hoisted(() => ({ readyMs: 200 }));

vi.mock("@privy-io/react-auth", async () => {
  const { useEffect, useState } = await import("react");
  const useHydrated = () => {
    const [hydrated, setHydrated] = useState(false);
    useEffect(() => {
      const timer = setTimeout(() => setHydrated(true), privyState.hydrateMs);
      return () => clearTimeout(timer);
    }, []);
    return hydrated;
  };
  return {
    PrivyProvider: ({ children }: { children: unknown }) => children,
    usePrivy: () => {
      const hydrated = useHydrated();
      const signedIn = hydrated && privyState.signedIn;
      return {
        ready: hydrated,
        authenticated: signedIn,
        user: signedIn ? { id: "did:privy:test" } : null,
        getAccessToken: async () => "privy-access-token",
        login: () => {},
        logout: async () => {},
      };
    },
    useIdentityToken: () => ({ identityToken: "privy-identity-token" }),
    useUser: () => ({ refreshUser: async () => {} }),
    // The widget calls these hooks on every render; no case here links X, registers a passkey
    // or signs a wallet in to Privy.
    useLinkAccount: () => ({ linkTwitter: vi.fn() }),
    useLinkWithPasskey: () => ({ linkWithPasskey: vi.fn() }),
    useLoginWithSiwe: () => ({
      generateSiweMessage: vi.fn(),
      loginWithSiwe: vi.fn(),
    }),
    useWallets: () => ({
      ready: true,
      wallets: privyState.signedIn
        ? [{ address: SIGNER, walletClientType: "privy", chainType: "ethereum" }]
        : [],
    }),
    useModalStatus: () => ({ isOpen: false }),
    useCreateWallet: () => ({ createWallet: vi.fn() }),
    useLoginWithEmail: () => ({ sendCode: vi.fn(), loginWithCode: vi.fn() }),
    useLoginWithOAuth: () => ({ initOAuth: vi.fn(), state: { status: "initial" } }),
    useLoginWithPasskey: () => ({ loginWithPasskey: vi.fn() }),
    Captcha: () => null,
    useSignMessage: () => ({ signMessage: async () => ({ signature: "0x" }) }),
    useSignTypedData: () => ({ signTypedData: async () => ({ signature: "0x" }) }),
  };
});

vi.mock("./reownAppKit", () => {
  // One object for the page, as `useReownWallet` memoizes its own. The wallet AppKit has
  // reconnected by the first render, with its client in hand; `signTypedData` is what a
  // Sign-in challenge would reach.
  const wallet = {
    configured: true,
    connected: true,
    address: EXTERNAL_WALLET,
    chainId: 20994,
    walletClient: {
      account: { address: EXTERNAL_WALLET },
      signTypedData: async (request: unknown) => {
        fixture.signatures.push(request);
        return "0xsigned";
      },
    },
    reconnecting: false,
    open: () => {},
    choices: [],
    connectChoice: async () => {},
    disconnect: () => {},
    switchChain: async () => {},
  };
  return {
    REOWN_PROJECT_ID: "test",
    reownConfigured: true,
    ReownProvider: ({ children }: { children: unknown }) => children,
    useReownWallet: () => wallet,
  };
});

vi.mock("./zerodevSession", async (importOriginal) => {
  const { useEffect, useState } = await import("react");
  return {
    ...(await importOriginal<typeof import("./zerodevSession")>()),
    // As `useFluentZeroDevAccount` 0.8.8 reports a page load: Privy's state first, and the
    // kernel with its address only once it is built.
    useFluentZeroDevAccount: () => {
      const [privyHydrated, setPrivyHydrated] = useState(false);
      const [built, setBuilt] = useState(false);
      useEffect(() => {
        const timers = [
          setTimeout(() => setPrivyHydrated(true), privyState.hydrateMs),
          setTimeout(() => setBuilt(true), zeroDevState.readyMs),
        ];
        return () => timers.forEach(clearTimeout);
      }, []);
      const signedIn = privyHydrated && privyState.signedIn;
      const ready = signedIn && built;
      return {
        smartAccountEnabled: true,
        smartAccountReady: ready,
        smartAccountAddress: ready ? SMART_ACCOUNT : undefined,
        signerAddress: signedIn ? SIGNER : undefined,
        error: null,
        privyReady: privyHydrated,
        privyAuthenticated: signedIn,
        embeddedWalletCount: signedIn ? 1 : 0,
        kernel: ready ? { smartAccountAddress: SMART_ACCOUNT } : null,
        refresh: async () => (ready ? { smartAccountAddress: SMART_ACCOUNT } : null),
        sendCalls: async () => "0x",
        ensureExecutionReady: async () => {},
      };
    },
  };
});

const { FluentWidget } = await import("./FluentWidget");
const { FluentAuthError } = await import("../core/authToken");

/**
 * One App per case: the Auth token cache is page-shared and keyed by App and subject, so a
 * token one case obtained would answer the next case's request with no challenge.
 */
function configFor(app: number): FluentWidgetConfig {
  return {
    appId: `app_${String(app).padStart(32, "0")}`,
    privyClientId: "client-test",
    network: "testnet",
    reputationEnabled: false,
    disableAnalytics: true,
  };
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

/** The service and the chain, as far as these page loads reach them. */
function answer(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  fixture.requests.push({ method: init?.method ?? "GET", url });
  if (url.endsWith("/auth/challenge")) {
    return json({
      nonce: "0xnonce",
      typedData: {
        domain: { name: "Fluent Connect Login", version: "1", chainId: 20994 },
        primaryType: "FluentLogin",
        types: { FluentLogin: [{ name: "origin", type: "string" }] },
        message: { origin: window.location.origin },
      },
    });
  }
  if (url.includes("/auth/exchange/")) {
    return json({
      token: "fluent-token",
      refreshToken: "fluent-refresh",
      refreshExpiresAt: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
    });
  }
  if (url.endsWith("/me/settings")) {
    return json({ quick_sign: true, gas_token_symbol: null, tokens: [] });
  }
  return json({ jsonrpc: "2.0", id: 1, result: "0x0" });
}

const challenges = () => fixture.requests.filter((r) => r.url.endsWith("/auth/challenge"));

/** A returning person: the Widget session of their Fluent ID is in storage before the mount. */
function storeSession(config: FluentWidgetConfig) {
  window.localStorage.setItem(
    FLUENT_WIDGET_SESSION_STORAGE_KEY,
    JSON.stringify(
      createLocalFluentSession({
        app: { mode: "registered", origin: "http://localhost", installationId: "test" },
        appId: config.appId,
        scopes: [],
        userId: "did:privy:test",
        signerAddress: SIGNER,
        smartAccountAddress: SMART_ACCOUNT,
      }),
    ),
  );
}

/** What an App branches on, read off one render context. */
function read(context: FluentWidgetRenderContext) {
  return {
    status: context.status,
    accountType: context.widget.account.type,
    accountAddress: context.widget.account.address,
    walletConnected: context.wallet?.connected,
    walletAddress: context.wallet?.address,
    walletClient: context.wallet?.walletClient,
  };
}

/** Mounts the widget and keeps every render context the App's `renderHome` receives. */
function mount(config: FluentWidgetConfig) {
  const contexts: FluentWidgetRenderContext[] = [];
  render(
    <FluentWidget
      config={config}
      renderHome={(context) => {
        contexts.push(context);
        return null;
      }}
    />,
  );
  const latest = () => {
    const context = contexts.at(-1);
    if (!context) throw new Error("renderHome was not called");
    return context;
  };
  return { contexts, latest };
}

beforeEach(() => {
  fixture.requests = [];
  fixture.signatures = [];
  privyState.signedIn = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => answer(input, init)),
  );
  // Only the timer functions are faked, so React's scheduler keeps working; `vi.waitFor`
  // advances them between its checks.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/** Lets `ms` of fake time pass, running every timer that falls due within it. */
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** `vi.waitFor` with room for a busy tree and a loaded machine. */
const WAIT = { timeout: 10_000 } as const;

describe("FluentWidget: a returning Fluent ID with an External wallet connected", () => {
  it("reports the Fluent ID, and never the wallet, from the first render to connected", async () => {
    const config = configFor(1);
    storeSession(config);
    const { contexts, latest } = mount(config);
    await vi.waitFor(() => expect(latest().status).toBe("connected"), WAIT);

    const seen = contexts.map(read);
    expect(seen.filter((render) => render.accountType === "eoa")).toEqual([]);
    expect(seen.filter((render) => render.walletConnected)).toEqual([]);
    expect([...new Set(seen.map((render) => render.status))]).toEqual([
      "restoring",
      "connecting",
      "connected",
    ]);
    expect(read(latest())).toEqual({
      status: "connected",
      accountType: "smart",
      accountAddress: SMART_ACCOUNT,
      walletConnected: false,
      walletAddress: undefined,
      walletClient: undefined,
    });
  });

  it("asks the wallet for no Sign-in challenge when the App wants an Auth token before the smart account is ready", async () => {
    const config = configFor(2);
    storeSession(config);
    const { latest } = mount(config);
    // Privy has hydrated and the smart account has not arrived.
    await pass(50);
    expect(latest().status).toBe("connecting");

    const refusal = await latest()
      .getAuthToken()
      .then(
        () => null,
        (error: unknown) => error,
      );
    await pass(100);

    expect(refusal).toBeInstanceOf(FluentAuthError);
    expect((refusal as InstanceType<typeof FluentAuthError>).code).toBe("not_connected");
    expect({ challenges: challenges(), signatures: fixture.signatures }).toEqual({
      challenges: [],
      signatures: [],
    });
  });

  it("offers the Fluent ID's Gas token on the Send page, not the wallet's native fee", async () => {
    const config = configFor(3);
    storeSession(config);
    const { latest } = mount(config);
    await vi.waitFor(() => expect(latest().status).toBe("connected"), WAIT);

    fireEvent.click(await vi.waitFor(() => screen.getByRole("button", { name: /0x092A/ }), WAIT));
    fireEvent.click(await vi.waitFor(() => screen.getByRole("button", { name: "Send" }), WAIT));
    await vi.waitFor(() => screen.getByLabelText("Send tokens"), WAIT);

    expect(screen.getByLabelText("Token the fee is paid in")).toBeTruthy();
    expect(screen.queryByText("your wallet")).toBeNull();
  });
});

describe("FluentWidget: an External wallet connected with no Fluent ID", () => {
  it("reports the wallet as the Widget account and as connected", async () => {
    privyState.signedIn = false;
    const { latest } = mount(configFor(4));
    await vi.waitFor(() => expect(latest().status).toBe("connected"), WAIT);
    await pass(300);

    expect(read(latest())).toMatchObject({
      status: "connected",
      accountType: "eoa",
      accountAddress: EXTERNAL_WALLET,
      walletConnected: true,
      walletAddress: EXTERNAL_WALLET,
    });
    expect(latest().wallet?.walletClient).toBeDefined();
  });
});
