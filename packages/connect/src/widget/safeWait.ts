import { type Hex, hexToNumber, numberToHex } from "viem";

type RequestArguments = { method: string; params?: unknown };

type Eip1193Provider = {
  request(args: RequestArguments, ...rest: unknown[]): Promise<unknown>;
};

/** The part of a public client the wait reads through; a viem `PublicClient` fits. */
export type SafeWaitClient = Eip1193Provider;

type GetSafeWaitClient = (chainId: number) => SafeWaitClient | undefined;

type ExecutionLog = {
  address: string;
  topics: string[];
  data?: string;
  transactionHash: string;
};

/** `ExecutionSuccess(bytes32,uint256)` and `ExecutionFailure(bytes32,uint256)` of the Safe contract. */
const EXECUTION_SUCCESS = "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";
const EXECUTION_FAILURE = "0x23428b18acfb3ea64b08dc0c1d296ea9c09702c09083ca5272e64d115b687d23";

const POLL_INTERVAL_MS = 4_000;
/**
 * How many blocks one call reads at most. It stays well under what the registry's main endpoints
 * serve: publicnode refuses Ethereum blocks older than about 10,000, and Fluent's endpoints a range
 * above 100,000.
 */
const LOG_RANGE_BLOCKS = 2_000;

/** A send in its Safe wait; `hash` is what the wallet answered it with. */
export type SafeWait = { readonly hash: string };

let waits: readonly (SafeWait & { stop(): void })[] = [];
const listeners = new Set<() => void>();

function setWaits(next: typeof waits) {
  waits = next;
  for (const listener of listeners) listener();
}

/**
 * The page's sends that are in a Safe wait, in the shape `useSyncExternalStore` takes. `stop()`
 * ends every wait: each pending request rejects with the code of a refusal in the wallet. The Safe
 * may still execute what it was sent.
 */
export const safeWaitState = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): readonly SafeWait[] => waits,
  stop() {
    for (const wait of waits) wait.stop();
  },
};

/** Reports whether `error` is that of a stopped Safe wait, or wraps it as viem wraps a wallet's. */
export function isSafeWaitStoppedError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth += 1) {
    // The cast holds for any object: both properties are read as `unknown`.
    const { name, cause } = current as { name?: unknown; cause?: unknown };
    if (name === "SafeWaitStoppedError") return true;
    current = cause;
  }
  return false;
}

/** What a wait has read of the chain's logs, and whether it ended. */
type WaitProgress = {
  /** The first of the newest blocks, which every poll reads up to the head. */
  recentFrom: number;
  /** The older ranges still to be read, both ends included, oldest first. */
  older: { from: number; to: number }[];
  isOver: boolean;
};

async function readHead(client: SafeWaitClient): Promise<number> {
  // The cast is checked by the conversion, which throws for anything but a hex number.
  return hexToNumber((await client.request({ method: "eth_blockNumber" })) as Hex);
}

/** Returns the Safe's execution event that names the returned hash, if these blocks hold it. */
async function readExecutionLog(
  client: SafeWaitClient,
  safe: string,
  returnedHash: string,
  fromBlock: number,
  toBlock: number | "latest",
): Promise<ExecutionLog | undefined> {
  const logs = await client.request({
    method: "eth_getLogs",
    params: [
      {
        address: safe,
        fromBlock: numberToHex(fromBlock),
        toBlock: toBlock === "latest" ? toBlock : numberToHex(toBlock),
        topics: [[EXECUTION_SUCCESS, EXECUTION_FAILURE]],
      },
    ],
  });

  // The filter is checked again here: not every node applies it. An answer the cast is wrong
  // about throws here, which the caller takes for a failed call.
  return (logs as ExecutionLog[]).find((candidate) => {
    const topic = candidate.topics[0]?.toLowerCase();
    // Safe v1.4.1 and v1.5.0 index txHash; v1.3.0 puts it in the first word of the data.
    const txHash = candidate.topics[1] ?? candidate.data?.slice(0, 66);
    return (
      candidate.address.toLowerCase() === safe.toLowerCase() &&
      (topic === EXECUTION_SUCCESS || topic === EXECUTION_FAILURE) &&
      txHash?.toLowerCase() === returnedHash.toLowerCase()
    );
  });
}

/**
 * Looks for the execution event in the newest blocks, then in the older ones still to be read, from
 * the newest down: an endpoint that refuses old blocks hides only those. Throws when a call fails;
 * a later poll asks for its blocks again.
 */
async function findExecutionLog(
  client: SafeWaitClient,
  safe: string,
  returnedHash: string,
  progress: WaitProgress,
): Promise<ExecutionLog | undefined> {
  const { recentFrom, older } = progress;
  const head = await readHead(client);
  const isFull = head - recentFrom >= LOG_RANGE_BLOCKS;
  const from = isFull ? head - LOG_RANGE_BLOCKS / 2 + 1 : recentFrom;
  const recent = await readExecutionLog(client, safe, returnedHash, from, "latest");
  if (recent) return recent;
  if (isFull) {
    // Read once more, now that they are far behind the head: the page may have slept through them,
    // and a node that lagged or a reorg may have hidden the event.
    older.push({ from: recentFrom, to: from - 1 });
    progress.recentFrom = from;
  }

  while (!progress.isOver) {
    const range = older.at(-1);
    if (!range) break;
    const start = Math.max(range.from, range.to - LOG_RANGE_BLOCKS + 1);
    const log = await readExecutionLog(client, safe, returnedHash, start, range.to);
    if (log) return log;
    range.to = start - 1;
    if (range.to < range.from) older.pop();
  }
  return undefined;
}

/**
 * Reads what the chain says of the returned hash now: executed as `hash`, executed and failed, or
 * nothing yet. A call that fails says nothing.
 */
async function readExecution(
  client: SafeWaitClient,
  safe: string,
  returnedHash: string,
  progress: WaitProgress,
): Promise<{ hash: string } | { failed: true } | undefined> {
  const [receipt, log] = await Promise.all([
    client
      .request({ method: "eth_getTransactionReceipt", params: [returnedHash] })
      .catch(() => null),
    findExecutionLog(client, safe, returnedHash, progress).catch(() => undefined),
  ]);

  if (log) {
    return log.topics[0]?.toLowerCase() === EXECUTION_SUCCESS
      ? { hash: log.transactionHash }
      : { failed: true };
  }
  if (!receipt) return undefined;
  // A Safe that needs one signature, or another contract wallet, answers with an on-chain hash. The
  // Safe's event then names the proposal instead, and its failure need not revert the transaction.
  // The cast is of a node's receipt, whose logs have the shape `eth_getLogs` answers with.
  const failed = (receipt as { logs?: ExecutionLog[] }).logs?.some(
    ({ address, topics }) =>
      address.toLowerCase() === safe.toLowerCase() &&
      topics[0]?.toLowerCase() === EXECUTION_FAILURE,
  );
  return failed ? { failed: true } : { hash: returnedHash };
}

/** Polls, with no time limit, until the Safe executes the returned hash or the wait is stopped. */
function waitForExecution(
  client: SafeWaitClient,
  safe: string,
  returnedHash: string,
  fromBlock: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const progress: WaitProgress = { recentFrom: fromBlock, older: [], isOver: false };

    const end = (settle: () => void) => {
      progress.isOver = true;
      clearTimeout(timer);
      setWaits(waits.filter((wait) => wait !== entry));
      settle();
    };

    const entry = {
      hash: returnedHash,
      stop: () =>
        end(() =>
          reject(
            // 4001 is EIP-1193's "rejected by the user": callers return to their start.
            Object.assign(
              new Error("Stopped waiting. The Safe may still execute the transaction."),
              { code: 4001, name: "SafeWaitStoppedError" },
            ),
          ),
        ),
    };

    const poll = async () => {
      const execution = await readExecution(client, safe, returnedHash, progress);
      if (progress.isOver) {
        return;
      }
      if (!execution) {
        timer = setTimeout(poll, POLL_INTERVAL_MS);
        return;
      }
      end(() =>
        "hash" in execution
          ? resolve(execution.hash)
          : reject(new Error("The Safe executed the transaction, but it failed")),
      );
    };

    setWaits([...waits, entry]);
    poll();
  });
}

/** Returns the client of the wallet's chain and that chain's head block. */
async function readBeforeSend(inner: Eip1193Provider, getClient: GetSafeWaitClient) {
  // WalletConnect answers eth_chainId with a number, injected wallets with a hex string.
  const client = getClient(Number(await inner.request({ method: "eth_chainId" })));
  return client && { client, fromBlock: await readHead(client) };
}

const wrappedProviders = new WeakMap<object, object>();

/**
 * Returns `inner` with an `eth_sendTransaction` that resolves with an on-chain hash for a Safe too.
 *
 * A Safe that needs more than one signature answers a send with the hash of a proposal, which no
 * node has a receipt for. For a sender with contract code the request therefore stays pending
 * until that proposal is executed, and resolves with the hash of the transaction that executed it.
 * Throws an `Error` when the execution failed, and one `isSafeWaitStoppedError` recognises when the
 * wait is stopped. When the chain cannot be read around the send, the wallet's answer is returned
 * as it is.
 *
 * Every other request, and every other member, is the inner provider's. One inner provider has one
 * wrapper, which keeps the first `getClient` it was given.
 */
export function withSafeWait<Provider extends Eip1193Provider>(
  inner: Provider,
  getClient: GetSafeWaitClient,
): Provider {
  const existing = wrappedProviders.get(inner);
  if (existing) {
    // The cast holds: the map keeps under each provider the wrapper made of it below.
    return existing as Provider;
  }

  const request = async (args: RequestArguments, ...rest: unknown[]) => {
    if (args.method !== "eth_sendTransaction") {
      return inner.request(args, ...rest);
    }

    // Read first, so no execution can land before the block the wait queries from. A failure
    // here must not cost the person the send: without it the wallet's answer is returned.
    const before = await readBeforeSend(inner, getClient).catch(() => undefined);
    const returnedHash = await inner.request(args, ...rest);
    // The cast narrows nothing: `from` stays `unknown` until the check below.
    const from = (args.params as [{ from?: unknown }] | undefined)?.[0]?.from;
    if (!before || typeof returnedHash !== "string" || typeof from !== "string") {
      return returnedHash;
    }

    const code = await before.client
      .request({ method: "eth_getCode", params: [from, "latest"] })
      .catch(() => "0x");
    // No code, or an EIP-7702 delegation: an ordinary account, whose hash is on-chain already.
    if (typeof code !== "string" || code === "0x" || code.toLowerCase().startsWith("0xef0100")) {
      return returnedHash;
    }

    return waitForExecution(before.client, from, returnedHash, before.fromBlock);
  };

  const wrapped = new Proxy(inner, {
    get(target, property) {
      if (property === "request") {
        return request;
      }
      // Bound to the inner provider: its methods were written to run on it, not on a proxy.
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  wrappedProviders.set(inner, wrapped);
  return wrapped;
}
