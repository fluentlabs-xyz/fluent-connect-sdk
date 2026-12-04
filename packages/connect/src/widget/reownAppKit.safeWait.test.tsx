/**
 * @vitest-environment jsdom
 *
 * The WalletConnect connector AppKit adds to the widget's wagmi config hands out a provider that
 * keeps a Safe's send open until the Safe has executed it, whichever adapter `reconnectOnMount`
 * selects. The wagmi adapter and its WalletConnect connector, `@reown/appkit-adapter-wagmi@1.8.20`,
 * run for real.
 *
 * Fakes:
 * - `createAppKit` of `@reown/appkit@1.8.20`: it keeps the adapter, and each case hands that
 *   adapter the WalletConnect provider, as AppKit does while it starts;
 * - the WalletConnect provider, `@walletconnect/universal-provider@2.21.0`, with a Safe behind it;
 * - `fetch`: the JSON-RPC endpoints the registry lists, each holding one Safe execution.
 */
import { cleanup, render } from "@testing-library/react";
import type { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numberToHex, type Chain } from "viem";

import { getFluentBridgeRoute } from "../bridge/route";
import { getFluentChainForNetwork } from "../core/network";
import { ReownProvider } from "./reownAppKit";

const SAFE = "0x6fd2705066f76c834814ce23018fd403cc95d0c9";
const EXECUTION_SUCCESS = "0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e";
const PROPOSAL = `0x${"a".repeat(64)}`;

const page = vi.hoisted(() => ({
  adapters: [] as unknown[],
  /** Where each JSON-RPC request went: the chain's id, or a URL the registry does not list. */
  asked: [] as (number | string)[],
}));

vi.mock("@reown/appkit/react", () => ({
  createAppKit: (options: { adapters: unknown[] }) => {
    page.adapters.push(...options.adapters);
    return {};
  },
}));

/** Every chain the widget sends on: each Network's own, and the one its Deposits leave from. */
const CHAINS = (["testnet", "mainnet"] as const).flatMap((network): Chain[] => [
  getFluentChainForNetwork(network),
  getFluentBridgeRoute(network)!.source,
]);

/** The transaction in which the Safe executes the proposal on one chain. */
const executionOn = (chainId: number) => numberToHex(chainId, { size: 32 });

type Adapter = InstanceType<typeof WagmiAdapter>;

/** A WalletConnect provider whose wallet, a Safe, is on `chainId`. */
function safeProvider(chainId: number) {
  return {
    events: { setMaxListeners() {} },
    on() {},
    removeListener() {},
    session: undefined,
    async request({ method }: { method: string; params?: unknown }): Promise<unknown> {
      if (method === "eth_chainId") return chainId;
      if (method === "eth_sendTransaction") return PROPOSAL;
      throw new Error(`the Safe has no answer for ${method}`);
    },
  };
}

/** Runs `mount`, which starts one AppKit, and returns the adapter the widget gave it. */
function startedBy(mount: () => void) {
  const before = page.adapters.length;
  mount();
  expect(page.adapters).toHaveLength(before + 1);
  const adapter = page.adapters[before] as Adapter;
  // AppKit sets the namespace as it initializes the adapter.
  adapter.namespace = "eip155";
  return adapter;
}

const startAppKit = (props: { reconnectOnMount?: boolean }) =>
  startedBy(() => render(<ReownProvider {...props}>app</ReownProvider>));

/** What the adapter's WalletConnect connector hands wagmi, once AppKit has given it `wallet`. */
async function connectorProvider(adapter: Adapter, wallet: ReturnType<typeof safeProvider>) {
  await adapter.setUniversalProvider(
    // Safe: the adapter and its connector call only the members the fake has.
    wallet as unknown as Parameters<Adapter["setUniversalProvider"]>[0],
  );
  const connector = adapter.wagmiConfig.connectors
    .filter(({ id }) => id === "walletConnect")
    .at(-1);
  return (await connector!.getProvider()) as ReturnType<typeof safeProvider>;
}

const sendThrough = (provider: ReturnType<typeof safeProvider>) =>
  provider.request({
    method: "eth_sendTransaction",
    params: [{ from: SAFE, to: SAFE, data: "0x", value: "0x0" }],
  });

beforeEach(() => {
  page.asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "object" && "url" in input ? input.url : String(input);
      const chain = CHAINS.find(({ rpcUrls }) =>
        rpcUrls.default.http.some((rpc) => new URL(rpc).href === new URL(url).href),
      );
      page.asked.push(chain?.id ?? url);
      if (!chain) throw new Error(`${url} is not an endpoint of the registry`);
      const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
      const answers: Record<string, unknown> = {
        eth_blockNumber: "0x64",
        eth_getCode: "0x6080604052",
        eth_getTransactionReceipt: null,
        eth_getLogs: [
          {
            address: SAFE,
            topics: [EXECUTION_SUCCESS, PROPOSAL],
            data: `0x${"0".repeat(64)}`,
            blockNumber: "0x65",
            transactionHash: executionOn(chain.id),
          },
        ],
      };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: answers[method] ?? null }), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the WalletConnect connector's provider", () => {
  it("waits for the Safe with reconnectOnMount unset", async () => {
    const wallet = safeProvider(11155111);
    const provider = await connectorProvider(startAppKit({}), wallet);

    expect(provider).not.toBe(wallet);
    expect(await sendThrough(provider)).toBe(executionOn(11155111));
  });

  it("waits for the Safe with reconnectOnMount set to true", async () => {
    const wallet = safeProvider(11155111);
    const provider = await connectorProvider(startAppKit({ reconnectOnMount: true }), wallet);

    expect(provider).not.toBe(wallet);
    expect(await sendThrough(provider)).toBe(executionOn(11155111));
  });

  // AppKit holds one WalletConnect provider per page, so an App that changes the Network goes on
  // with the one the first adapter received.
  it.each([
    { from: "testnet", to: "mainnet", disableAnalytics: false },
    // Adapters live as long as the page: the other analytics setting selects ones not yet started.
    { from: "mainnet", to: "testnet", disableAnalytics: true },
  ] as const)(
    "follows the Safe on every chain the widget sends on after a change from $from to $to",
    async ({ from, to, disableAnalytics }) => {
      let chainId = 0;
      const wallet = safeProvider(0);
      const request = wallet.request;
      wallet.request = async (args) => (args.method === "eth_chainId" ? chainId : request(args));
      const app = (network: typeof from | typeof to) => (
        <ReownProvider
          network={network}
          reconnectOnMount={false}
          disableAnalytics={disableAnalytics}
        >
          app
        </ReownProvider>
      );
      let rerender: ReturnType<typeof render>["rerender"];
      const before = startedBy(() => ({ rerender } = render(app(from))));
      await connectorProvider(before, wallet);
      const after = startedBy(() => rerender(app(to)));
      const provider = await connectorProvider(after, wallet);

      expect(new Set(CHAINS.map(({ id }) => id)).size).toBe(4);
      for (const chain of CHAINS) {
        chainId = chain.id;
        page.asked = [];
        expect(await sendThrough(provider), chain.name).toBe(executionOn(chain.id));
        // Only that chain's endpoints in the registry were read.
        expect([...new Set(page.asked)], chain.name).toEqual([chain.id]);
      }
    },
  );
});
