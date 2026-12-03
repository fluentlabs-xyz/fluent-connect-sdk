/**
 * @vitest-environment jsdom
 *
 * The widget, end to end, for an External wallet that is a Safe connected through WalletConnect:
 * the Safe answers a send with the hash of a proposal, and a Batch operation goes on only once
 * the Safe has executed it on chain. While it waits the widget says so, and the person can stop
 * following the transaction. AppKit, its wagmi adapter, wagmi and viem run for real.
 *
 * Fakes:
 * - Privy, `@privy-io/react-auth@2.25.0`, from `test/fakes/fluentId`, with nobody signed in;
 * - the WalletConnect provider, `@walletconnect/universal-provider@2.21.0`, with a Safe's session,
 *   handed to the real `createAppKit` of `@reown/appkit@1.8.20` in its `universalProvider` option;
 * - `fetch`: Fluent testnet's JSON-RPC endpoint as the registry lists it, holding the Safe's code,
 *   its execution logs and their receipts; any other request gets an empty answer.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, numberToHex, type Hash } from "viem";

import { resetBoundary } from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import { getFluentChainForNetwork } from "../core/network";
import { FluentWidget, type FluentWidgetRenderContext } from "./FluentWidget";

// The whole widget and AppKit boot per case; under the full parallel suite that can pass
// Vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const SAFE = getAddress("0x6fd2705066f76c834814ce23018fd403cc95d0c9");
const TARGET = getAddress("0x00000000000000000000000000000000000000aa");
const FLUENT = getFluentChainForNetwork("testnet");
const SEPOLIA_ID = 11155111;
const EXECUTION_SUCCESS = "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";

const word = (digit: string): Hash => `0x${digit.repeat(64)}`;
/** What the Safe answers the first, second, … send with. */
const PROPOSALS = [word("a"), word("b")];
/** The transactions that execute those proposals on chain. */
const EXECUTIONS = [word("1"), word("2")];

const TITLE = "Transaction sent to your Safe";
const STOP = "Stop tracking";
/** jsdom has no `showPopover()`, so it reports what the open toast layer holds as hidden. */
const inToastLayer = { name: STOP, hidden: true };

/** The WalletConnect provider of the page: AppKit holds one, so every case shares it. */
const wallet = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const state = {
    defaultChain: "eip155:20994",
    /** The transactions the wallet was asked to send, in order. */
    sends: [] as { from: string; to: string; data?: string }[],
    proposals: [] as string[],
  };
  const on = (event: string, listener: (...args: unknown[]) => void) => {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
  };
  const off = (event: string, listener: (...args: unknown[]) => void) => {
    listeners.get(event)?.delete(listener);
  };
  const provider = {
    events: { setMaxListeners() {} },
    on,
    once: on,
    off,
    removeListener: off,
    session: undefined as unknown,
    setDefaultChain(chain: string) {
      state.defaultChain = chain;
    },
    async connect() {
      return provider.session;
    },
    async disconnect() {
      provider.session = undefined;
    },
    async request({ method, params }: { method: string; params?: unknown }) {
      if (method === "eth_chainId") return Number(state.defaultChain.split(":")[1]);
      if (method === "wallet_switchEthereumChain") {
        const [{ chainId }] = params as [{ chainId: string }];
        state.defaultChain = `eip155:${Number(chainId)}`;
        return null;
      }
      if (method === "eth_sendTransaction") {
        const [transaction] = params as [(typeof state.sends)[number]];
        state.sends.push(transaction);
        return state.proposals[state.sends.length - 1];
      }
      throw new Error(`the Safe has no answer for ${method}`);
    },
  };
  return { provider, state };
});

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);

vi.mock("@reown/appkit/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@reown/appkit/react")>();
  return {
    ...actual,
    createAppKit: (options: Parameters<typeof actual.createAppKit>[0]) =>
      // Safe: AppKit and its wagmi adapter call only the members the fake has.
      actual.createAppKit({
        ...options,
        universalProvider: wallet.provider,
      } as unknown as typeof options),
  };
});

/** Fluent testnet as its RPC endpoint reports it. */
const chain = {
  head: 100,
  /** How often the widget has looked for an execution. */
  polls: 0,
  logs: [] as { blockNumber: number; topics: string[]; transactionHash: string }[],
  /** The Safe executes a proposal: its event and the receipt appear in the same block. */
  execute(proposal: string, transactionHash: string) {
    chain.head += 1;
    chain.logs.push({
      blockNumber: chain.head,
      topics: [EXECUTION_SUCCESS, proposal],
      transactionHash,
    });
  },
};

function answerChain(method: string, params: unknown[]): unknown {
  const asLog = (log: (typeof chain.logs)[number]) => ({
    ...log,
    address: SAFE.toLowerCase(),
    blockNumber: numberToHex(log.blockNumber),
    blockHash: word("e"),
    data: `0x${"0".repeat(64)}`,
    logIndex: "0x0",
    transactionIndex: "0x0",
    removed: false,
  });
  switch (method) {
    case "eth_chainId":
      return numberToHex(FLUENT.id);
    case "eth_blockNumber":
      return numberToHex(chain.head);
    case "eth_getCode":
      return String(params[0]).toLowerCase() === SAFE.toLowerCase() ? "0x6080604052" : "0x";
    case "eth_getLogs": {
      chain.polls += 1;
      const [{ fromBlock }] = params as [{ fromBlock: string }];
      return chain.logs.filter((log) => log.blockNumber >= Number(fromBlock)).map(asLog);
    }
    case "eth_getTransactionReceipt": {
      const log = chain.logs.find(({ transactionHash }) => transactionHash === params[0]);
      return log
        ? {
            transactionHash: log.transactionHash,
            transactionIndex: "0x0",
            blockHash: word("e"),
            blockNumber: numberToHex(log.blockNumber),
            from: TARGET,
            to: SAFE,
            cumulativeGasUsed: "0x1",
            gasUsed: "0x1",
            contractAddress: null,
            logs: [asLog(log)],
            logsBloom: `0x${"0".repeat(512)}`,
            status: "0x1",
            type: "0x2",
            effectiveGasPrice: "0x1",
          }
        : null;
    }
    default:
      return "0x0";
  }
}

const config: FluentWidgetConfig = {
  appId: `app_${"5afe".repeat(8)}`,
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
  disableAnalytics: true,
};

/** Mounts the widget as a page load with the Safe's session stored, once it can send. */
async function mountWithSafe() {
  let context: FluentWidgetRenderContext | undefined;
  render(
    <FluentWidget
      config={config}
      renderHome={(next) => {
        context = next;
        return null;
      }}
    />,
  );
  const current = () => {
    if (!context) throw new Error("the widget has not rendered its App content");
    return context;
  };
  await vi.waitFor(
    () =>
      expect(current().widget.account).toMatchObject({
        address: SAFE,
        type: "eoa",
        executionReady: true,
      }),
    { timeout: 40_000 },
  );
  return current;
}

/** Executes a Batch operation of `calls` calls and keeps how it ended. */
function execute(context: FluentWidgetRenderContext, calls: number) {
  const outcome: {
    result?: Awaited<ReturnType<ReturnType<typeof context.widget.createBatchOp>["execute"]>>;
    error?: unknown;
  } = {};
  context.widget
    .createBatchOp({
      calls: Array.from({ length: calls }, (_, index) => ({
        to: TARGET,
        data: numberToHex(index + 1, { size: 4 }),
      })),
    })
    .execute()
    .then(
      (result) => {
        outcome.result = result;
      },
      (error: unknown) => {
        outcome.error = error;
      },
    );
  return outcome;
}

/** The page's `Stop tracking` button, once there is one. */
async function stopButton(query: { name: string; hidden?: boolean }): Promise<HTMLElement> {
  await vi.waitFor(() => expect(screen.queryAllByRole("button", query)).toHaveLength(1));
  return screen.getByRole("button", query);
}

const sent = (count: number) =>
  vi.waitFor(() => expect(wallet.state.sends).toHaveLength(count), { timeout: 10_000 });

beforeEach(() => {
  resetBoundary({ signedIn: false });
  chain.head = 100;
  chain.polls = 0;
  chain.logs = [];
  wallet.state.sends = [];
  wallet.state.proposals = PROPOSALS;
  const chains = [`eip155:${FLUENT.id}`, `eip155:${SEPOLIA_ID}`];
  wallet.provider.session = {
    topic: "safe-session",
    peer: { metadata: { name: "Safe{Wallet}", description: "", url: "", icons: [] } },
    namespaces: {
      eip155: { chains, accounts: chains.map((id) => `${id}:${SAFE}`), methods: [], events: [] },
    },
  };
  // What a page that connected the Safe leaves behind: AppKit's saved connector, and the chains
  // its wagmi connector asked the session for, without which it ends the session as stale.
  localStorage.setItem("@appkit/eip155:connected_connector_id", "walletConnect");
  localStorage.setItem("@appkit/connection_status", "connected");
  localStorage.setItem(
    "wagmi.walletConnect.requestedChains",
    JSON.stringify([FLUENT.id, SEPOLIA_ID]),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "object" && "url" in input ? input.url : String(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const isFluent = FLUENT.rpcUrls.default.http.some((rpc) => url.startsWith(rpc));
      const result = isFluent && body?.method ? answerChain(body.method, body.params ?? []) : "0x0";
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? 1, result }), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  // A case that failed half way leaves its wait on the page, where the next one would find it.
  for (const button of screen.queryAllByRole("button", inToastLayer)) fireEvent.click(button);
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the widget with a Safe connected through WalletConnect", () => {
  it("shows the wait and a Stop tracking button until the Safe has executed", async () => {
    const context = await mountWithSafe();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByRole("button", inToastLayer)).toBeNull();

    const outcome = execute(context(), 1);
    await sent(1);

    await stopButton(inToastLayer);
    expect(screen.queryAllByText(TITLE)).toHaveLength(1);

    // Both stay for as long as the request is pending, not only when it starts.
    const polls = chain.polls;
    await vi.waitFor(() => expect(chain.polls).toBeGreaterThan(polls + 1), { timeout: 20_000 });
    expect(outcome).toEqual({});
    expect(screen.queryAllByText(TITLE)).toHaveLength(1);
    expect(screen.queryAllByRole("button", inToastLayer)).toHaveLength(1);

    await act(async () => chain.execute(PROPOSALS[0]!, EXECUTIONS[0]!));
    await vi.waitFor(() => expect(outcome.result).toBeDefined(), { timeout: 10_000 });
    await vi.waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(screen.queryByRole("button", inToastLayer)).toBeNull();
  });

  it("rejects the send and removes the wait when Stop tracking is pressed", async () => {
    const context = await mountWithSafe();
    const outcome = execute(context(), 1);
    await sent(1);

    fireEvent.click(await stopButton(inToastLayer));

    await vi.waitFor(() => expect(outcome.error).toBeInstanceOf(Error));
    const names: unknown[] = [];
    for (let error = outcome.error; error instanceof Error; error = error.cause) {
      names.push(error.name);
    }
    expect(names).toContain("SafeWaitStoppedError");
    await vi.waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(screen.queryByRole("button", inToastLayer)).toBeNull();
  });

  it("resolves a Batch operation with one on-chain hash per call in call order", async () => {
    const context = await mountWithSafe();
    const outcome = execute(context(), 2);

    await sent(1);
    await act(async () => chain.execute(PROPOSALS[0]!, EXECUTIONS[0]!));
    // The second call is proposed only once the first is executed.
    await sent(2);
    expect(outcome).toEqual({});
    await act(async () => chain.execute(PROPOSALS[1]!, EXECUTIONS[1]!));

    await vi.waitFor(() => expect(outcome.result).toBeDefined(), { timeout: 10_000 });
    expect(outcome.result?.hashes).toEqual(EXECUTIONS);
    expect(outcome.result?.hash).toBe(EXECUTIONS[1]);
    expect(wallet.state.sends.map(({ data }) => data)).toEqual(["0x00000001", "0x00000002"]);
  });

  it("keeps Stop tracking within reach while the account drawer is open", async () => {
    const context = await mountWithSafe();
    act(() => context().openAccount());
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="drawer-popup"][data-open]')).not.toBeNull(),
    );

    const outcome = execute(context(), 1);
    await sent(1);

    // The open drawer makes everything outside its top-layer dialog inert in a browser.
    const stop = await stopButton({ name: STOP });
    expect(stop.closest("dialog[data-fluent-top-layer][open]")).not.toBeNull();
    fireEvent.click(stop);
    await vi.waitFor(() => expect(outcome.error).toBeInstanceOf(Error));
  });
});
