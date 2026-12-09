// @vitest-environment node
/**
 * A Safe wait that outlasts the range of blocks one `eth_getLogs` call may read.
 *
 * Fakes:
 * - the wallet's EIP-1193 provider, as `@walletconnect/universal-provider@2.21.0` answers;
 * - the public client of the wallet's chain, the `request` of a `viem@2.52.0` `PublicClient`, over
 *   an endpoint that refuses a range above 10,000 blocks, and old blocks where a case says so;
 * - the clock.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { safeWaitState, withSafeWait } from "./safeWait";

const SAFE = "0x6fd2705066f76c834814ce23018fd403cc95d0c9";
const EXECUTION_SUCCESS = "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";
const PROPOSAL = `0x${"a".repeat(64)}`;
const ONCHAIN = `0x${"b".repeat(64)}`;
const MAX_RANGE = 10_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  safeWaitState.stop();
  vi.useRealTimers();
});

/** A chain at block 100 whose endpoint limits the range of `eth_getLogs`. */
function limitedChain() {
  const chain = {
    head: 100,
    /** The block the Safe executes the proposal in, once it has. */
    executedIn: undefined as number | undefined,
    isDown: false,
    /** How many blocks behind the head the endpoint serves logs. */
    maxAge: Number.POSITIVE_INFINITY,
    refused: 0,
    /** The ranges the endpoint has served, in order. */
    served: [] as { from: number; to: number }[],
    onLogs: () => {},
    async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
      if (method === "eth_blockNumber") return `0x${chain.head.toString(16)}`;
      if (method === "eth_getCode") return "0x6080604052";
      if (method === "eth_getTransactionReceipt") return null;
      if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`);
      chain.onLogs();
      if (chain.isDown) throw new Error("eth_getLogs failed");
      // The wrapper sends a JSON-RPC filter as the first parameter.
      const [filter] = params as [{ fromBlock: string; toBlock: string }];
      const from = Number(filter.fromBlock);
      const to = filter.toBlock === "latest" ? chain.head : Number(filter.toBlock);
      if (from < chain.head - chain.maxAge) {
        throw new Error("Archive requests require a personal token");
      }
      if (to - from > MAX_RANGE) {
        chain.refused += 1;
        throw new Error(`eth_getLogs block range exceeds ${MAX_RANGE}`);
      }
      chain.served.push({ from, to });
      const { executedIn } = chain;
      return executedIn !== undefined && from <= executedIn && executedIn <= to
        ? [
            {
              address: SAFE,
              topics: [EXECUTION_SUCCESS, PROPOSAL],
              data: "0x",
              transactionHash: ONCHAIN,
            },
          ]
        : [];
    },
  };
  return chain;
}

/** Sends from the Safe, lets the wait start and keeps how the request ended. */
async function startWait(chain: ReturnType<typeof limitedChain>) {
  const wallet = {
    async request({ method }: { method: string; params?: unknown }): Promise<unknown> {
      return method === "eth_chainId" ? 1 : PROPOSAL;
    },
  };
  const outcome: { hash?: unknown; error?: unknown } = {};
  withSafeWait(wallet, () => chain)
    .request({ method: "eth_sendTransaction", params: [{ from: SAFE }] })
    .then(
      (hash) => {
        outcome.hash = hash;
      },
      (error: unknown) => {
        outcome.error = error;
      },
    );
  await vi.advanceTimersByTimeAsync(0);
  expect(safeWaitState.getSnapshot()).toHaveLength(1);
  return outcome;
}

it("finds a late execution after the RPC log range limit is exceeded", async () => {
  const chain = limitedChain();
  const outcome = await startWait(chain);

  chain.head = 10_102;
  chain.executedIn = 10_102;
  await vi.advanceTimersByTimeAsync(8_000);

  expect(outcome, `${chain.refused} refused ranges`).toEqual({ hash: ONCHAIN });
});

it("reads every block within the range limit however long the wait lasts", async () => {
  const chain = limitedChain();
  const outcome = await startWait(chain);

  for (let poll = 0; poll < 200; poll += 1) {
    // Once the page sleeps, and wakes many ranges behind the head.
    chain.head += poll === 100 ? 30_000 : 777;
    await vi.advanceTimersByTimeAsync(4_000);
  }
  expect(chain.refused).toBe(0);
  let readTo = 99;
  for (const { from, to } of [...chain.served].sort((a, b) => a.from - b.from)) {
    expect(from).toBeLessThanOrEqual(readTo + 1);
    readTo = Math.max(readTo, to);
  }
  expect(readTo).toBe(chain.head);
  // One call a poll, and a second one only now and then, for the blocks left behind.
  expect(chain.served.length).toBeLessThan(400);

  // The node that answered lagged: the execution shows up in a block that was read before.
  chain.executedIn = chain.head - 50;
  await vi.advanceTimersByTimeAsync(8_000);
  expect(outcome).toEqual({ hash: ONCHAIN });
});

it("finds an execution in the blocks whose logs could not be read", async () => {
  const chain = limitedChain();
  const outcome = await startWait(chain);
  chain.head = 25_000;
  await vi.advanceTimersByTimeAsync(8_000);

  chain.isDown = true;
  chain.executedIn = 25_001;
  chain.head = 60_000;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(outcome).toEqual({});

  chain.isDown = false;
  await vi.advanceTimersByTimeAsync(8_000);
  expect(outcome).toEqual({ hash: ONCHAIN });
  expect(chain.refused).toBe(0);
});

it("reads no further range once the wait is stopped", async () => {
  const chain = limitedChain();
  const outcome = await startWait(chain);
  const before = chain.served.length;

  chain.head = 100_000;
  chain.onLogs = () => safeWaitState.stop();
  await vi.advanceTimersByTimeAsync(60_000);

  expect(outcome.error).toHaveProperty("name", "SafeWaitStoppedError");
  expect(chain.served).toHaveLength(before + 1);
});

it("finds a recent execution when older logs require archive access", async () => {
  const chain = limitedChain();
  chain.maxAge = 10_000;
  const outcome = await startWait(chain);

  // The page resumes after a long sleep, and the Safe executes in a readable recent block.
  chain.head = 20_102;
  chain.executedIn = 20_102;
  await vi.advanceTimersByTimeAsync(8_000);

  expect(outcome).toEqual({ hash: ONCHAIN });
});

it("finds an execution the page slept through while still older logs are refused", async () => {
  const chain = limitedChain();
  chain.maxAge = 10_000;
  const outcome = await startWait(chain);
  chain.head = 20_000;
  await vi.advanceTimersByTimeAsync(8_000);
  expect(outcome).toEqual({});

  // A second sleep: its blocks are readable, those of the first are not.
  chain.executedIn = 22_000;
  chain.head = 28_000;
  await vi.advanceTimersByTimeAsync(8_000);

  expect(outcome).toEqual({ hash: ONCHAIN });
});

it("asks for refused logs again until the endpoint serves them", async () => {
  const chain = limitedChain();
  chain.maxAge = 10_000;
  const outcome = await startWait(chain);
  chain.executedIn = 101;
  chain.head = 40_000;
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(outcome).toEqual({});

  chain.maxAge = Number.POSITIVE_INFINITY;
  await vi.advanceTimersByTimeAsync(8_000);

  expect(outcome).toEqual({ hash: ONCHAIN });
});
