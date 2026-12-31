/**
 * @vitest-environment jsdom
 *
 * The protocol of the wallet's consent and Review windows, from the App's side: the window is
 * opened before the call that opens it returns, so a click's user activation still holds; the
 * wallet's version-1 `ready` is answered with one `consent_request` or `review_request` sent to the
 * exact wallet origin; a result counts only from the window this request opened and the wallet
 * origin; and the request settles once, removing every listener and timer it added.
 *
 * Fakes, at the browser boundary only: `window.open` answers a stand-in for the opened window
 * (its `postMessage`, `close` and `closed`, which is all a cross-origin window exposes), or
 * `null` as a popup blocker does; messages are `MessageEvent`s dispatched on `window` with the
 * `origin` and `source` the browser would set. Time is Vitest's fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as consent from "./sessionConsentWindow";

type Outcome = Awaited<ReturnType<typeof consent.openSessionConsent>["outcome"]>;

const WALLET = "https://wallet.fixture.test";
const HOSTILE = "https://hostile.fixture.test";
const X = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const Y = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const REQUEST = {
  app_id: "app_8908941315934a06b738c6804ce26132",
  chain_id: 20994,
  account: ACCOUNT,
  session_pubkey: { x: X, y: Y },
};
const GRANT = { app_id: REQUEST.app_id, permission_id: "0xd41134e3" };
const READY = { v: 1, type: "ready" };
const GRANTED = { v: 1, type: "granted", grant: GRANT };
const REFUSED = { v: 1, type: "refused", code: 4001 };

/** What a cross-origin window exposes to its opener, recording what the App does with it. */
class FakeWindow {
  closed = false;
  closeCalls = 0;
  posted: Array<{ message: unknown; targetOrigin: unknown }> = [];
  postMessage(message: unknown, targetOrigin: unknown) {
    this.posted.push({ message, targetOrigin });
  }
  close() {
    this.closeCalls += 1;
    this.closed = true;
  }
}

let opened: FakeWindow[];
let openCalls: unknown[][];
let blockNext: boolean;
let messageListeners: number;

function deliver(source: unknown, origin: string, data: unknown) {
  window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));
}

/** Opens a consent request and records when it settles. */
function start(timeoutMs?: number, accept?: () => Promise<boolean>) {
  const request = consent.openSessionConsent({
    walletOrigin: WALLET,
    request: REQUEST,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(accept ? { accept } : {}),
  });
  const state: { settled: Outcome | undefined; count: number } = { settled: undefined, count: 0 };
  void request.outcome.then((outcome) => {
    state.count += 1;
    state.settled = outcome;
  });
  return { request, state, window: opened.at(-1) };
}

/** Runs every timer due within `ms` and the promise jobs they queue. */
async function elapse(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  opened = [];
  openCalls = [];
  blockNext = false;
  messageListeners = 0;
  vi.spyOn(window, "open").mockImplementation((...args: unknown[]) => {
    openCalls.push(args);
    if (blockNext) return null;
    const popup = new FakeWindow();
    opened.push(popup);
    return popup as unknown as Window;
  });
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (type === "message") messageListeners += 1;
    add(type, listener, options);
  });
  vi.spyOn(window, "removeEventListener").mockImplementation((type, listener, options) => {
    if (type === "message") messageListeners -= 1;
    remove(type, listener, options);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Asserts the request left nothing behind: no message listener and no pending timer. */
function expectCleanedUp() {
  expect(messageListeners).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
}

describe("openSessionConsent opening the window", () => {
  it("calls window.open for the wallet's /consent before it returns", () => {
    consent.openSessionConsent({ walletOrigin: WALLET, request: REQUEST });
    expect(openCalls).toHaveLength(1);
    const url = new URL(String(openCalls[0]?.[0]));
    expect(url.origin).toBe(WALLET);
    expect(url.pathname).toBe("/consent");
  });

  it("puts no public key coordinate and no account in the window's URL", () => {
    consent.openSessionConsent({ walletOrigin: WALLET, request: REQUEST });
    const url = String(openCalls[0]?.[0]).toLowerCase();
    for (const secret of [X.slice(2), Y.slice(2), ACCOUNT.slice(2).toLowerCase()]) {
      expect(url).not.toContain(secret);
    }
  });

  it("never navigates the App's page", async () => {
    const before = window.location.href;
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    deliver(popup, WALLET, REFUSED);
    await elapse(0);
    expect(state.settled).toBeDefined();
    expect(window.location.href).toBe(before);
  });
});

describe("openSessionConsent binding the request to the opened window", () => {
  it("answers a version-1 ready from the opened window and the wallet origin with one consent_request to that exact origin", () => {
    const { window: popup } = start();
    deliver(popup, WALLET, READY);
    expect(popup?.posted).toEqual([
      { message: { v: 1, type: "consent_request", ...REQUEST }, targetOrigin: WALLET },
    ]);
  });

  it("opens before a pending request resolves and sends it once, after the ready, taking no result before it", async () => {
    let resolve: (value: typeof REQUEST) => void = () => {};
    const pending = new Promise<typeof REQUEST>((done) => {
      resolve = done;
    });
    const request = consent.openSessionConsent({ walletOrigin: WALLET, request: pending });
    let settled: Outcome | undefined;
    void request.outcome.then((outcome) => {
      settled = outcome;
    });
    expect(window.open).toHaveBeenCalledTimes(1);
    const popup = opened.at(-1);
    deliver(popup, WALLET, READY);
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(popup?.posted).toEqual([]);
    expect(settled, "a result before the consent_request is stale").toBeUndefined();
    resolve(REQUEST);
    await elapse(0);
    // A second ready asks for nothing more.
    deliver(popup, WALLET, READY);
    expect(popup?.posted).toEqual([
      { message: { v: 1, type: "consent_request", ...REQUEST }, targetOrigin: WALLET },
    ]);
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(settled).toEqual({ kind: "granted", grant: GRANT });
  });

  it("raises no unhandled rejection for a pending request that rejects before a ready, its window blocked", async () => {
    blockNext = true;
    const failed = Promise.reject(new Error("the key could not be kept"));
    // The caller handles the rejection of its own promise, as the widget does.
    failed.catch(() => {});
    const request = consent.openSessionConsent({ walletOrigin: WALLET, request: failed });
    expect(await request.outcome).toEqual({ kind: "failed", reason: "window_blocked" });
    await elapse(0);
  });

  it("sends nothing for a pending request that rejects, and settles once invalidated", async () => {
    let reject: (reason: unknown) => void = () => {};
    const pending = new Promise<typeof REQUEST>((_, fail) => {
      reject = fail;
    });
    const request = consent.openSessionConsent({ walletOrigin: WALLET, request: pending });
    const popup = opened.at(-1);
    deliver(popup, WALLET, READY);
    reject(new Error("no key"));
    await elapse(0);
    expect(popup?.posted).toEqual([]);
    request.invalidate();
    expect(await request.outcome).toEqual({ kind: "failed", reason: "invalidated" });
    expect(popup?.closed).toBe(true);
  });

  it("answers nothing to a ready from another origin, another window or another version", () => {
    const { window: popup } = start();
    const other = new FakeWindow();
    deliver(popup, HOSTILE, READY);
    deliver(other, WALLET, READY);
    deliver(popup, WALLET, { v: 2, type: "ready" });
    deliver(popup, WALLET, "ready");
    expect(popup?.posted).toEqual([]);
    expect(other.posted).toEqual([]);
  });

  it("takes a granted result only from the opened window and the wallet origin, after its consent_request", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(state.settled, "a result before the consent_request is stale").toBeUndefined();
    deliver(popup, WALLET, READY);
    deliver(popup, HOSTILE, GRANTED);
    deliver(new FakeWindow(), WALLET, GRANTED);
    deliver(popup, WALLET, { v: 2, type: "granted", grant: GRANT });
    deliver(popup, WALLET, { v: 1, type: "granted" });
    await elapse(0);
    expect(state.settled, "a forged or malformed result").toBeUndefined();
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "granted", grant: GRANT });
  });

  it("ignores the window of a request it replaced", async () => {
    const first = start();
    deliver(first.window, WALLET, READY);
    first.request.invalidate();
    const second = start();
    deliver(second.window, WALLET, READY);
    deliver(first.window, WALLET, GRANTED);
    await elapse(0);
    expect(second.state.settled).toBeUndefined();
    expect(first.state.settled).toEqual({ kind: "failed", reason: "invalidated" });
    deliver(second.window, WALLET, GRANTED);
    await elapse(0);
    expect(second.state.settled).toEqual({ kind: "granted", grant: GRANT });
  });
});

describe("openSessionConsent settling", () => {
  it("settles a granted result once and leaves no listener or timer", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "granted", grant: GRANT });
    expectCleanedUp();
    deliver(popup, WALLET, REFUSED);
    if (popup) popup.closed = true;
    await elapse(60_000);
    expect(state.count).toBe(1);
    expect(popup?.posted).toHaveLength(1);
  });

  it("settles the wallet's explicit refusal as 4001", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    deliver(popup, WALLET, REFUSED);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "refused", code: 4001 });
    expectCleanedUp();
  });

  it("settles a window closed after its ready as the same refusal 4001", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    if (popup) popup.closed = true;
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "refused", code: 4001 });
    expectCleanedUp();
  });

  it("settles a window the person closes before any ready as the same refusal 4001", async () => {
    const { state, window: popup } = start();
    // Closed by hand some seconds after it opened, before the wallet page sent its ready. This
    // case does not decide how a window whose opener the browser cut is told apart: that is
    // observed in Chromium with a real COOP header (`consent-settle-coop-opener-lost`).
    await elapse(5_000);
    if (popup) popup.closed = true;
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "refused", code: 4001 });
    expect(state.count).toBe(1);
    expectCleanedUp();
  });

  it("accepts a valid result delivered as the window closes, and reports no refusal", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    if (popup) popup.closed = true;
    deliver(popup, WALLET, GRANTED);
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "granted", grant: GRANT });
    expect(state.count).toBe(1);
    expectCleanedUp();
  });

  it("settles a blocked window as window_blocked, leaving nothing behind", async () => {
    blockNext = true;
    const { state } = start();
    await elapse(0);
    expect(state.settled).toEqual({ kind: "failed", reason: "window_blocked" });
    expectCleanedUp();
  });

  it("times out after SESSION_CONSENT_TIMEOUT_MS, closing the window", async () => {
    const { state, window: popup } = start();
    deliver(popup, WALLET, READY);
    await elapse(consent.SESSION_CONSENT_TIMEOUT_MS - 1);
    expect(state.settled).toBeUndefined();
    await elapse(1);
    expect(state.settled).toEqual({ kind: "failed", reason: "timed_out" });
    expect(popup?.closeCalls).toBeGreaterThan(0);
    expectCleanedUp();
  });

  it("takes a shorter timeout when the caller names one", async () => {
    const { state } = start(5_000);
    await elapse(5_000);
    expect(state.settled).toEqual({ kind: "failed", reason: "timed_out" });
    expectCleanedUp();
  });

  it("settles an invalidated request, closes its window and drops a later result", async () => {
    const { request, state, window: popup } = start();
    deliver(popup, WALLET, READY);
    request.invalidate();
    deliver(popup, WALLET, GRANTED);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "failed", reason: "invalidated" });
    expect(state.count).toBe(1);
    expect(popup?.closeCalls).toBeGreaterThan(0);
    expectCleanedUp();
  });
});

describe("openSessionConsent while the grant is being verified", () => {
  /** A request whose granted result is under verification until the case gives the verdict. */
  function startVerifying(timeoutMs?: number) {
    const verdicts: Array<(ok: boolean) => void> = [];
    const started = start(
      timeoutMs,
      () =>
        new Promise<boolean>((resolve) => {
          verdicts.push(resolve);
        }),
    );
    deliver(started.window, WALLET, READY);
    deliver(started.window, WALLET, GRANTED);
    expect(verdicts).toHaveLength(1);
    return { ...started, verdicts };
  }

  it("settles as granted once when the window closes before the grant verifies", async () => {
    const { state, window: popup, verdicts } = startVerifying();
    if (popup) popup.closed = true;
    await elapse(60_000);
    expect(state.settled, "the close waits for the verdict").toBeUndefined();
    verdicts[0]?.(true);
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "granted", grant: GRANT });
    expect(state.count).toBe(1);
    expectCleanedUp();
  });

  it("settles as the refusal 4001 when the window closed and the grant does not verify", async () => {
    const { state, window: popup, verdicts } = startVerifying();
    if (popup) popup.closed = true;
    await elapse(60_000);
    verdicts[0]?.(false);
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "refused", code: 4001 });
    expect(state.count).toBe(1);
    expectCleanedUp();
  });

  it("waits for every grant under verification before the close settles", async () => {
    const { state, window: popup, verdicts } = startVerifying();
    deliver(popup, WALLET, GRANTED);
    if (popup) popup.closed = true;
    verdicts[0]?.(false);
    await elapse(60_000);
    expect(state.settled, "the second grant is still being verified").toBeUndefined();
    verdicts[1]?.(true);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "granted", grant: GRANT });
    expectCleanedUp();
  });

  it("drops a verdict that arrives after the request was invalidated", async () => {
    const { request, state, window: popup, verdicts } = startVerifying();
    request.invalidate();
    verdicts[0]?.(true);
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "failed", reason: "invalidated" });
    expect(state.count).toBe(1);
    expect(popup?.closeCalls).toBe(1);
    expectCleanedUp();
  });

  it("drops a verdict that arrives after the request timed out", async () => {
    const { state, verdicts } = startVerifying(5_000);
    await elapse(5_000);
    verdicts[0]?.(true);
    await elapse(2_000);
    expect(state.settled).toEqual({ kind: "failed", reason: "timed_out" });
    expect(state.count).toBe(1);
    expectCleanedUp();
  });
});

describe("openWalletReview", () => {
  type ReviewOutcome = Awaited<ReturnType<typeof consent.openWalletReview>["outcome"]>;
  const USER_OP_HASH = `0x${"aa".repeat(32)}`;
  const TRANSACTION_HASH = `0x${"bb".repeat(32)}`;
  const CALLS = [{ to: ACCOUNT, value: "0x0", data: "0x" }] as const;
  const BASE = { app_id: REQUEST.app_id, chain_id: REQUEST.chain_id, account: ACCOUNT };

  /** Opens a Review of `subject`, answers its ready, and records how it settles. */
  function review(subject: consent.WalletReviewSubject = { calls: [...CALLS] }) {
    const request = consent.openWalletReview({
      walletOrigin: WALLET,
      request: { ...BASE, ...subject },
    });
    const state: { settled: ReviewOutcome | undefined } = { settled: undefined };
    void request.outcome.then((outcome) => {
      state.settled = outcome;
    });
    const popup = opened.at(-1);
    deliver(popup, WALLET, READY);
    return { state, popup };
  }

  it("opens the wallet's /review before it returns and answers its ready with one review_request", () => {
    const { popup } = review();
    expect(new URL(String(openCalls[0]?.[0])).pathname).toBe("/review");
    expect(popup?.posted).toEqual([
      {
        message: { v: 1, type: "review_request", ...BASE, calls: CALLS },
        targetOrigin: WALLET,
      },
    ]);
  });

  it("settles with the hashes of a reviewed operation from the opened window and the wallet origin", async () => {
    const { state, popup } = review();
    const reviewed = {
      v: 1,
      type: "reviewed",
      user_op_hash: USER_OP_HASH,
      transaction_hash: TRANSACTION_HASH,
    };
    deliver(popup, HOSTILE, reviewed);
    deliver(new FakeWindow(), WALLET, reviewed);
    await elapse(0);
    expect(state.settled).toBeUndefined();
    deliver(popup, WALLET, reviewed);
    await elapse(0);
    expect(state.settled).toEqual({
      kind: "reviewed",
      userOpHash: USER_OP_HASH,
      transactionHash: TRANSACTION_HASH,
    });
    expectCleanedUp();
  });

  it("settles with the signature of a reviewed message", async () => {
    const { state, popup } = review({ message: { raw: "0x01ff" } });
    expect(popup?.posted[0]?.message).toMatchObject({ message: { raw: "0x01ff" } });
    deliver(popup, WALLET, { v: 1, type: "reviewed", signature: "0xabcd" });
    await elapse(0);
    expect(state.settled).toEqual({ kind: "signed", signature: "0xabcd" });
  });

  it("settles with the wallet's error code and the hashes it names", async () => {
    const { state, popup } = review();
    deliver(popup, WALLET, {
      v: 1,
      type: "reviewed",
      error: { code: "reverted", message: "The calls reverted." },
      user_op_hash: USER_OP_HASH,
      transaction_hash: TRANSACTION_HASH,
    });
    await elapse(0);
    expect(state.settled).toEqual({
      kind: "error",
      code: "reverted",
      userOpHash: USER_OP_HASH,
      transactionHash: TRANSACTION_HASH,
    });
  });

  it.each([
    ["a signature that is not hex", { message: "hello" }, { signature: "abcd" }],
    ["an error code that is not a name", { message: "hello" }, { error: { code: "0x12 bad" } }],
  ] as const)("settles %s as an error without a code", async (_name, subject, reply) => {
    const { state, popup } = review(subject as consent.WalletReviewSubject);
    deliver(popup, WALLET, { v: 1, type: "reviewed", ...reply });
    await elapse(0);
    expect(state.settled).toEqual({ kind: "error", code: null });
  });

  it("settles an operation missing one of its hashes as an error that keeps the other", async () => {
    const { state, popup } = review();
    deliver(popup, WALLET, { v: 1, type: "reviewed", user_op_hash: USER_OP_HASH });
    await elapse(0);
    expect(state.settled).toEqual({ kind: "error", code: null, userOpHash: USER_OP_HASH });
  });

  it("sends nothing to a window that is ready once the request is no longer wanted, and closes it", async () => {
    let wanted = true;
    const request = consent.openWalletReview({
      walletOrigin: WALLET,
      request: { ...BASE, calls: [...CALLS] },
      wanted: () => wanted,
    });
    const popup = opened.at(-1);
    wanted = false;
    deliver(popup, WALLET, READY);
    expect(await request.outcome).toEqual({ kind: "failed", reason: "invalidated" });
    expect(popup?.posted).toEqual([]);
    expect(popup?.closeCalls).toBe(1);
    expectCleanedUp();
  });

  it("settles the wallet's refusal as 4001, and a blocked window as window_blocked", async () => {
    const { state, popup } = review();
    deliver(popup, WALLET, REFUSED);
    await elapse(0);
    expect(state.settled).toEqual({ kind: "refused", code: 4001 });
    blockNext = true;
    const blocked = consent.openWalletReview({
      walletOrigin: WALLET,
      request: { ...BASE, calls: [] },
    });
    expect(await blocked.outcome).toEqual({ kind: "failed", reason: "window_blocked" });
  });
});

describe("Wallet Review request values", () => {
  it("writes a call's value as a hex quantity without leading zeros", () => {
    expect(
      consent.walletReviewCalls([
        { to: ACCOUNT, value: 0n, data: "0x" },
        { to: ACCOUNT, value: 4096n, data: "0x12" },
      ]),
    ).toEqual([
      { to: ACCOUNT, value: "0x0", data: "0x" },
      { to: ACCOUNT, value: "0x1000", data: "0x12" },
    ]);
  });

  it("writes typed data with every integer as a decimal string", () => {
    expect(
      consent.walletReviewTypedData({
        domain: { chainId: 20994 },
        message: { a: [1n, "x", true] },
      }),
    ).toEqual({ domain: { chainId: "20994" }, message: { a: ["1", "x", true] } });
  });
});

describe("walletWindowPosition", () => {
  const SCREEN = { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 };

  it("docks the window 16 px in from the opener's right and top edges", () => {
    expect(
      consent.walletWindowPosition({ screenX: 100, screenY: 50, outerWidth: 1400 }, SCREEN),
    ).toEqual({ left: 1044, top: 66 });
  });

  it("keeps the window inside the right edge of the screen", () => {
    expect(
      consent.walletWindowPosition({ screenX: 1000, screenY: 50, outerWidth: 1400 }, SCREEN).left,
    ).toBe(1480);
  });

  it("keeps the window above the bottom edge of the screen", () => {
    expect(
      consent.walletWindowPosition({ screenX: 100, screenY: 500, outerWidth: 1400 }, SCREEN).top,
    ).toBe(360);
  });

  it("places the window on a second screen left of the first", () => {
    expect(
      consent.walletWindowPosition(
        { screenX: -1800, screenY: 0, outerWidth: 1200 },
        { availLeft: -1920, availTop: 0, availWidth: 1920, availHeight: 1080 },
      ),
    ).toEqual({ left: -1056, top: 16 });
  });

  it("keeps the top edge on a screen lower than the window", () => {
    expect(
      consent.walletWindowPosition(
        { screenX: 100, screenY: 50, outerWidth: 1400 },
        { availLeft: 0, availTop: 30, availWidth: 1920, availHeight: 600 },
      ).top,
    ).toBe(30);
  });

  it("counts a missing availLeft and availTop as 0", () => {
    expect(
      consent.walletWindowPosition(
        { screenX: 100, screenY: 50, outerWidth: 1400 },
        { availWidth: 1920, availHeight: 1080 },
      ),
    ).toEqual({ left: 1044, top: 66 });
  });
});

describe("the wallet window's place", () => {
  beforeEach(() => {
    vi.spyOn(window, "screenX", "get").mockReturnValue(100);
    vi.spyOn(window, "screenY", "get").mockReturnValue(50);
    vi.spyOn(window, "outerWidth", "get").mockReturnValue(1400);
    vi.spyOn(window, "screen", "get").mockReturnValue({
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1080,
    } as unknown as Screen);
  });

  const FEATURES = "popup,width=440,height=720,left=1044,top=66";

  it("opens consent at the top-right of the App's window", () => {
    consent.openSessionConsent({ walletOrigin: WALLET, request: REQUEST });
    expect(openCalls[0]?.[2]).toBe(FEATURES);
  });

  it("opens the Review at the top-right of the App's window", () => {
    consent.openWalletReview({
      walletOrigin: WALLET,
      request: {
        app_id: REQUEST.app_id,
        chain_id: REQUEST.chain_id,
        account: ACCOUNT,
        calls: [{ to: ACCOUNT, value: "0x0", data: "0x" }],
      },
    });
    expect(openCalls[0]?.[2]).toBe(FEATURES);
  });
});
