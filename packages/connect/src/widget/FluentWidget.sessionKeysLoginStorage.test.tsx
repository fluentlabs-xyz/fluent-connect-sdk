/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost:5173/" }
 *
 * A wallet login of the session key opt-in (`sessionKeys: true`) whose IndexedDB never answers,
 * through `<FluentWidget>` and the connect modal as a person drives them: each click on a wallet
 * login method ends within `WALLET_LOGIN_STORAGE_TIMEOUT_MS` in a navigation or an error the modal
 * shows, closing the modal releases its methods, a storage probe that never answered is asked
 * again, and a login started in a modal that was closed meanwhile, at any of its awaited steps,
 * neither stores its attempt nor leaves the page. The pending session key of a login that does not
 * leave for the wallet is removed once its write settles.
 *
 * Fakes, and nothing else (`test/fakes/fluentId.ts` says what each mirrors and how):
 * - IndexedDB whose `open` fires no event until the case answers it, with an in-memory store
 *   behind it once answered;
 * - Web Locks, granted at once; WebCrypto is Node's own, its `digest` held where a case says;
 * - `walletNavigation.assign`, the page's navigation to the wallet, recorded and not followed;
 * - `@privy-io/react-auth` 2.25.0, `@zerodev/sdk` 5.5.10, `@zerodev/ecdsa-validator` 5.4.9,
 *   `@reown/appkit/react` 1.8.20 and `posthog-js` 1.416.0, as in the other widget tests;
 * - `fetch`: the widget chain and fluent-connect-service.
 */
import { webcrypto } from "node:crypto";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { resetBoundary, stubNetwork } from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import { FLUENT_WALLET_LOGIN_ATTEMPT_KEY } from "../core/sessionLogin";

vi.setConfig({ testTimeout: 30_000 });

vi.mock("posthog-js", () => ({ default: { init: () => ({ capture: () => {} }) } }));
vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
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
const { WALLET_LOGIN_STORAGE_TIMEOUT_MS, walletNavigation } = await import(
  "./hooks/useSessionKeyAuth"
);
type FluentWidgetRenderContext = import("./FluentWidget").FluentWidgetRenderContext;

const CONFIG = {
  appId: "app_00000000000000000000000000000000",
  network: "testnet",
  reputationEnabled: false,
  sessionKeys: true,
  redirectUri: "http://localhost:5173/",
  walletLoginUrl: "https://wallet.example/login",
} as unknown as FluentWidgetConfig;

/**
 * IndexedDB whose `open` requests stay pending until `answer()`, which opens each pending one
 * onto an in-memory store, `keys`. `opened` counts the `open` calls, `committed` the transactions
 * that completed. One serves the whole file: the widget probes storage once per page, and a probe
 * an earlier case left pending is answered by the same `answer()`.
 */
function silentIndexedDb() {
  const pending: Array<{ result: unknown; onsuccess?: () => void }> = [];
  const keys = new Map<string, unknown>();
  const counts = { opened: 0, committed: 0 };
  const request = (result: unknown) => {
    const made: { result: unknown; onsuccess?: () => void } = { result };
    queueMicrotask(() => made.onsuccess?.());
    return made;
  };
  const database = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      const transaction: { oncomplete?: () => void; objectStore: () => unknown } = {
        objectStore: () => ({
          put: (value: unknown, key: string) => request(void keys.set(key, value)),
          delete: (key: string) => request(void keys.delete(key)),
          get: (key: string) => request(keys.get(key)),
        }),
      };
      setTimeout(() => {
        counts.committed += 1;
        transaction.oncomplete?.();
      }, 0);
      return transaction;
    },
  };
  return {
    counts,
    keys,
    pendingOpens: () => pending.length,
    answer: () => {
      for (const open of pending.splice(0)) open.onsuccess?.();
    },
    factory: {
      open: () => {
        counts.opened += 1;
        const open: { result: unknown; onsuccess?: () => void } = { result: database };
        pending.push(open);
        return open;
      },
    },
  };
}

const storage = silentIndexedDb();
let host: { context: FluentWidgetRenderContext | null };
let navigation: MockInstance<(url: string) => void>;

async function openModal() {
  await waitFor(() => expect(host.context).not.toBeNull());
  act(() => host.context?.openConnect());
  return await screen.findByRole("button", { name: "Continue with email" });
}

function closeModal() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
}

/** Moves the faked clock past one storage timeout, letting the work it releases run. */
async function outwaitStorage() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WALLET_LOGIN_STORAGE_TIMEOUT_MS + 1);
  });
}

/**
 * Runs one macrotask under `act`. Every microtask queued before it has run by then, and the work
 * a case releases (a held digest, an answered `open`) continues on microtasks alone.
 */
const drain = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const storedAttempt = () => window.sessionStorage.getItem(FLUENT_WALLET_LOGIN_ATTEMPT_KEY);

/** Whether the faked IndexedDB holds the pending session key of the stored login attempt. */
function pendingKeyHeld(): boolean {
  const { state } = JSON.parse(storedAttempt() ?? "null") as { state: string };
  return [...storage.keys.keys()].some((slot) => slot.endsWith(`/pending/${state}`));
}

/** Holds the next SHA-256 digests, the PKCE challenge's, until `release()` answers them. */
function holdDigest() {
  const held: Array<(digest: ArrayBuffer) => void> = [];
  const spy = vi
    .spyOn(webcrypto.subtle, "digest")
    .mockImplementation(() => new Promise<ArrayBuffer>((resolve) => held.push(resolve)));
  return {
    spy,
    release: () =>
      held.splice(0).forEach((answer) => {
        answer(new ArrayBuffer(32));
      }),
  };
}

const errorShown = () => screen.queryByText(/storage did not answer/i);

beforeEach(() => {
  resetBoundary({ signedIn: false });
  stubNetwork();
  host = { context: null };
  navigation = vi.spyOn(walletNavigation, "assign").mockImplementation(() => {});
  storage.counts.opened = 0;
  storage.counts.committed = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("indexedDB", storage.factory);
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (...args: unknown[]) => (args.at(-1) as () => unknown)() },
  });
  render(
    <FluentWidget
      config={CONFIG}
      renderHome={(context) => {
        host.context = context;
        return null;
      }}
    />,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
});

describe("a wallet login whose IndexedDB never answers", () => {
  it("shows an error within the storage timeout and enables the methods again", async () => {
    const email = await openModal();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(email);
    await outwaitStorage();
    expect(errorShown()).not.toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue with email" }).disabled,
    ).toBe(false);
    expect(window.sessionStorage.getItem(FLUENT_WALLET_LOGIN_ATTEMPT_KEY)).toBeNull();
  });

  it("runs a click made after the modal was closed and reopened over a pending login", async () => {
    const email = await openModal();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(email);
    closeModal();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText("Continue with Google")).toBeNull();
    act(() => host.context?.openConnect());
    const google = screen.getByRole<HTMLButtonElement>("button", { name: "Continue with Google" });
    expect(google.disabled).toBe(false);
    fireEvent.click(google);
    await outwaitStorage();
    expect(errorShown()).not.toBeNull();
  });

  it("asks IndexedDB again on the next click after a probe that did not answer", async () => {
    const email = await openModal();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(email);
    await outwaitStorage();
    const probes = storage.counts.opened;
    fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(storage.counts.opened).toBe(probes + 1);
  });

  it("drops a login whose modal closed while its storage probe was pending", async () => {
    const digest = holdDigest();
    fireEvent.click(await openModal());
    closeModal();
    await drain();
    storage.answer();
    await vi.waitFor(() => expect(storage.counts.committed).toBeGreaterThan(0));
    await drain();
    expect(digest.spy).not.toHaveBeenCalled();
    expect(storedAttempt()).toBeNull();
    expect(navigation).not.toHaveBeenCalled();
  });

  it("drops a login whose modal closed while its PKCE challenge was computed", async () => {
    const digest = holdDigest();
    fireEvent.click(await openModal());
    await vi.waitFor(() => {
      storage.answer();
      expect(digest.spy).toHaveBeenCalled();
    });
    closeModal();
    await drain();
    digest.release();
    await drain();
    expect(storedAttempt()).toBeNull();
    expect(navigation).not.toHaveBeenCalled();
  });

  it("does not leave the page for a login whose modal closed while its session key was stored", async () => {
    const digest = holdDigest();
    fireEvent.click(await openModal());
    await vi.waitFor(() => {
      storage.answer();
      expect(digest.spy).toHaveBeenCalled();
    });
    digest.release();
    // The attempt is stored while the modal is still open; the key's `open` then waits.
    await vi.waitFor(() => expect(storage.pendingOpens()).toBe(1));
    expect(storedAttempt()).not.toBeNull();
    closeModal();
    await drain();
    const committed = storage.counts.committed;
    storage.answer();
    await vi.waitFor(() => expect(storage.counts.committed).toBe(committed + 1));
    await drain();
    expect(navigation).not.toHaveBeenCalled();
  });

  it("leaves for the wallet once storage answers while the modal stays open", async () => {
    fireEvent.click(await openModal());
    await vi.waitFor(() => {
      storage.answer();
      expect(navigation).toHaveBeenCalledTimes(1);
    });
    expect(String(navigation.mock.calls[0]?.[0])).toMatch(/^https:\/\/wallet\.example\/login\?/);
  });
});

describe("the pending session key of a wallet login", () => {
  it("is removed once written when the modal closed while it was stored", async () => {
    const digest = holdDigest();
    fireEvent.click(await openModal());
    await vi.waitFor(() => {
      storage.answer();
      expect(digest.spy).toHaveBeenCalled();
    });
    digest.release();
    await vi.waitFor(() => expect(storage.pendingOpens()).toBe(1));
    closeModal();
    await drain();
    const committed = storage.counts.committed;
    storage.answer();
    await vi.waitFor(() => expect(storage.counts.committed).toBe(committed + 1));
    await drain();
    expect(pendingKeyHeld()).toBe(true);
    await vi.waitFor(() => {
      storage.answer();
      expect(pendingKeyHeld()).toBe(false);
    });
    expect(navigation).not.toHaveBeenCalled();
  });

  it("is removed once its write settles after the storage timeout, without holding the methods", async () => {
    const email = await openModal();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(email);
    await vi.waitFor(() => {
      if (storedAttempt() === null) storage.answer();
      expect(storedAttempt()).not.toBeNull();
    });
    await vi.waitFor(() => expect(storage.pendingOpens()).toBe(1));
    await outwaitStorage();
    expect(errorShown()).not.toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue with email" }).disabled,
    ).toBe(false);
    storage.answer();
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(pendingKeyHeld()).toBe(true);
    });
    await vi.waitFor(async () => {
      storage.answer();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(pendingKeyHeld()).toBe(false);
    });
    expect(navigation).not.toHaveBeenCalled();
  });

  it("is kept for the login that leaves for the wallet", async () => {
    let heldAtNavigation = false;
    navigation.mockImplementation(() => {
      heldAtNavigation = pendingKeyHeld();
    });
    fireEvent.click(await openModal());
    await vi.waitFor(() => {
      storage.answer();
      expect(navigation).toHaveBeenCalledTimes(1);
    });
    await drain();
    storage.answer();
    await drain();
    expect(heldAtNavigation).toBe(true);
    expect(pendingKeyHeld()).toBe(true);
  });
});
