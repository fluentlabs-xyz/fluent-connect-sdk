/**
 * @vitest-environment jsdom
 *
 * Fakes: the Privy 2.25.0, ZeroDev 5.5.10, ECDSA validator 5.4.9 and AppKit 1.8.20
 * boundaries from test/fakes/fluentId; fetch answers balances as viem 2.52.0 reads them.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numberToHex } from "viem";
import { resetBoundary, SMART_ACCOUNT, stubNetwork } from "../../test/fakes/fluentId";
import type {
  FluentExternalWalletState,
  FluentWidgetConfig,
  FluentWidgetProps,
  FluentWidgetRenderContext,
} from "../index";

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (original) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await original()),
);
vi.mock("@zerodev/ecdsa-validator", async (original) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await original()),
);
vi.mock("@reown/appkit/react", async () =>
  (await import("../../test/fakes/fluentId")).reownAppKitModule(),
);

const { FluentWidget } = await import("../index");
const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  disableAnalytics: true,
  reputationEnabled: false,
};
const EXTERNAL = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
let context: FluentWidgetRenderContext | undefined;
let usdNr: bigint;
let nativeBalance: bigint;
let hold: Promise<void> | undefined;
let fail: boolean;

function wallet(address = EXTERNAL): FluentExternalWalletState {
  return {
    configured: true,
    connected: true,
    address,
    chainId: 20994,
    open: () => {},
    disconnect: () => {},
    switchChain: async () => {},
  };
}

function element(props: Partial<FluentWidgetProps> = {}) {
  return (
    <FluentWidget
      config={CONFIG}
      wallet={wallet()}
      connectButton={false}
      renderHome={(next) => {
        context = next;
        return <p>App content</p>;
      }}
      {...props}
    />
  );
}

async function flush() {
  await act(async () => vi.advanceTimersByTimeAsync(100));
}

async function connected() {
  for (let i = 0; i < 100 && context?.status !== "connected"; i++) await flush();
  expect(context?.status).toBe("connected");
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetBoundary({ signedIn: false });
  context = undefined;
  usdNr = 5_000_000n;
  nativeBalance = 10n ** 18n;
  hold = undefined;
  fail = false;
  stubNetwork();
  const network = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    // viem 2.52.0 serializes these JSON-RPC envelopes before calling fetch.
    const body = JSON.parse(String(init?.body ?? "null")) as {
      id: number;
      method: string;
      params?: Array<{ data?: string }>;
    } | null;
    const erc20 = body?.method === "eth_call" && body.params?.[0]?.data?.startsWith("0x70a08231");
    if (!erc20 && body?.method !== "eth_getBalance") return network(input, init);
    const raw = erc20 ? usdNr : nativeBalance;
    await hold;
    if (fail) return new Response("unavailable", { status: 503 });
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body?.id,
        result: numberToHex(raw, erc20 ? { size: 32 } : undefined),
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("FluentWidget balance notifications", () => {
  it.each(["eoa", "smart"] as const)(
    "reports initial balances and changes for the %s Widget account with the drawer closed",
    async (type) => {
      resetBoundary({ signedIn: type === "smart" });
      const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
      render(
        element({ onBalancesChange: changed, wallet: type === "smart" ? undefined : wallet() }),
      );
      await connected();
      expect(screen.queryByLabelText("Connected account")).toBeNull();
      expect(changed).toHaveBeenCalledOnce();
      const initial = changed.mock.calls.at(0)?.[0];
      expect(initial?.account).toEqual({
        address: type === "smart" ? SMART_ACCOUNT : EXTERNAL,
        type,
      });
      expect(initial?.chainId).toBe(20994);
      expect(initial?.changes.find(({ token }) => token.symbol === "USDnr")).toMatchObject({
        previousRaw: null,
        raw: 5_000_000n,
      });
      context?.refreshBalances();
      await flush();
      expect(changed).toHaveBeenCalledOnce();
      usdNr = 25_000_000n;
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(changed).toHaveBeenCalledTimes(2);
      const change = changed.mock.calls
        .at(1)?.[0]
        .changes.find(({ token }) => token.symbol === "USDnr");
      expect(change).toMatchObject({ previousRaw: 5_000_000n, raw: 25_000_000n });
      expect(Object.keys(change?.token ?? {}).sort()).toEqual([
        "address",
        "chainId",
        "decimals",
        "name",
        "symbol",
      ]);
      usdNr = 0n;
      context?.refreshBalances();
      await flush();
      expect(changed.mock.calls.at(-1)?.[0].changes).toContainEqual(
        expect.objectContaining({ previousRaw: 25_000_000n, raw: 0n }),
      );
    },
  );

  it("discards an old account's in-flight read and resets comparisons for its replacement", async () => {
    const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
    const view = render(element({ onBalancesChange: changed }));
    await connected();
    changed.mockClear();
    let finish = () => {};
    hold = new Promise<void>((resolve) => {
      finish = resolve;
    });
    usdNr = 25_000_000n;
    context?.refreshBalances();
    await flush();
    view.rerender(element({ wallet: wallet(OTHER), onBalancesChange: changed }));
    await flush();
    finish();
    await flush();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed.mock.calls.at(0)?.[0].account.address).toBe(OTHER);
    expect(
      changed.mock.calls.at(0)?.[0].changes.every(({ previousRaw }) => previousRaw === null),
    ).toBe(true);
    changed.mockClear();
    view.rerender(element({ wallet: null, onBalancesChange: changed }));
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(changed).not.toHaveBeenCalled();
  });

  it.each(["throw", "reject"])(
    "isolates callbacks that %s and uses the newest callback without replaying balances",
    async (mode) => {
      const first = vi.fn(() => {
        const error = new Error("App callback failed");
        if (mode === "throw") throw error;
        return Promise.reject(error);
      });
      const view = render(element({ onBalancesChange: first }));
      await connected();
      expect(first).toHaveBeenCalledOnce();
      const next = vi.fn();
      view.rerender(element({ onBalancesChange: next }));
      await flush();
      expect(next).not.toHaveBeenCalled();
      usdNr = 20_000_000n;
      context?.refreshBalances();
      await flush();
      expect(next).toHaveBeenCalledOnce();
      expect(screen.getByText("App content")).toBeTruthy();
    },
  );

  it("keeps successful balances across failed reads and reports native balances", async () => {
    const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
    render(element({ onBalancesChange: changed }));
    await connected();
    changed.mockClear();
    fail = true;
    context?.refreshBalances();
    await act(async () => vi.advanceTimersByTimeAsync(8_000));
    expect(changed).not.toHaveBeenCalled();
    fail = false;
    nativeBalance = 2n * 10n ** 18n;
    usdNr = 0n;
    context?.refreshBalances();
    await flush();
    const changes = changed.mock.calls.at(-1)?.[0].changes;
    expect(changes).toContainEqual(
      expect.objectContaining({
        token: expect.objectContaining({ symbol: "ETH" }),
        previousRaw: 10n ** 18n,
        raw: 2n * 10n ** 18n,
      }),
    );
    expect(changes).toContainEqual(
      expect.objectContaining({
        previousRaw: 5_000_000n,
        raw: 0n,
      }),
    );
  });

  it("scopes comparisons to the configured Network", async () => {
    const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
    const view = render(element({ onBalancesChange: changed }));
    await connected();
    changed.mockClear();
    view.rerender(
      element({
        config: { ...CONFIG, network: "mainnet" },
        wallet: { ...wallet(), chainId: 25363 },
        onBalancesChange: changed,
      }),
    );
    await connected();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed.mock.calls.at(0)?.[0].chainId).toBe(25363);
    expect(
      changed.mock.calls.at(0)?.[0].changes.every(({ previousRaw }) => previousRaw === null),
    ).toBe(true);
  });

  it("pauses scheduled reads in hidden pages and stops on unmount", async () => {
    const changed = vi.fn();
    const view = render(element({ onBalancesChange: changed }));
    await connected();
    changed.mockClear();
    usdNr = 30_000_000n;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(changed).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(changed).toHaveBeenCalledOnce();
    changed.mockClear();
    view.unmount();
    usdNr = 40_000_000n;
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(changed).not.toHaveBeenCalled();
  });

  it("adds no background balance reads when no callback is supplied", async () => {
    const rpc = vi.fn(fetch);
    vi.stubGlobal("fetch", rpc);
    render(element());
    await connected();
    const reads = () =>
      rpc.mock.calls.filter(
        ([, init]) =>
          String(init?.body).includes("eth_getBalance") ||
          String(init?.body).includes("0x70a08231"),
      ).length;
    const initial = reads();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(reads()).toBe(initial);
  });
});
