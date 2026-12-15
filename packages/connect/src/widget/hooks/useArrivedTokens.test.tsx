/**
 * @vitest-environment jsdom
 *
 * Waiting for the bridged token of a Deposit of an Unverified token above the drawer: the token
 * is kept as a User token once the address it was credited to holds some, for the Widget
 * account it was credited to and no other, and not before that account's store has settled.
 *
 * Fakes:
 * - Fluent's JSON-RPC endpoint, a `viem@2.52.0` `custom()` transport answering the token's
 *   balance and its ERC-20 metadata, and nothing at all until the token is deployed;
 * - browser storage, a `Map` behind the `StorageLike` the browser-backed store takes;
 * - time, Vitest's fake timers.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  type Hex,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getFluentChainForNetwork } from "../../core/network";
import { createFluentUserTokenStore, type UserTokenStore } from "../../core/userTokens";
import {
  ARRIVED_TOKEN_KEEP_ATTEMPTS,
  ARRIVED_TOKEN_POLL_MS,
  ARRIVED_TOKEN_WAIT_MS,
  useArrivedTokens,
} from "./useArrivedTokens";

const chain = getFluentChainForNetwork("mainnet");
const PEGGED = getAddress("0x272D16013823935eD0D32a77131014b26bd9d008");
const FLUENT_ID = getAddress("0x1ccF23916C572379630b067e9a0CbBddb56C5e72");
const OTHER_ID = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");

/** How much of the bridged token `FLUENT_ID` holds; zero is "not deployed yet". */
let balance = 0n;
let balanceReads = 0;

const client = createPublicClient({
  chain,
  transport: custom(
    {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
        // The gateway deploys the token with the first Deposit of it to land.
        if (balance === 0n) throw new Error("execution reverted");
        const { data } = (params as [{ data: Hex }])[0];
        const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
        if (functionName === "balanceOf") {
          balanceReads += 1;
          return encodeFunctionResult({ abi: erc20Abi, functionName, result: balance });
        }
        if (functionName === "symbol") {
          return encodeFunctionResult({ abi: erc20Abi, functionName, result: "USDT" });
        }
        if (functionName === "name") {
          return encodeFunctionResult({ abi: erc20Abi, functionName, result: "Tether USD" });
        }
        if (functionName === "decimals") {
          return encodeFunctionResult({ abi: erc20Abi, functionName, result: 6 });
        }
        throw new Error(`${functionName} is not answered in this test`);
      },
    },
    // No retries: a reverted read is this fake's answer, and a retry would wait out its delay.
    { retryCount: 0 },
  ),
});

function memoryStore() {
  const values = new Map<string, string>();
  return createFluentUserTokenStore({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
  });
}

const arrival = { chainId: chain.id, address: PEGGED, holder: FLUENT_ID };

function mount(
  initial: { holder?: string; ready?: boolean } = {},
  store: UserTokenStore = memoryStore(),
) {
  const refreshBalances = vi.fn();
  const view = renderHook(
    ({ holder, ready }: { holder: string | undefined; ready: boolean }) =>
      useArrivedTokens({ client, store, holder, ready, refreshBalances }),
    { initialProps: { holder: initial.holder ?? FLUENT_ID, ready: initial.ready ?? true } },
  );
  return { store, refreshBalances, ...view };
}

const tick = () => act(() => vi.advanceTimersByTimeAsync(ARRIVED_TOKEN_POLL_MS));

beforeEach(() => {
  balance = 0n;
  balanceReads = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useArrivedTokens", () => {
  it("keeps the token once the credited address holds some, and reads the balances", async () => {
    const { result, store, refreshBalances } = mount();
    act(() => result.current(arrival));
    await tick();
    expect(await store.list(chain.id)).toEqual([]);

    balance = 25_000_000n;
    await tick();

    expect(await store.list(chain.id)).toEqual([
      { chainId: chain.id, address: PEGGED, symbol: "USDT", name: "Tether USD", decimals: 6 },
    ]);
    expect(refreshBalances).toHaveBeenCalledTimes(1);
  });

  it("stops reading once the token is kept", async () => {
    const { result } = mount();
    balance = 25_000_000n;
    act(() => result.current(arrival));
    await tick();
    const reads = balanceReads;

    await tick();
    await tick();

    expect(balanceReads).toBe(reads);
  });

  it("keeps nothing for another Widget account, and keeps it once the credited one is back", async () => {
    const { result, store, rerender } = mount();
    act(() => result.current(arrival));
    rerender({ holder: OTHER_ID, ready: true });
    balance = 25_000_000n;
    await tick();
    expect(await store.list(chain.id)).toEqual([]);

    rerender({ holder: FLUENT_ID, ready: true });
    await tick();

    expect(await store.list(chain.id)).toHaveLength(1);
  });

  it("waits for the account's User token store to settle before it writes", async () => {
    const { result, store, rerender } = mount({ ready: false });
    balance = 25_000_000n;
    act(() => result.current(arrival));
    await tick();
    expect(await store.list(chain.id)).toEqual([]);

    rerender({ holder: FLUENT_ID, ready: true });
    await tick();

    expect(await store.list(chain.id)).toHaveLength(1);
  });

  it("gives up on a store that keeps failing, and does not ask it without end", async () => {
    const add = vi.fn<UserTokenStore["add"]>(async () => ({
      status: "failed",
      message: "the service did not answer",
    }));
    const { result } = mount({}, { list: async () => [], add, remove: async () => {} });
    balance = 25_000_000n;
    act(() => result.current(arrival));

    for (let ticks = 0; ticks < 6; ticks += 1) await tick();

    expect(add).toHaveBeenCalledTimes(ARRIVED_TOKEN_KEEP_ATTEMPTS);
  });

  it("gives up on a token that has not arrived in two hours", async () => {
    const { result, store } = mount();
    act(() => result.current(arrival));
    await act(() => vi.advanceTimersByTimeAsync(ARRIVED_TOKEN_WAIT_MS + ARRIVED_TOKEN_POLL_MS));

    balance = 25_000_000n;
    await tick();

    expect(await store.list(chain.id)).toEqual([]);
  });
});
