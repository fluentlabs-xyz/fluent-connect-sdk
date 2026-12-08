/**
 * @vitest-environment jsdom
 *
 * The widget, end to end: which Signer the Private key page exports and names in the Recovery
 * data, and when the Settings screen's Export private key row is offered.
 *
 * Fakes:
 * - Privy, as `@privy-io/react-auth@2.25.0` answers for a signed-in Fluent ID, with the linked
 *   accounts a case gives its user and `exportWallet` recorded;
 * - the wallet hook and provider of `./reownAppKit`, with no External wallet;
 * - the smart account `useFluentZeroDevAccount` reports, in place of `@zerodev/sdk@5.5.10`;
 * - `fetch`, which answers every request with a JSON-RPC `0x0`.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluentWidgetConfig } from "../core/config";

// The whole widget mounts per case, as in the other end-to-end widget tests.
vi.setConfig({ testTimeout: 30_000 });

const SMART_ACCOUNT = "0x092AE7564C6611a114C20C6df766B5B35A52334A" as const;
const SIGNER = "0x1111111111111111111111111111111111111111" as const;
const OTHER_WALLET = "0x3333333333333333333333333333333333333333" as const;

/** Shared with the module factories below, which run before this file's body. */
const fixture = vi.hoisted(() => ({
  /** The signed-in user; replaced per case, and kept by reference across renders as Privy's is. */
  user: { id: "did:privy:test", linkedAccounts: [] as Array<Record<string, unknown>> },
  /** Every argument `exportWallet` was called with, in order. */
  exports: [] as unknown[],
}));

vi.mock("@privy-io/react-auth", () => ({
  PrivyProvider: ({ children }: { children: unknown }) => children,
  usePrivy: () => ({
    ready: true,
    authenticated: true,
    user: fixture.user,
    getAccessToken: async () => "privy-access-token",
    login: () => {},
    logout: async () => {},
    // As Privy's: resolves once the person closes the export dialog.
    exportWallet: async (options: unknown) => {
      fixture.exports.push(options);
    },
  }),
  useIdentityToken: () => ({ identityToken: "privy-identity-token" }),
  useUser: () => ({ refreshUser: async () => {} }),
  // The widget calls these hooks on every render; no case here uses them.
  useLinkAccount: () => ({ linkTwitter: vi.fn() }),
  useLinkWithPasskey: () => ({ linkWithPasskey: vi.fn() }),
  useWallets: () => ({
    ready: true,
    wallets: [{ address: SIGNER, walletClientType: "privy", chainType: "ethereum" }],
  }),
  useModalStatus: () => ({ isOpen: false }),
  useCreateWallet: () => ({ createWallet: vi.fn() }),
  useLoginWithSiwe: () => ({ generateSiweMessage: vi.fn(), loginWithSiwe: vi.fn() }),
  useLoginWithEmail: () => ({ sendCode: vi.fn(), loginWithCode: vi.fn() }),
  useLoginWithOAuth: () => ({ initOAuth: vi.fn(), state: { status: "initial" } }),
  useLoginWithPasskey: () => ({ loginWithPasskey: vi.fn() }),
  Captcha: () => null,
  useSignMessage: () => ({ signMessage: async () => ({ signature: "0x" }) }),
  useSignTypedData: () => ({ signTypedData: async () => ({ signature: "0x" }) }),
}));

vi.mock("./reownAppKit", () => ({
  REOWN_PROJECT_ID: "",
  reownConfigured: false,
  ReownProvider: ({ children }: { children: unknown }) => children,
  useReownWallet: () => ({
    configured: false,
    connected: false,
    reconnecting: false,
    open: () => {},
    disconnect: () => {},
    switchChain: async () => {},
  }),
}));

vi.mock("./zerodevSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./zerodevSession")>()),
  // A Fluent ID that is already there, in the fields `deriveWidgetAccount` reads to call the
  // account ready.
  useFluentZeroDevAccount: () => ({
    smartAccountReady: true,
    smartAccountAddress: SMART_ACCOUNT,
    signerAddress: SIGNER,
    error: null,
    privyReady: true,
    privyAuthenticated: true,
    embeddedWalletCount: 1,
    kernel: null,
    refresh: async () => {},
    sendCalls: async () => "0x",
    ensureExecutionReady: async () => {},
  }),
}));

const { FluentWidget } = await import("./FluentWidget");

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
  disableAnalytics: true,
};

/** A wallet Privy holds for the user, as `user.linkedAccounts` lists it. */
const privyWallet = (address: string) => ({
  type: "wallet",
  address,
  walletClientType: "privy",
  chainType: "ethereum",
});

function signInWith(linkedAccounts: Array<Record<string, unknown>>) {
  fixture.user = { id: "did:privy:test", linkedAccounts };
}

/** The drawer, the account menu, then Settings: the way a person reaches it. */
async function openSettingsScreen() {
  fireEvent.click(await waitFor(() => screen.getByRole("button", { name: /0x092A/ })));
  fireEvent.click(await waitFor(() => screen.getByLabelText("Account actions")));
  const settings = await waitFor(() => screen.getByRole("option", { name: "Settings" }));
  fireEvent.pointerDown(settings, { pointerType: "mouse", button: 0 });
  fireEvent.pointerUp(settings, { pointerType: "mouse", button: 0 });
  fireEvent.click(settings);
  await waitFor(() => expect(screen.getByText("Preferences")).toBeTruthy());
}

beforeEach(() => {
  fixture.exports = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("FluentWidget: Export private key in Settings", () => {
  it("asks Privy to export the Fluent ID's Signer, and no other wallet of the user", async () => {
    signInWith([privyWallet(OTHER_WALLET), privyWallet(SIGNER)]);
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();

    fireEvent.click(screen.getByText("Export private key"));
    await waitFor(() => expect(screen.getByText("Private key")).toBeTruthy());
    expect(fixture.exports).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /i understand and want to see/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(fixture.exports).toHaveLength(1));
    expect(fixture.exports[0]).toEqual({ address: SIGNER });
    // Back on Settings, where a refusal would be reported.
    await waitFor(() => expect(screen.getByText("Preferences")).toBeTruthy());
  });

  it("saves Recovery data naming the Fluent ID, its Signer and the widget's chain", async () => {
    const saved: Blob[] = [];
    // jsdom 30 has neither; set on `URL` itself and left there, because the page revokes the
    // URL a second after the save, when this case is over.
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    // jsdom navigates on an anchor's click; the page saves through one.
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    signInWith([privyWallet(SIGNER)]);
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();
    fireEvent.click(screen.getByText("Export private key"));

    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Recovery data" })));

    expect(saved).toHaveLength(1);
    expect(JSON.parse((await saved[0]?.text()) ?? "")).toMatchObject({
      format: "fluent-aa-recovery",
      chainId: 20994,
      account: SMART_ACCOUNT,
      owner: SIGNER,
    });
    click.mockRestore();
  });

  it("offers no export when the Signer is not a wallet Privy holds for the user", async () => {
    signInWith([privyWallet(OTHER_WALLET)]);
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();

    expect(screen.queryByText("Export private key")).toBeNull();
  });
});
