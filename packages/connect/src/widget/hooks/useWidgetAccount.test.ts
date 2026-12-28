/**
 * @vitest-environment jsdom
 *
 * The widget's account model: `deriveWidgetAccount`'s readiness rules, `presentWidgetAccount`'s
 * hold through a rebuild, and when `useWidgetAccount` derives again. No fakes.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { FluentConnectButtonSlot } from "../components/FluentConnectButtonSlot";
import { formatAddress } from "../../utils/formatAddress";
import type { FluentWidgetConnectButtonRenderContext } from "../FluentWidget";
import {
  captureConnectedPresentation,
  deriveWidgetAccount,
  presentWidgetAccount,
  useWidgetAccount,
  type DeriveWidgetAccountInput,
  type PresentedWidgetAccount,
  type WidgetSmartAccountState,
} from "./useWidgetAccount";

const SMART = "0x1111111111111111111111111111111111111111" as const;
const EOA = "0x2222222222222222222222222222222222222222" as const;

const emptySmart: WidgetSmartAccountState = {
  smartAccountReady: false,
  privyReady: false,
  privyAuthenticated: false,
  embeddedWalletCount: 0,
};

function derive(overrides: Partial<DeriveWidgetAccountInput> = {}) {
  return deriveWidgetAccount({
    smartAccount: emptySmart,
    wallet: null,
    ...overrides,
  });
}

describe("deriveWidgetAccount", () => {
  it("reports disconnected when nothing is connected", () => {
    const r = derive();
    expect(r.hasConnectedAccount).toBe(false);
    expect(r.connecting).toBe(false);
    expect(r.widgetAccount.type).toBeUndefined();
    expect(r.widgetAccount.executionReady).toBe(false);
    expect(r.widgetAccount.executionStatus).toBe("disconnected");
  });

  it("marks a ready smart account as smart, with atomic batches and Gas token fees", () => {
    const r = derive({
      smartAccount: {
        ...emptySmart,
        smartAccountReady: true,
        smartAccountAddress: SMART,
        privyReady: true,
        privyAuthenticated: true,
        embeddedWalletCount: 1,
      },
    });
    expect(r.fluentAccountReady).toBe(true);
    expect(r.hasConnectedAccount).toBe(true);
    expect(r.widgetAccount.type).toBe("smart");
    expect(r.widgetAccount.capabilities).toEqual({ atomicBatch: true, erc20Gas: true });
    expect(r.widgetAccount.executionStatus).toBe("ready");
    expect(r.widgetAccount.address).toBe(SMART);
  });

  it("surfaces the connecting window while a smart account spins up", () => {
    const r = derive({
      smartAccount: { ...emptySmart, privyAuthenticated: true },
    });
    expect(r.hasConnectedAccount).toBe(false);
    expect(r.connecting).toBe(true);
  });

  it("does not report connecting once an error is set", () => {
    const r = derive({
      smartAccount: { ...emptySmart, privyAuthenticated: true, error: new Error("boom") },
    });
    expect(r.connecting).toBe(false);
    expect(r.widgetAccount.executionStatus).toBe("disconnected");
  });

  describe("status", () => {
    it("is restoring while the widget waits for Privy to settle", () => {
      const r = derive({ smartAccount: { ...emptySmart, privyReady: false } });
      // Not yet distinguishable from a signed-in user.
      expect(r.hasConnectedAccount).toBe(false);
      expect(r.status).toBe("restoring");
    });

    it("becomes disconnected once Privy settles unauthenticated", () => {
      const r = derive({ smartAccount: { ...emptySmart, privyReady: true } });
      expect(r.status).toBe("disconnected");
    });

    // A stale stored session must not pin the status to "restoring" forever.
    it("is disconnected with a stored session Privy has settled against", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true, privyAuthenticated: false },
        sessionSmartAccountAddress: SMART,
      });
      expect(r.status).toBe("disconnected");
    });

    it("is restoring while an External wallet reconnects", () => {
      const r = derive({
        wallet: { connected: false, hasWalletClient: false, reconnecting: true },
      });
      expect(r.status).toBe("restoring");
    });

    it("prefers connecting over restoring once sign-in is in flight", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyAuthenticated: true },
      });
      expect(r.connecting).toBe(true);
      expect(r.status).toBe("connecting");
    });

    // A wallet user's Privy session, the one `linkX()` makes through SIWE, has no smart account
    // coming: read as a sign-in in flight, it would hold the status at "connecting" for as long
    // as the session lives once the connector reports no wallet.
    it("is disconnected, not connecting, over a wallet user's Privy session with no wallet connected", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true, privyAuthenticated: true },
        wallet: { connected: false, hasWalletClient: false },
        walletUserPrivySession: true,
      });
      expect(r.connecting).toBe(false);
      expect(r.hasConnectedAccount).toBe(false);
      expect(r.status).toBe("disconnected");
      expect(r.widgetAccount.type).toBeUndefined();
    });

    it("is restoring, not connecting, while the wallet of that session reconnects", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true, privyAuthenticated: true },
        wallet: { connected: false, hasWalletClient: false, reconnecting: true },
        walletUserPrivySession: true,
      });
      expect(r.connecting).toBe(false);
      expect(r.status).toBe("restoring");
    });

    it("keeps the connected wallet as the EOA over its own Privy session", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true, privyAuthenticated: true },
        wallet: { connected: true, address: EOA, hasWalletClient: true },
        walletUserPrivySession: true,
      });
      expect(r.status).toBe("connected");
      expect(r.widgetAccount.type).toBe("eoa");
      expect(r.widgetAccount.address).toBe(EOA);
      expect(r.fluentAccountReady).toBe(false);
    });

    it("does not hang on restoring after an error", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: false, error: new Error("boom") },
      });
      expect(r.status).toBe("disconnected");
    });

    it("is connected for a ready smart account and for a connected EOA alike", () => {
      const smart = derive({
        smartAccount: {
          ...emptySmart,
          smartAccountReady: true,
          smartAccountAddress: SMART,
          privyReady: true,
          privyAuthenticated: true,
          embeddedWalletCount: 1,
        },
      });
      expect(smart.status).toBe("connected");

      const eoa = derive({ wallet: { connected: true, address: EOA, hasWalletClient: true } });
      expect(eoa.status).toBe("connected");
    });
  });

  it("treats a connected External wallet as executable, with no Fluent ID capabilities", () => {
    const r = derive({
      wallet: { connected: true, address: EOA, hasWalletClient: true },
    });
    expect(r.widgetAccount.type).toBe("eoa");
    expect(r.widgetAccount.executionReady).toBe(true);
    expect(r.widgetAccount.capabilities).toEqual({ atomicBatch: false, erc20Gas: false });
    expect(r.connectedAddress).toBe(EOA);
  });

  it("reports an EOA connected without a wallet client as unavailable, not ready", () => {
    const r = derive({
      wallet: { connected: true, address: EOA, hasWalletClient: false },
    });
    expect(r.widgetAccount.type).toBe("eoa");
    expect(r.widgetAccount.executionReady).toBe(false);
    expect(r.widgetAccount.executionStatus).toBe("unavailable");
  });

  it.each([undefined, "", "undefined", "0x1234"])(
    "does not expose an executable EOA without a valid address (%s)",
    (address) => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true },
        wallet: { connected: true, address, hasWalletClient: true },
      });
      expect(r.widgetAccount.connected).toBe(false);
      expect(r.widgetAccount.executionReady).toBe(false);
      expect(r.widgetAccount.address).toBeUndefined();
      expect(r.widgetAccount.type).toBeUndefined();
      expect(r.hasConnectedAccount).toBe(false);
      expect(r.status).toBe("disconnected");
    },
  );

  it("keeps EOA execution separate from a stored Fluent ID Privy has settled against", () => {
    const r = derive({
      smartAccount: { ...emptySmart, privyReady: true },
      sessionSmartAccountAddress: SMART,
      wallet: { connected: true, address: EOA, hasWalletClient: true },
    });
    expect(r.widgetAccount).toMatchObject({
      type: "eoa",
      address: EOA,
      connected: true,
      executionReady: true,
    });
    expect(r.fluentIdTakesPrecedence).toBe(false);
    expect(r.accountMenuAddress).toBe(SMART);
    expect(r.connectedAddress).toBe(SMART);
    expect(r.accountMenuIsExternalWallet).toBe(false);
  });

  describe("a stored Fluent ID beside a connected External wallet", () => {
    const wallet = { connected: true, address: EOA, hasWalletClient: true };

    it("is restoring, with no EOA account, until Privy has answered for the stored session", () => {
      const r = derive({ sessionSmartAccountAddress: SMART, wallet });
      expect(r.status).toBe("restoring");
      expect(r.hasConnectedAccount).toBe(false);
      expect(r.fluentIdTakesPrecedence).toBe(true);
      expect(r.widgetAccount).toMatchObject({
        type: undefined,
        address: SMART,
        connected: false,
        executionReady: false,
        executionStatus: "disconnected",
      });
    });

    it("is connecting, with no EOA account, while the smart account is prepared", () => {
      const r = derive({
        smartAccount: {
          ...emptySmart,
          privyReady: true,
          privyAuthenticated: true,
          embeddedWalletCount: 1,
        },
        sessionSmartAccountAddress: SMART,
        wallet,
      });
      expect(r.status).toBe("connecting");
      expect(r.fluentIdTakesPrecedence).toBe(true);
      expect(r.widgetAccount).toMatchObject({
        type: undefined,
        address: SMART,
        connected: false,
        executionReady: false,
      });
    });

    it("leaves the wallet out of the account when the smart account fails", () => {
      const r = derive({
        smartAccount: {
          ...emptySmart,
          privyReady: true,
          privyAuthenticated: true,
          embeddedWalletCount: 1,
          error: new Error("chain RPC unreachable"),
        },
        sessionSmartAccountAddress: SMART,
        wallet,
      });
      expect(r.status).toBe("disconnected");
      expect(r.fluentIdTakesPrecedence).toBe(true);
      expect(r.widgetAccount).toMatchObject({
        type: undefined,
        connected: false,
        executionReady: false,
        executionError: "chain RPC unreachable",
      });
    });

    it("makes the wallet the account over its own Privy session", () => {
      const r = derive({
        smartAccount: { ...emptySmart, privyReady: true, privyAuthenticated: true },
        sessionSmartAccountAddress: SMART,
        wallet,
        walletUserPrivySession: true,
      });
      expect(r.status).toBe("connected");
      expect(r.fluentIdTakesPrecedence).toBe(false);
      expect(r.widgetAccount).toMatchObject({ type: "eoa", address: EOA });
    });
  });

  it("keeps the External wallet as the account while a first Fluent ID login is prepared", () => {
    // No stored session yet: the person connected the wallet and is logging in to a Fluent ID,
    // so the wallet stays their account, and the drawer open, until the Fluent ID is ready.
    const r = derive({
      smartAccount: {
        ...emptySmart,
        privyReady: true,
        privyAuthenticated: true,
        embeddedWalletCount: 1,
      },
      wallet: { connected: true, address: EOA, hasWalletClient: true },
    });
    expect(r.status).toBe("connected");
    expect(r.fluentIdTakesPrecedence).toBe(false);
    expect(r.widgetAccount).toMatchObject({ type: "eoa", address: EOA, executionReady: true });
  });

  it("puts a ready smart account ahead of a connected EOA", () => {
    const r = derive({
      smartAccount: {
        ...emptySmart,
        smartAccountReady: true,
        smartAccountAddress: SMART,
        privyReady: true,
        privyAuthenticated: true,
        embeddedWalletCount: 1,
      },
      wallet: { connected: true, address: EOA, hasWalletClient: true },
    });
    expect(r.widgetAccount.type).toBe("smart");
    expect(r.fluentIdTakesPrecedence).toBe(true);
    // The Fluent ID stays the account on show: an External wallet connected on
    // the bridge page funds a deposit, it does not change who the user is.
    expect(r.accountMenuAddress).toBe(SMART);
    expect(r.connectedAddress).toBe(SMART);
    // And the avatar stays the Fluent ID's, since that is the account shown.
    expect(r.accountMenuIsExternalWallet).toBe(false);
  });

  it("keeps the menu on the Fluent ID when no External wallet is connected", () => {
    const r = derive({
      sessionSmartAccountAddress: SMART,
      smartAccount: {
        ...emptySmart,
        smartAccountReady: true,
        smartAccountAddress: SMART,
        privyReady: true,
        privyAuthenticated: true,
        embeddedWalletCount: 1,
      },
    });

    expect(r.accountMenuAddress).toBe(SMART);
    expect(r.accountMenuIsExternalWallet).toBe(false);
  });

  it("stays on the External wallet even while it cannot execute", () => {
    // `hasWalletClient: false` is the window right after connecting, when the header already
    // shows that wallet: keyed off execution readiness, the Account avatar would still be the
    // Fluent ID's X picture.
    const r = derive({
      smartAccount: { ...emptySmart, privyReady: true },
      wallet: { connected: true, address: EOA, hasWalletClient: false },
    });

    expect(r.accountMenuAddress).toBe(EOA);
    expect(r.accountMenuIsExternalWallet).toBe(true);
  });
});

describe("deriveWidgetAccount with the session key opt-in", () => {
  const APP = "0x3333333333333333333333333333333333333333" as const;

  it("marks a restored App account ready to execute", () => {
    const { widgetAccount } = derive({ sessionKeyAccount: { restored: true, address: APP } });
    expect(widgetAccount).toMatchObject({
      connected: true,
      type: "smart",
      address: APP,
      executionReady: true,
      executionStatus: "ready",
    });
  });

  it("is not ready while the App's session is still being read", () => {
    const { widgetAccount } = derive({ sessionKeyAccount: { restored: false } });
    expect(widgetAccount.executionReady).toBe(false);
  });

  it("connects the App account but is not ready while it cannot open a consent", () => {
    const { widgetAccount } = derive({
      sessionKeyAccount: { restored: true, address: APP, consentUnavailable: true },
    });
    expect(widgetAccount).toMatchObject({
      connected: true,
      address: APP,
      executionReady: false,
      executionStatus: "unavailable",
    });
  });
});

/**
 * The three renders a Fluent ID passes through when applying a
 * stored `quickSign: false` changes the `PrivyProvider` key: ready, the rebuilt
 * subtree's empty kernels, ready again.
 */
const READY_SMART: WidgetSmartAccountState = {
  smartAccountReady: true,
  smartAccountAddress: SMART,
  privyReady: true,
  privyAuthenticated: true,
  embeddedWalletCount: 1,
};
const REBUILDING_SMART: WidgetSmartAccountState = {
  ...READY_SMART,
  smartAccountReady: false,
  smartAccountAddress: undefined,
};
const SESSION = { sessionUserId: "did:privy:abc", sessionSmartAccountAddress: SMART };
/** The same session, as the derivation takes it. */
const DERIVED_SESSION = { sessionSmartAccountAddress: SMART };

/**
 * What `FluentWidgetContent` hands the connect button, taken from the real slot
 * rather than restated here. The slot holds no state and calls no hook, so
 * calling it is just reading the context it builds.
 */
function buttonContext(account: PresentedWidgetAccount) {
  let seen: FluentWidgetConnectButtonRenderContext | null = null;
  FluentConnectButtonSlot({
    hasConnectedAccount: account.hasConnectedAccount,
    connecting: account.connecting,
    externalWalletConnected: account.walletConnected,
    connectedAddress: account.connectedAddress,
    fluentAccountAddress: account.fluentAccountAddress,
    onTopConnectClick: () => {},
    openConnect: () => {},
    openAccount: () => {},
    connectButton: "inline",
    renderConnectButton: (context) => {
      seen = context;
      return null;
    },
  });
  if (!seen) throw new Error("the slot did not build a connect button context");
  return seen as FluentWidgetConnectButtonRenderContext;
}

describe("presentWidgetAccount", () => {
  it("hands the raw account through when no rebuild is in flight", () => {
    const derived = derive({ smartAccount: REBUILDING_SMART, ...DERIVED_SESSION });
    const account = presentWidgetAccount({
      derived,
      walletConnected: false,
      rebuilding: null,
      ...SESSION,
    });

    // With no rebuild in flight the derived account passes through as it is: a disabled
    // "Connecting…" button and a drawer with nothing in it.
    expect(account.status).toBe("connecting");
    expect(account.hasConnectedAccount).toBe(false);
    expect(buttonContext(account)).toMatchObject({ connected: false, pending: true });
  });

  it("keeps the button, the drawer and the status through a Quick sign rebuild", () => {
    const connected = derive({ smartAccount: READY_SMART, ...DERIVED_SESSION });
    const snapshot = captureConnectedPresentation({
      derived: connected,
      walletConnected: false,
      ...SESSION,
    });

    const derived = derive({ smartAccount: REBUILDING_SMART, ...DERIVED_SESSION });
    const account = presentWidgetAccount({
      derived,
      walletConnected: false,
      rebuilding: snapshot,
      ...SESSION,
    });

    // The host's render context, the drawer's gate for both its open state and
    // its content, and the button.
    expect(account.status).toBe("connected");
    expect(account.hasConnectedAccount).toBe(true);
    expect(account.connecting).toBe(false);
    expect(account.accountMenuAddress).toBe(SMART);
    expect(buttonContext(account)).toMatchObject({
      connected: true,
      pending: false,
      addressLabel: formatAddress(SMART),
    });

    // Presentation only: nothing may execute against an account that is not
    // back yet, so the execution side still reports the rebuild.
    expect(account.fluentAccountReady).toBe(false);
    expect(account.widgetAccount.executionReady).toBe(false);
  });

  it("keeps an External wallet's account through the rebuild it also causes", () => {
    const connected = derive({
      wallet: { connected: true, address: EOA, hasWalletClient: true },
    });
    const snapshot = captureConnectedPresentation({ derived: connected, walletConnected: true });

    // wagmi reconnects the wallet from storage under the rebuilt provider.
    const derived = derive({
      wallet: { connected: false, hasWalletClient: false, reconnecting: true },
    });
    const account = presentWidgetAccount({
      derived,
      walletConnected: false,
      rebuilding: snapshot,
    });

    expect(derived.status).toBe("restoring");
    expect(account.status).toBe("connected");
    expect(account.walletConnected).toBe(true);
    expect(buttonContext(account)).toMatchObject({
      connected: true,
      pending: false,
      addressLabel: formatAddress(EOA),
    });
  });

  it("lets go when the person signs out while the subtree is being rebuilt", () => {
    const connected = derive({ smartAccount: READY_SMART, ...DERIVED_SESSION });
    const snapshot = captureConnectedPresentation({
      derived: connected,
      walletConnected: false,
      ...SESSION,
    });

    // Disconnecting clears the session first; Privy's logout only settles later,
    // so the derivation still reports `connecting` for a moment.
    const derived = derive({ smartAccount: REBUILDING_SMART });
    const account = presentWidgetAccount({
      derived,
      walletConnected: false,
      rebuilding: snapshot,
    });

    expect(account.hasConnectedAccount).toBe(false);
    expect(buttonContext(account)).toMatchObject({ connected: false, addressLabel: undefined });
  });

  it("lets go when the rebuilt smart account fails", () => {
    const connected = derive({ smartAccount: READY_SMART, ...DERIVED_SESSION });
    const snapshot = captureConnectedPresentation({
      derived: connected,
      walletConnected: false,
      ...SESSION,
    });

    const derived = derive({ smartAccount: REBUILDING_SMART, ...DERIVED_SESSION });
    const account = presentWidgetAccount({
      derived,
      walletConnected: false,
      rebuilding: snapshot,
      ...SESSION,
      failed: true,
    });

    expect(account.hasConnectedAccount).toBe(false);
    expect(account.status).toBe("connecting");
  });
});

describe("useWidgetAccount", () => {
  afterEach(cleanup);

  const readySmart: WidgetSmartAccountState = {
    smartAccountReady: true,
    smartAccountAddress: SMART,
    error: null,
    privyReady: true,
    privyAuthenticated: true,
    embeddedWalletCount: 1,
  };
  const wallet = { connected: true, address: EOA, hasWalletClient: true, reconnecting: false };
  const base: DeriveWidgetAccountInput = {
    smartAccount: readySmart,
    wallet,
    sessionSmartAccountAddress: SMART,
    walletUserPrivySession: false,
  };

  function renderAccount() {
    return renderHook((input: DeriveWidgetAccountInput) => useWidgetAccount(input), {
      initialProps: base,
      wrapper: StrictMode,
    });
  }

  it("keeps the derived account through new input objects with the same fields and an unrelated render", () => {
    const { result, rerender } = renderAccount();
    const first = result.current;
    expect(first).toEqual(deriveWidgetAccount(base));

    rerender(base);
    expect(result.current).toBe(first);

    rerender({ ...base, smartAccount: { ...readySmart }, wallet: { ...wallet } });
    expect(result.current).toBe(first);
  });

  const changes: Array<[string, DeriveWidgetAccountInput]> = [
    ["smartAccountReady", { ...base, smartAccount: { ...readySmart, smartAccountReady: false } }],
    ["smartAccountAddress", { ...base, smartAccount: { ...readySmart, smartAccountAddress: EOA } }],
    ["error", { ...base, smartAccount: { ...readySmart, error: new Error("kernel failed") } }],
    ["privyReady", { ...base, smartAccount: { ...readySmart, privyReady: false } }],
    ["privyAuthenticated", { ...base, smartAccount: { ...readySmart, privyAuthenticated: false } }],
    ["embeddedWalletCount", { ...base, smartAccount: { ...readySmart, embeddedWalletCount: 0 } }],
    ["the wallet's connected", { ...base, wallet: { ...wallet, connected: false } }],
    [
      "the wallet's address",
      { ...base, wallet: { ...wallet, address: "0x3333333333333333333333333333333333333333" } },
    ],
    ["the wallet's hasWalletClient", { ...base, wallet: { ...wallet, hasWalletClient: false } }],
    ["the wallet's reconnecting", { ...base, wallet: { ...wallet, reconnecting: true } }],
    ["sessionSmartAccountAddress", { ...base, sessionSmartAccountAddress: EOA }],
    ["walletUserPrivySession", { ...base, walletUserPrivySession: true }],
  ];

  it.each(changes)("derives again once when %s changes", (_field, changed) => {
    const { result, rerender } = renderAccount();
    const first = result.current;

    rerender(changed);
    const second = result.current;
    expect(second).not.toBe(first);
    expect(second).toEqual(deriveWidgetAccount(changed));

    rerender({ ...changed });
    expect(result.current).toBe(second);
  });
});
