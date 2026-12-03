// @vitest-environment node
/**
 * The wrapper that keeps a Safe's `eth_sendTransaction` open until the Safe has executed the
 * transaction on chain, and the wait state the widget shows meanwhile.
 *
 * Fakes:
 * - the wallet's EIP-1193 provider, as `@walletconnect/universal-provider@2.21.0` answers: a
 *   number for `eth_chainId`, and the hash a Safe hands back for `eth_sendTransaction`;
 * - the public client of the wallet's chain, the `request` of a `viem@2.52.0` `PublicClient`, over
 *   logs, receipts and code each case scripts; a node answers `eth_getLogs` in lower case;
 * - the clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SafeWaitModule = typeof import("./safeWait");
type Args = { method: string; params?: unknown };
type Tx = { from?: string; data?: string };
type Log = {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
  blockNumber: string;
};
type Filter = {
  address?: string | string[];
  fromBlock?: string;
  topics?: (string | string[] | null)[];
};

const EXECUTION_SUCCESS = "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";
const EXECUTION_FAILURE = "0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23";
const FAILURE_MESSAGE = "The Safe executed the transaction, but it failed";

// Checksummed, as a wallet sends it.
const SAFE = "0x6fd2705066f76c834814ce23018FD403Cc95d0c9";
const OTHER_CONTRACT = "0x00000000000000000000000000000000000000aa";
const SAFE_CODE = "0x608060405273ffffffffffffffffffffffffffffffffffffffff";
const DELEGATED_CODE = "0xef0100ff26b51fb5a6420453f362e26dc5e3d5adbfa208";
const PAYMENT = "0".repeat(64);
const BLOCK_BEFORE_SEND = 100;

const word = (digit: string) => `0x${digit.repeat(64)}`;
const hex = (value: number) => `0x${value.toString(16)}`;

/** What the wallet answers `eth_sendTransaction` with. */
const RETURNED_A = word("a");
const RETURNED_B = word("b");
const RETURNED_C = word("c");
const RETURNED_D = word("d");
/** The transactions the Safe executed on chain. */
const ONCHAIN_A = word("1");
const ONCHAIN_B = word("2");
const ONCHAIN_C = word("3");
const ONCHAIN_D = word("4");

let lib: SafeWaitModule;
/** Every request the wrapper makes, in order: `wallet <method>` or `chain <method>`. */
let trace: string[] = [];

beforeEach(async () => {
  trace = [];
  const loaded = await vi
    .importActual<SafeWaitModule>("./safeWait")
    .catch((): undefined => undefined);
  expect(loaded?.withSafeWait, "withSafeWait of ./safeWait").toBeTypeOf("function");
  lib = loaded!;
  vi.useFakeTimers();
});

afterEach(() => {
  // Ends every wait a test left pending, so no poll outlives its test.
  lib?.safeWaitState.stop();
  vi.useRealTimers();
});

/** Lets every answer arrive while the clock stands still, so no later poll can have run. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function track(promise: Promise<unknown>) {
  const outcome: { settled: boolean; value?: unknown; error?: unknown } = { settled: false };
  promise.then(
    (value) => Object.assign(outcome, { settled: true, value }),
    (error: unknown) => Object.assign(outcome, { settled: true, error }),
  );
  return outcome;
}

function matches(log: Log, filter: Filter): boolean {
  const addresses = [filter.address ?? []].flat().map((address) => address.toLowerCase());
  if (addresses.length > 0 && !addresses.includes(log.address)) return false;
  if (!(Number(log.blockNumber) >= Number(filter.fromBlock))) return false;
  return (filter.topics ?? []).every(
    (wanted, index) =>
      wanted === null || [wanted].flat().some((topic) => topic.toLowerCase() === log.topics[index]),
  );
}

/** A public client reduced to `request`, over a chain the test scripts. */
function fakeChain(code = SAFE_CODE) {
  const chain = {
    calls: [] as Args[],
    head: BLOCK_BEFORE_SEND,
    logs: [] as Log[],
    receipts: new Set<string>(),
    failing: new Set<string>(),
    /** Answer `eth_getLogs` with every log, whatever the filter asks for. */
    ignoresFilter: false,
    count: (method: string) => chain.calls.filter((call) => call.method === method).length,
    paramsOf: (method: string) =>
      chain.calls
        .filter((call) => call.method === method)
        .map((call) => (call.params ?? []) as unknown[]),
    emit(log: Omit<Log, "blockNumber">) {
      chain.head += 1;
      chain.logs.push({ ...log, blockNumber: hex(chain.head) });
    },
    client: {
      async request(args: Args): Promise<unknown> {
        chain.calls.push(args);
        trace.push(`chain ${args.method}`);
        if (chain.failing.has(args.method)) throw new Error(`${args.method} failed`);
        const params = (args.params ?? []) as unknown[];
        switch (args.method) {
          case "eth_blockNumber":
            return hex(chain.head);
          case "eth_getCode":
            return code;
          case "eth_getTransactionReceipt":
            return chain.receipts.has(String(params[0]))
              ? {
                  transactionHash: params[0],
                  status: "0x1",
                  logs: chain.logs.filter((log) => log.transactionHash === params[0]),
                }
              : null;
          case "eth_getLogs":
            return chain.ignoresFilter
              ? chain.logs
              : chain.logs.filter((log) => matches(log, params[0] as Filter));
          default:
            throw new Error(`unexpected ${args.method}`);
        }
      },
    },
  };
  return chain;
}

/** The inner provider: answers `eth_chainId` and `eth_sendTransaction`. */
function fakeWallet(options: { chainId?: unknown; send?: (tx: Tx) => unknown } = {}) {
  const wallet = {
    calls: [] as Args[],
    errors: new Map<string, unknown>(),
    async request(args: Args): Promise<unknown> {
      wallet.calls.push(args);
      trace.push(`wallet ${args.method}`);
      if (wallet.errors.has(args.method)) throw wallet.errors.get(args.method);
      if (args.method === "eth_chainId") return options.chainId ?? 1;
      if (args.method === "eth_sendTransaction") {
        const [tx] = args.params as [Tx];
        return options.send ? options.send(tx) : RETURNED_A;
      }
      throw new Error(`unexpected ${args.method}`);
    },
  };
  return wallet;
}

const sendArgs = (data = "0x"): Args => ({
  method: "eth_sendTransaction",
  params: [{ from: SAFE, to: OTHER_CONTRACT, data, value: "0x0" }],
});

/** Sends through a wrapped `wallet` whose chain is `chain`, and keeps how the request ended. */
const send = (chain: ReturnType<typeof fakeChain>, wallet = fakeWallet()) =>
  track(lib.withSafeWait(wallet, () => chain.client).request(sendArgs()));

/** Safe v1.4.1 and v1.5.0: `txHash` is indexed. */
const indexedLog = (
  topic: string,
  safeTxHash: string,
  transactionHash: string,
  address = SAFE.toLowerCase(),
) => ({ address, topics: [topic, safeTxHash], data: `0x${PAYMENT}`, transactionHash });

/** Safe v1.3.0: `txHash` is the first word of the data. */
const dataLog = (topic: string, safeTxHash: string, transactionHash: string) => ({
  address: SAFE.toLowerCase(),
  topics: [topic],
  data: `${safeTxHash}${PAYMENT}`,
  transactionHash,
});

const pendingHashes = () => lib.safeWaitState.getSnapshot().map((wait) => wait.hash);

describe("a send from a Safe", () => {
  it("resolves with the hash of the transaction whose ExecutionSuccess log indexes the returned hash", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    // Another transaction of the same Safe executes first.
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_B, ONCHAIN_B));
    await advance(8_000);
    expect(outcome).toEqual({ settled: false });
    expect(String(chain.paramsOf("eth_getCode")[0]?.[0]).toLowerCase()).toBe(SAFE.toLowerCase());

    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });
  });

  it("resolves with the hash of the transaction whose ExecutionSuccess log carries the returned hash in its data", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    chain.emit(dataLog(EXECUTION_SUCCESS, RETURNED_B, ONCHAIN_B));
    await advance(8_000);
    expect(outcome).toEqual({ settled: false });

    chain.emit(dataLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });
  });

  it("resolves with the returned hash once that hash has a receipt", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    await advance(8_000);
    expect(outcome).toEqual({ settled: false });
    expect(chain.paramsOf("eth_getTransactionReceipt")[0]).toEqual([RETURNED_A]);

    // A Safe with threshold 1, or another contract wallet: the returned hash is on chain, and no
    // execution event names it.
    chain.receipts.add(RETURNED_A);
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    expect(chain.logs).toEqual([]);
  });

  it("rejects when the receipt of the returned hash holds the Safe's ExecutionFailure", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    chain.emit(indexedLog(EXECUTION_FAILURE, RETURNED_B, RETURNED_A));
    chain.receipts.add(RETURNED_A);
    await advance(8_000);

    expect(outcome.error).toMatchObject({ message: FAILURE_MESSAGE });
  });

  it("resolves when the receipt of the returned hash holds an ExecutionFailure of another address", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    chain.emit(indexedLog(EXECUTION_FAILURE, RETURNED_B, RETURNED_A, OTHER_CONTRACT));
    chain.receipts.add(RETURNED_A);
    await advance(8_000);

    expect(outcome.value).toBe(RETURNED_A);
  });

  it("stays pending on an ExecutionSuccess log of another address that names the returned hash", async () => {
    const chain = fakeChain();
    chain.ignoresFilter = true;
    const outcome = send(chain);
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_B, OTHER_CONTRACT));

    await advance(12_000);
    expect(chain.count("eth_getLogs")).toBeGreaterThanOrEqual(2);
    expect(outcome).toEqual({ settled: false });

    // The wait is alive: the sender's own log ends it, with its own hash.
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });
  });

  it("stays pending while eth_getLogs fails", async () => {
    const chain = fakeChain();
    chain.failing.add("eth_getLogs");
    const outcome = send(chain);

    await advance(20_000);
    expect(chain.count("eth_getLogs")).toBeGreaterThanOrEqual(2);
    expect(outcome).toEqual({ settled: false });
  });

  it("asks again from the block read before the send after eth_getLogs fails", async () => {
    const chain = fakeChain();
    chain.failing.add("eth_getLogs");
    const outcome = send(chain);

    await advance(8_000);
    const failed = chain.count("eth_getLogs");
    expect(failed).toBeGreaterThanOrEqual(1);
    const blockRead = trace.indexOf("chain eth_blockNumber");
    expect(blockRead).toBeGreaterThanOrEqual(0);
    expect(blockRead).toBeLessThan(trace.indexOf("wallet eth_sendTransaction"));

    // The Safe executes and the chain moves on while the query fails: a poll that started from
    // the new head would miss the execution.
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    chain.head += 50;
    chain.failing.delete("eth_getLogs");
    await advance(8_000);
    const next = chain.paramsOf("eth_getLogs")[failed]?.[0] as Filter | undefined;
    expect(Number(next?.fromBlock)).toBe(BLOCK_BEFORE_SEND);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });
  });

  it("is still pending after 30 minutes with neither an execution event nor a receipt", async () => {
    const chain = fakeChain();
    const outcome = send(chain);

    await advance(30 * 60_000);
    expect(outcome).toEqual({ settled: false });

    // Still waiting, not dead: a late execution ends it.
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });
  });

  it.each([
    ["indexes", indexedLog],
    ["carries in its data", dataLog],
  ])("rejects when an ExecutionFailure log %s the returned hash", async (_where, failureLog) => {
    const chain = fakeChain();
    const outcome = send(chain);

    chain.emit(failureLog(EXECUTION_FAILURE, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome.settled).toBe(true);
    expect(outcome.error).toBeInstanceOf(Error);
    expect((outcome.error as Error).message).toBe(FAILURE_MESSAGE);
    // 4001 is a rejection by the person, which this is not.
    expect(outcome.error).not.toHaveProperty("code", 4001);
  });

  it("resolves two pending sends each with the transaction that executed its own returned hash", async () => {
    const chain = fakeChain();
    const returned = new Map([
      ["0x0a", RETURNED_A],
      ["0x0b", RETURNED_B],
      ["0x0c", RETURNED_C],
      ["0x0d", RETURNED_D],
    ]);
    const provider = lib.withSafeWait(
      fakeWallet({ send: (tx) => returned.get(tx.data ?? "") }),
      () => chain.client,
    );

    // Both execute between two polls, the later send first, so one answer holds both logs.
    const first = track(provider.request(sendArgs("0x0a")));
    const second = track(provider.request(sendArgs("0x0b")));
    await advance(8_000);
    expect([first, second]).toEqual([{ settled: false }, { settled: false }]);
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_B, ONCHAIN_B));
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(first).toEqual({ settled: true, value: ONCHAIN_A });
    expect(second).toEqual({ settled: true, value: ONCHAIN_B });

    // One executes while the other still collects signatures.
    const third = track(provider.request(sendArgs("0x0c")));
    const fourth = track(provider.request(sendArgs("0x0d")));
    await advance(8_000);
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_D, ONCHAIN_D));
    await advance(8_000);
    expect(third).toEqual({ settled: false });
    expect(fourth).toEqual({ settled: true, value: ONCHAIN_D });
    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_C, ONCHAIN_C));
    await advance(8_000);
    expect(third).toEqual({ settled: true, value: ONCHAIN_C });
  });

  it("reads code, receipts and logs on the chain the wallet named before the send", async () => {
    const fluentId = 25363;
    const fluent = fakeChain();
    const elsewhere = fakeChain();
    let chainId = fluentId;
    const wallet = fakeWallet({
      send: () => {
        // The wallet moves on once it has the transaction: the send stays on its own chain.
        chainId = 1;
        return RETURNED_A;
      },
    });
    const request = wallet.request;
    wallet.request = async (args) =>
      args.method === "eth_chainId" ? request(args).then(() => chainId) : request(args);
    const outcome = track(
      lib
        .withSafeWait(wallet, (id) => (id === fluentId ? fluent.client : elsewhere.client))
        .request(sendArgs()),
    );

    await advance(8_000);
    fluent.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A));
    await advance(8_000);
    expect(outcome).toEqual({ settled: true, value: ONCHAIN_A });

    const chainIdAsked = trace.indexOf("wallet eth_chainId");
    expect(chainIdAsked).toBeGreaterThanOrEqual(0);
    expect(chainIdAsked).toBeLessThan(trace.indexOf("wallet eth_sendTransaction"));
    expect(elsewhere.calls).toEqual([]);
    for (const method of ["eth_getCode", "eth_getTransactionReceipt", "eth_getLogs"]) {
      expect(fluent.count(method), method).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("a send from an account that is not a contract", () => {
  it("resolves with the returned hash before any poll when the sender has no code", async () => {
    const chain = fakeChain("0x");
    const outcome = send(chain);

    await settle();
    expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    expect(chain.count("eth_getCode")).toBe(1);
    expect(chain.count("eth_getTransactionReceipt")).toBe(0);
  });

  it("makes no eth_getLogs call when the sender has no code", async () => {
    const chain = fakeChain("0x");
    const outcome = send(chain);

    await advance(60_000);
    expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    expect(chain.count("eth_getCode")).toBe(1);
    expect(chain.count("eth_getLogs")).toBe(0);
  });

  it("resolves with the returned hash before any poll when the sender's code is an EIP-7702 delegation", async () => {
    const chain = fakeChain(DELEGATED_CODE);
    const outcome = send(chain);

    await settle();
    expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    expect(chain.count("eth_getCode")).toBe(1);
    expect(chain.count("eth_getTransactionReceipt")).toBe(0);
    expect(chain.count("eth_getLogs")).toBe(0);
  });
});

describe("a send the wrapper cannot follow", () => {
  it("resolves with the returned hash before any poll when eth_getCode fails", async () => {
    const chain = fakeChain();
    chain.failing.add("eth_getCode");
    const outcome = send(chain);

    await settle();
    expect(chain.count("eth_getCode")).toBe(1);
    expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    expect(chain.count("eth_getTransactionReceipt")).toBe(0);
    expect(chain.count("eth_getLogs")).toBe(0);
  });

  it("still reaches the wallet when the chain cannot be read before it", async () => {
    const noChainId = fakeWallet();
    noChainId.errors.set("eth_chainId", new Error("eth_chainId failed"));
    const noBlock = fakeChain();
    noBlock.failing.add("eth_blockNumber");
    const unknownChain = track(lib.withSafeWait(fakeWallet(), () => undefined).request(sendArgs()));
    const outcomes = [send(fakeChain(), noChainId), send(noBlock), unknownChain];

    await settle();
    for (const outcome of outcomes) {
      expect(outcome).toEqual({ settled: true, value: RETURNED_A });
    }
    expect(pendingHashes()).toEqual([]);
  });

  it("rejects with the wallet's own error object when the wallet refuses", async () => {
    const wallet = fakeWallet();
    const rejection = { code: 4001, message: "User rejected the request." };
    wallet.errors.set("eth_sendTransaction", rejection);
    const outcome = send(fakeChain(), wallet);

    await settle();
    expect(outcome.settled).toBe(true);
    expect(outcome.error).toBe(rejection);
    expect(pendingHashes()).toEqual([]);
  });
});

describe("the rest of a wrapped provider", () => {
  it("passes every other method to the wallet and returns its answer", async () => {
    const answers = new Map<string, unknown>([
      ["eth_accounts", [SAFE]],
      ["eth_chainId", 1],
      ["personal_sign", { signature: "0x01" }],
      ["wallet_switchEthereumChain", null],
      ["eth_getTransactionReceipt", { transactionHash: ONCHAIN_A }],
    ]);
    const refusal = { code: 4902, message: "Unrecognized chain" };
    const calls: unknown[][] = [];
    const inner = {
      // `@walletconnect/universal-provider` takes a chain and an expiry after the request.
      async request(...args: [Args, ...unknown[]]): Promise<unknown> {
        calls.push(args);
        if (!answers.has(args[0].method)) throw refusal;
        return answers.get(args[0].method);
      },
    };
    const getClient = vi.fn(() => fakeChain().client);
    const provider = lib.withSafeWait(inner, getClient);

    for (const [method, answer] of answers) {
      const args: Args = { method, params: [{ from: SAFE }] };
      expect(await provider.request(args, "eip155:1", 300)).toBe(answer);
      expect(calls.at(-1)).toEqual([args, "eip155:1", 300]);
      expect(calls.at(-1)?.[0]).toBe(args);
    }
    const refused: Args = { method: "wallet_addEthereumChain", params: [{}] };
    await expect(provider.request(refused)).rejects.toBe(refusal);

    expect(calls).toHaveLength(answers.size + 1);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("runs the wallet's other members on the wallet itself and reads them live", () => {
    const calls: { receiver: unknown; args: unknown[] }[] = [];
    const inner = {
      session: { topic: "t1" } as { topic: string } | undefined,
      on(...args: unknown[]) {
        calls.push({ receiver: this, args });
        return "subscribed";
      },
      async request(): Promise<unknown> {
        return null;
      },
    };
    const wrapped = lib.withSafeWait(inner, () => fakeChain().client);
    const listener = () => {};

    expect(wrapped.on("display_uri", listener)).toBe("subscribed");
    expect(calls[0]?.receiver).toBe(inner);
    expect(calls[0]?.args).toEqual(["display_uri", listener]);
    expect(wrapped.session).toBe(inner.session);
    inner.session = undefined;
    expect(wrapped.session).toBeUndefined();
  });

  it("is one object per wallet provider, so a listener added through it can be removed through it", () => {
    const wallet = fakeWallet();
    const getClient = () => fakeChain().client;
    const wrapped = lib.withSafeWait(wallet, getClient);

    expect(wrapped).not.toBe(wallet);
    expect(lib.withSafeWait(wallet, getClient)).toBe(wrapped);
    expect(lib.withSafeWait(fakeWallet(), getClient)).not.toBe(wrapped);
  });
});

describe("the wait state", () => {
  it("rejects the pending send with code 4001 and the name SafeWaitStoppedError on stop", async () => {
    const chain = fakeChain();
    const outcome = send(chain);
    await advance(8_000);
    expect(outcome).toEqual({ settled: false });

    lib.safeWaitState.stop();
    await settle();
    expect(outcome.settled).toBe(true);
    expect(outcome.error).toMatchObject({ code: 4001, name: "SafeWaitStoppedError" });
    expect(pendingHashes()).toEqual([]);

    const polls = chain.count("eth_getLogs");
    await advance(20_000);
    expect(chain.count("eth_getLogs")).toBe(polls);
  });

  it.each<[string, (chain: ReturnType<typeof fakeChain>) => void]>([
    ["is executed", (chain) => chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_A, ONCHAIN_A))],
    ["fails", (chain) => chain.emit(indexedLog(EXECUTION_FAILURE, RETURNED_A, ONCHAIN_A))],
    ["has a receipt", (chain) => chain.receipts.add(RETURNED_A)],
    ["is stopped", () => lib.safeWaitState.stop()],
  ])("holds a send's returned hash until it %s and tells subscribers of both", async (_, end) => {
    const { safeWaitState } = lib;
    /** What a subscriber reads each time it is told of a change. */
    const told: string[][] = [];
    const unsubscribe = safeWaitState.subscribe(() => told.push(pendingHashes()));
    let answer = (_hash: string) => {};
    const chain = fakeChain();
    const idle = safeWaitState.getSnapshot();
    const outcome = send(
      chain,
      fakeWallet({ send: () => new Promise<string>((resolve) => (answer = resolve)) }),
    );

    // The person has not signed in the wallet yet: there is no hash to hold.
    await advance(8_000);
    expect(pendingHashes()).toEqual([]);
    // `useSyncExternalStore` renders without end over a snapshot that is new on every read.
    expect(safeWaitState.getSnapshot()).toBe(idle);
    expect(told).toEqual([]);

    answer(RETURNED_A);
    await settle();
    const held = safeWaitState.getSnapshot();
    expect(pendingHashes()).toEqual([RETURNED_A]);
    await advance(60_000);
    expect(safeWaitState.getSnapshot()).toBe(held);
    expect(told).toEqual([[RETURNED_A]]);
    expect(outcome).toEqual({ settled: false });

    end(chain);
    await advance(8_000);
    expect(outcome.settled).toBe(true);
    expect(pendingHashes()).toEqual([]);
    expect(told).toEqual([[RETURNED_A], []]);

    unsubscribe();
    send(fakeChain());
    await advance(8_000);
    expect(pendingHashes()).toEqual([RETURNED_A]);
    expect(told).toHaveLength(2);
  });

  it("holds a send's returned hash while another send starts and ends", async () => {
    const chain = fakeChain();
    const first = send(chain);
    await advance(8_000);
    const second = send(chain, fakeWallet({ send: () => RETURNED_B }));
    await advance(8_000);
    expect(pendingHashes()).toEqual([RETURNED_A, RETURNED_B]);

    chain.emit(indexedLog(EXECUTION_SUCCESS, RETURNED_B, ONCHAIN_B));
    await advance(8_000);
    expect(second.settled).toBe(true);
    expect(pendingHashes()).toEqual([RETURNED_A]);
    expect(first).toEqual({ settled: false });
  });

  it("has its stop error recognised under the errors viem wraps it in and no other rejection", async () => {
    const outcome = send(fakeChain());
    await advance(8_000);
    lib.safeWaitState.stop();
    await settle();

    expect(lib.isSafeWaitStoppedError(outcome.error)).toBe(true);
    const wrapped = new Error("transaction", {
      cause: new Error("User rejected the request.", { cause: outcome.error }),
    });
    expect(lib.isSafeWaitStoppedError(wrapped)).toBe(true);
    for (const other of [
      { name: "UserRejectedRequestError", code: 4001 },
      new Error(FAILURE_MESSAGE),
      "SafeWaitStoppedError",
      null,
      undefined,
    ]) {
      expect(lib.isSafeWaitStoppedError(other)).toBe(false);
    }
  });
});
