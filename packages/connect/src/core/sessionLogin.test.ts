/**
 * @vitest-environment jsdom
 *
 * Reading a Wallet login callback: a callback that answers this tab's login attempt after the
 * attempt's time ran out is told apart from a page that holds no callback of this tab, and is
 * consumed all the same; a callback of another attempt, another App or no attempt at all is left
 * as it is.
 *
 * Fakes, at the boundaries only: jsdom's `sessionStorage`, `history` and `crypto` are the
 * browser's, and `Date.now()` is moved with Vitest's fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  consumeWalletLoginCallback,
  FLUENT_WALLET_LOGIN_ATTEMPT_KEY,
  FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS,
  prepareWalletLogin,
} from "./sessionLogin";

const APP_ID = "app_8908941315934a06b738c6804ce26132";
const REDIRECT_URI = `${window.location.origin}/`;
const WALLET_LOGIN_URL = "https://wallet.example/login";

/** Starts an attempt for the App and returns the page to the callback with `state`. */
async function returnFromWallet(state?: string) {
  const { url } = await prepareWalletLogin({
    appId: APP_ID,
    method: "email",
    redirectUri: REDIRECT_URI,
    walletLoginUrl: WALLET_LOGIN_URL,
    sessionEnd: null,
  });
  const attemptState = new URL(url).searchParams.get("state") ?? "";
  window.history.replaceState(null, "", `/?code=wallet-code&state=${state ?? attemptState}&tab=1`);
  return attemptState;
}

describe("consumeWalletLoginCallback", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it("reports an expired callback of this tab's attempt and consumes it", async () => {
    await returnFromWallet();
    vi.advanceTimersByTime(FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS + 1);

    expect(consumeWalletLoginCallback({ appId: APP_ID, redirectUri: REDIRECT_URI })).toBe(
      "expired",
    );
    expect(sessionStorage.getItem(FLUENT_WALLET_LOGIN_ATTEMPT_KEY)).toBeNull();
    expect(window.location.search).toBe("?tab=1");
  });

  it("returns the code of this tab's attempt within its time", async () => {
    const state = await returnFromWallet();
    vi.advanceTimersByTime(FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS);

    expect(consumeWalletLoginCallback({ appId: APP_ID, redirectUri: REDIRECT_URI })).toEqual(
      expect.objectContaining({ code: "wallet-code", attemptId: state }),
    );
  });

  it.each([
    ["another state", () => returnFromWallet("not-the-state"), APP_ID],
    ["another App", () => returnFromWallet(), "app_other"],
    [
      "no attempt",
      async () => window.history.replaceState(null, "", "/?code=wallet-code&state=any"),
      APP_ID,
    ],
  ])("leaves a callback with %s unread, also once the time ran out", async (_, open, appId) => {
    await open();
    vi.advanceTimersByTime(FLUENT_WALLET_LOGIN_ATTEMPT_TTL_MS + 1);
    const search = window.location.search;

    expect(consumeWalletLoginCallback({ appId, redirectUri: REDIRECT_URI })).toBeNull();
    expect(window.location.search).toBe(search);
  });
});
