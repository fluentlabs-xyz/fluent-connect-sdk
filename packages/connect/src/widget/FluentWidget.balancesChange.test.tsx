/**
 * @vitest-environment jsdom
 *
 * Fakes: Privy 2.25.0, ZeroDev 5.5.10, ECDSA validator 5.4.9 and AppKit 1.8.20
 * through test/fakes/fluentId; chain JSON-RPC as viem 2.52.0 reads it; User settings service.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, numberToHex } from "viem";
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
const USER_TOKEN = {
  chainId: 20994,
  address: "0x4444444444444444444444444444444444444444",
  name: "User token",
  symbol: "USER",
  decimals: 6,
} as const;
let context: FluentWidgetRenderContext | undefined;
let usdNr: bigint;
let nativeBalance: bigint;
let hold: Promise<void> | undefined;
let fail: boolean;
let initialUserToken: boolean;
let localTokens: boolean;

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
  initialUserToken = false;
  localTokens = false;
  stubNetwork();
  const network = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (initialUserToken && !localTokens && String(input).endsWith("/me/settings")) {
      return new Response(
        JSON.stringify({ quick_sign: true, gas_token_symbol: null, tokens: [USER_TOKEN] }),
        { headers: { "Content-Type": "application/json" } },
      );
    }
    // viem 2.52.0 serializes these JSON-RPC envelopes before calling fetch.
    const body = JSON.parse(String(init?.body ?? "null")) as {
      id: number;
      method: string;
      params?: Array<{ data?: string; to?: string }>;
    } | null;
    const call = body?.method === "eth_call" ? body.params?.[0] : undefined;
    const metadata: Record<string, `0x${string}`> = {
      "0x06fdde03": encodeAbiParameters([{ type: "string" }], [USER_TOKEN.name]),
      "0x95d89b41": encodeAbiParameters([{ type: "string" }], [USER_TOKEN.symbol]),
      "0x313ce567": numberToHex(USER_TOKEN.decimals, { size: 32 }),
    };
    if (call?.to === USER_TOKEN.address && call.data && call.data in metadata) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body?.id, result: metadata[call.data] }),
        { headers: { "Content-Type": "application/json" } },
      );
    }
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
  it.each(["local", "backend"] as const)(
    "observes a User token added to the %s store in the drawer without remounting",
    async (storage) => {
      localTokens = storage === "local";
      resetBoundary({ signedIn: true, quickSign: localTokens ? null : true });
      const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
      render(element({ onBalancesChange: changed, wallet: undefined }));
      await connected();
      act(() => context?.openAccount());
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Add token" }));
      fireEvent.change(screen.getByLabelText("Token contract address"), {
        target: { value: USER_TOKEN.address },
      });
      await flush();
      fireEvent.click(
        within(screen.getByLabelText("Add a token")).getByRole("button", {
          name: "Add token",
        }),
      );
      await flush();
      expect(screen.getByText("Added by you")).toBeTruthy();
      expect(changed.mock.calls.flatMap(([event]) => event.changes)).toContainEqual({
        token: USER_TOKEN,
        previousRaw: null,
        raw: 5_000_000n,
      });
      fireEvent.keyDown(screen.getByLabelText("Connected account"), { key: "Escape" });
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(screen.queryByLabelText("Connected account")).toBeNull();
      changed.mockClear();
      usdNr = 25_000_000n;
      context?.refreshBalances();
      await flush();
      expect(changed.mock.calls.flatMap(([event]) => event.changes)).toContainEqual({
        token: USER_TOKEN,
        previousRaw: 5_000_000n,
        raw: 25_000_000n,
      });
    },
  );

  it.each(["local", "backend"] as const)(
    "stops observing a User token removed from the %s store in the drawer",
    async (storage) => {
      initialUserToken = true;
      localTokens = storage === "local";
      window.localStorage.setItem(
        "fluent:widget:tokens:v1",
        JSON.stringify({
          version: 1,
          tokens: [USER_TOKEN],
        }),
      );
      resetBoundary({ signedIn: true, quickSign: localTokens ? null : true });
      const changed = vi.fn<NonNullable<FluentWidgetProps["onBalancesChange"]>>();
      render(element({ onBalancesChange: changed, wallet: undefined }));
      await connected();
      expect(changed.mock.calls.flatMap(([event]) => event.changes)).toContainEqual(
        expect.objectContaining({ token: USER_TOKEN, raw: 5_000_000n }),
      );
      act(() => context?.openAccount());
      await flush();
      fireEvent.click(screen.getByLabelText("Token address actions for USER"));
      await flush();
      const remove = screen.getByRole("option", { name: "Remove token" });
      fireEvent.pointerDown(remove, { pointerType: "mouse", button: 0 });
      fireEvent.pointerUp(remove, { pointerType: "mouse", button: 0 });
      fireEvent.click(remove);
      await flush();
      expect(screen.queryByText("Added by you")).toBeNull();
      fireEvent.keyDown(screen.getByLabelText("Connected account"), { key: "Escape" });
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(screen.queryByLabelText("Connected account")).toBeNull();
      changed.mockClear();
      usdNr = 25_000_000n;
      context?.refreshBalances();
      await flush();
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(changed).toHaveBeenCalled();
      expect(changed.mock.calls.flatMap(([event]) => event.changes)).not.toContainEqual(
        expect.objectContaining({ token: USER_TOKEN }),
      );
    },
  );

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
