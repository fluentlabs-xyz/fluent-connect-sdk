/**
 * @vitest-environment jsdom
 *
 * A pending Direct login that does not reach a Widget session in 30 000 ms: what the connect
 * dialog shows, what its "Try again" starts, and which `connect_login_failed` the widget sends,
 * for a smart account build that is slow or fails, a Signer that has not loaded and an identity
 * token that is missing. Each case returns from X's OAuth with the dialog's two marks in
 * `sessionStorage`, so the dialog is open on its "Preparing your account." screen.
 *
 * Fakes (`test/fakes/fluentId.ts` says how each answers):
 * - `@privy-io/react-auth@2.25.0`: the fake's signed-in user with its Signer among the linked
 *   accounts, `useWallets()` listing no Signer on demand and `useIdentityToken()` holding no
 *   token on demand;
 * - `@zerodev/sdk@5.5.10` `createKernelAccount` and `@zerodev/ecdsa-validator@5.4.9`
 *   `signerToEcdsaValidator`: the smart account at `SMART_ACCOUNT`, answered when the case lets it;
 * - `@reown/appkit/react@1.8.20` `createAppKit` and `useAppKit`, the modal only;
 * - `posthog-js@1.416.0` `init`, whose client records every `capture`;
 * - `fetch`: the fake's chain, bundler, paymaster and service.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SMART_ACCOUNT, boundary, resetBoundary, stubNetwork } from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import { inlineOAuthKey } from "../utils/inlineOAuth";
import type { FluentWidgetRenderContext } from "./FluentWidget";
import { resetAuthTokenSessions } from "./hooks/useAuthToken";

/** What the Privy overrides below read; shared with the module factory. */
const privy = vi.hoisted(() => ({ signerListed: true, identityToken: true }));
const analytics = vi.hoisted(() => ({ capture: vi.fn() }));

vi.mock("posthog-js", () => ({ default: { init: () => ({ capture: analytics.capture }) } }));
vi.mock("@privy-io/react-auth", async () => {
  const fakes = await import("../../test/fakes/fluentId");
  const base = fakes.privyModule();
  const usePrivy = base.usePrivy as () => { user: unknown };
  const useWallets = base.useWallets as () => unknown;
  const useIdentityToken = base.useIdentityToken as () => unknown;
  // Built once, so they keep their identity across renders, as Privy's objects do.
  const noSigner = { ready: true, wallets: [] };
  const noToken = { identityToken: null };
  // The Signer is among the linked accounts, so the dialog waits for it and creates none.
  const user = {
    id: fakes.PRIVY_USER,
    linkedAccounts: [
      { type: "twitter_oauth", subject: "x-user" },
      { type: "wallet", walletClientType: "privy", chainType: "ethereum", address: fakes.SIGNER },
    ],
  };
  return {
    ...base,
    usePrivy: () => {
      const live = usePrivy();
      return live.user ? { ...live, user } : live;
    },
    useWallets: () => {
      const live = useWallets();
      return privy.signerListed ? live : noSigner;
    },
    useIdentityToken: () => {
      const live = useIdentityToken();
      return privy.identityToken ? live : noToken;
    },
  };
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
const { resetFluentAnalytics } = await import("../core/analytics");

/** Analytics on, so `track` reaches the `posthog-js` fake. */
const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
};
const DIRECT_LOGIN_INTENT_KEY = "fluent:widget:direct-login-intent:v1";
const BUILD_TIMEOUT = "Fluent did not answer in time. Check your connection and try again.";
const NOT_LOADED = "Your Fluent account did not load. Reload the page and sign in again.";

let host: FluentWidgetRenderContext | undefined;

function element() {
  return (
    <FluentWidget
      config={CONFIG}
      renderHome={(context) => {
        host = context;
        return null;
      }}
    />
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The `reason` of every `connect_login_failed` the widget sent, in order. */
function failureReasons(): unknown[] {
  return analytics.capture.mock.calls
    .filter(([name]) => name === "connect_login_failed")
    .map(([, properties]) => (properties as { reason?: unknown }).reason);
}

function completions(): number {
  return analytics.capture.mock.calls.filter(([name]) => name === "connect_login_completed").length;
}

/** A `createKernelAccount` wait the case ends itself. */
function derivation() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const wait = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { wait, finish, fail };
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(privy, { signerListed: true, identityToken: true });
  resetBoundary();
  resetAuthTokenSessions();
  resetFluentAnalytics();
  analytics.capture.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubNetwork();
  window.sessionStorage.setItem(
    inlineOAuthKey,
    JSON.stringify({ started: Date.now(), provider: "twitter" }),
  );
  window.sessionStorage.setItem(DIRECT_LOGIN_INTENT_KEY, "1");
  host = undefined;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("a pending Direct login whose build does not finish in 30 000 ms", () => {
  it("shows the timeout message in the dialog, sends account_build_timeout once and starts no build of its own", async () => {
    boundary.accountDerivations = [derivation().wait];
    render(element());

    await advance(29_900);
    expect(screen.queryByText(BUILD_TIMEOUT)).toBeNull();
    expect(failureReasons()).toEqual([]);

    await advance(200);
    expect(screen.getByText(BUILD_TIMEOUT)).toBeTruthy();
    expect(failureReasons()).toEqual(["account_build_timeout"]);

    // The toast has gone by now; the failure stands, and so does its "Try again".
    await advance(60_000);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(failureReasons()).toEqual(["account_build_timeout"]);
    expect(boundary.accountDerivationCalls).toBe(1);
    expect(host?.widget.account.connected).toBe(false);
  });

  it("starts a new build when Try again is pressed, and shows the message again 30 000 ms later", async () => {
    boundary.accountDerivations = [derivation().wait, derivation().wait];
    render(element());
    await advance(30_100);
    expect(boundary.accountDerivationCalls).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await advance(100);
    expect(boundary.accountDerivationCalls).toBe(2);
    expect(screen.queryByText(BUILD_TIMEOUT)).toBeNull();

    await advance(30_000);
    expect(screen.getByText(BUILD_TIMEOUT)).toBeTruthy();
    expect(failureReasons()).toEqual(["account_build_timeout", "account_build_timeout"]);
    expect(boundary.accountDerivationCalls).toBe(2);
  });

  it("completes the sign-in when the build Try again started finishes", async () => {
    boundary.accountDerivations = [derivation().wait];
    render(element());
    await advance(30_100);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await advance(100);

    expect(host?.widget.account.address).toBe(SMART_ACCOUNT);
    expect(completions()).toBe(1);
    expect(screen.queryByText(BUILD_TIMEOUT)).toBeNull();
  });
});

describe("a build that finishes past its deadline while the build Try again started is pending", () => {
  it("completes the sign-in at once, and the later failure of the newer build shows no error", async () => {
    const first = derivation();
    const second = derivation();
    boundary.accountDerivations = [first.wait, second.wait];
    render(element());
    await advance(30_100);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await advance(1_000);
    expect(completions()).toBe(0);

    first.finish();
    await advance(100);
    expect(host?.widget.account.address).toBe(SMART_ACCOUNT);
    expect(completions()).toBe(1);

    second.fail(new Error("the chain refused the account's read"));
    await advance(30_000);
    expect(host?.widget.account.executionReady).toBe(true);
    expect(failureReasons()).toEqual(["account_build_timeout"]);
    expect(screen.queryByText("the chain refused the account's read")).toBeNull();
  });
});

describe("a pending Direct login whose build throws its own error", () => {
  it("shows that error, sends direct_auth_failed once and starts no build of its own", async () => {
    const failing = derivation();
    boundary.accountDerivations = [failing.wait];
    render(element());
    await advance(1_000);

    failing.fail(new Error("the chain refused the account's read"));
    await advance(5_000);

    expect(screen.getByText("the chain refused the account's read")).toBeTruthy();
    expect(failureReasons()).toEqual(["direct_auth_failed"]);
    expect(boundary.accountDerivationCalls).toBe(1);
  });
});

describe("a pending Direct login whose Signer has not loaded 30 000 ms after authentication", () => {
  it("shows the did-not-load message and sends signer_wait_timeout once", async () => {
    privy.signerListed = false;
    render(element());

    await advance(29_900);
    expect(screen.queryByText(NOT_LOADED)).toBeNull();

    await advance(200);
    expect(screen.getByText(NOT_LOADED)).toBeTruthy();
    expect(failureReasons()).toEqual(["signer_wait_timeout"]);
    expect(boundary.accountDerivationCalls).toBe(0);

    await advance(60_000);
    expect(failureReasons()).toEqual(["signer_wait_timeout"]);
  });

  it("completes the sign-in and sends connect_login_completed when the Signer loads after the message", async () => {
    privy.signerListed = false;
    const view = render(element());
    await advance(30_100);
    expect(screen.getByText(NOT_LOADED)).toBeTruthy();

    privy.signerListed = true;
    await act(async () => {
      view.rerender(element());
    });
    await advance(100);

    expect(host?.widget.account.address).toBe(SMART_ACCOUNT);
    expect(completions()).toBe(1);
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });

  it("waits another 30 000 ms after Try again before it shows the message again", async () => {
    privy.signerListed = false;
    render(element());
    await advance(30_100);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await advance(29_800);
    expect(screen.queryByText(NOT_LOADED)).toBeNull();

    await advance(300);
    expect(screen.getByText(NOT_LOADED)).toBeTruthy();
    expect(failureReasons()).toEqual(["signer_wait_timeout", "signer_wait_timeout"]);
  });
});

describe("a pending Direct login whose identity token is missing 30 000 ms after authentication", () => {
  it("shows the did-not-load message and sends identity_wait_timeout", async () => {
    privy.identityToken = false;
    render(element());

    await advance(30_100);

    expect(screen.getByText(NOT_LOADED)).toBeTruthy();
    expect(failureReasons()).toEqual(["identity_wait_timeout"]);
    expect(completions()).toBe(0);
  });
});

describe("a Direct login whose build finishes within 30 000 ms", () => {
  it("sends connect_login_completed and no connect_login_failed", async () => {
    const slow = derivation();
    boundary.accountDerivations = [slow.wait];
    render(element());
    await advance(29_000);
    expect(completions()).toBe(0);

    slow.finish();
    await advance(100);

    expect(completions()).toBe(1);
    expect(host?.widget.account.address).toBe(SMART_ACCOUNT);
    await advance(60_000);
    expect(failureReasons()).toEqual([]);
    expect(screen.queryByText(BUILD_TIMEOUT)).toBeNull();
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });
});
