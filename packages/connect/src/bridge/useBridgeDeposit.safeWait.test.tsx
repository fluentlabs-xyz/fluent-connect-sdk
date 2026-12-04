/**
 * @vitest-environment jsdom
 *
 * A Deposit whose External wallet is a Safe, when the person stops following the transaction the
 * Safe has yet to execute: the form comes back, and the toast does not say that nothing was sent,
 * because the Safe may still execute it. The wrapper around the wallet's provider, viem's wallet
 * client over it and the toasts run for real.
 *
 * Fakes:
 * - `wagmi@2.19.5`'s hooks, as a connected wallet whose own reads have not answered;
 *   `useWriteContract` writes through a `viem@2.52.0` wallet client with no retries, as wagmi does;
 * - the wallet's EIP-1193 provider, a Safe that answers a send with the hash of a proposal;
 * - the source chain's public client, a `viem@2.52.0` `PublicClient` answering the fast-path fee
 *   quote, the allowance and the wrapper's reads, on a chain where the Safe executes nothing;
 * - `@rainbow-me/rainbowkit@2.2.8`'s `useConnectModal`, with no modal to open;
 * - `fetch`, which answers nothing.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  createWalletClient,
  custom,
  maxUint256,
  type Address,
  type Hash,
  type WriteContractParameters,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Toaster } from "../components/ui/toast";
import { getFluentBridgeRoute } from "./route";
import { getBridgeToken } from "./tokens";
import { useBridgeDeposit } from "./useBridgeDeposit";

type SafeWaitModule = typeof import("../widget/safeWait");

const SAFE: Address = "0x6fd2705066f76c834814ce23018FD403Cc95d0c9";
const FLUENT_ID: Address = "0x1ccF23916C572379630b067e9a0CbBddb56C5e72";
const PROPOSAL: Hash = `0x${"a".repeat(64)}`;
const STOPPED =
  "Stopped tracking. Your Safe may still execute this transaction; check Safe{Wallet} before you send again.";

const route = getFluentBridgeRoute("mainnet")!;
const usdnr = getBridgeToken("mainnet", "USDnr");

const fakes = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  publicClient: undefined as unknown,
  writeContractAsync: undefined as unknown as (...args: unknown[]) => Promise<`0x${string}`>,
  refetch: async () => ({}),
}));

vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: fakes.address,
    isConnected: true,
    connector: undefined,
    status: "connected",
  }),
  useBalance: () => ({ data: undefined, isLoading: false }),
  useDisconnect: () => ({ disconnect: () => {} }),
  usePublicClient: () => fakes.publicClient,
  useReadContract: () => ({
    data: undefined,
    isLoading: false,
    isPending: false,
    refetch: fakes.refetch,
  }),
  useSendTransaction: () => ({ sendTransactionAsync: async () => `0x${"0".repeat(64)}` }),
  useWaitForTransactionReceipt: () => ({ data: undefined, isError: false }),
  useWriteContract: () => ({ writeContractAsync: fakes.writeContractAsync, isPending: false }),
}));

vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({ openConnectModal: undefined }),
}));

let safeWait: SafeWaitModule;
/** The functions the Safe was asked to call, in order. */
let writes: string[];

/** The source chain, on which the Safe's proposal is never executed. */
function sourceClient(allowance: bigint) {
  return {
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "allowance" ? allowance : 10n ** 15n,
    estimateContractGas: async () => 100_000n,
    getGasPrice: async () => 1n,
    request: async ({ method }: { method: string; params?: unknown }): Promise<unknown> => {
      if (method === "eth_blockNumber") return "0x64";
      if (method === "eth_getCode") return "0x6080604052";
      if (method === "eth_getLogs") return [];
      if (method === "eth_getTransactionReceipt") return null;
      throw new Error(`the source chain has no answer for ${method}`);
    },
  };
}

/** Starts a Deposit of 1 USDnr and stops it once its first transaction waits for the Safe. */
async function stopDeposit(allowance: bigint) {
  const client = sourceClient(allowance);
  fakes.publicClient = client;
  const wallet = {
    request: async ({ method }: { method: string; params?: unknown }): Promise<unknown> => {
      if (method === "eth_chainId") return route.source.id;
      if (method === "eth_sendTransaction") return PROPOSAL;
      throw new Error(`the Safe has no answer for ${method}`);
    },
  };
  const walletClient = createWalletClient({
    account: SAFE,
    chain: route.source,
    transport: custom(
      safeWait.withSafeWait(wallet, () => client),
      { retryCount: 0 },
    ),
  });
  fakes.writeContractAsync = async (request) => {
    const write = request as WriteContractParameters;
    writes.push(write.functionName);
    return walletClient.writeContract(write);
  };

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(
    () => useBridgeDeposit({ route, network: "mainnet", recipient: FLUENT_ID, token: usdnr }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <Toaster>{children}</Toaster>
        </QueryClientProvider>
      ),
    },
  );
  act(() => result.current.form.setAmount("1"));
  await waitFor(() => expect(result.current.form.canSubmit).toBe(true));
  act(() => result.current.submit());
  await waitFor(() => expect(safeWait.safeWaitState.getSnapshot()).toHaveLength(1));
  const waitingPhase = result.current.state.phase;

  await act(async () => safeWait.safeWaitState.stop());
  return { result, waitingPhase };
}

beforeEach(async () => {
  writes = [];
  fakes.address = SAFE;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("no request leaves this test");
    }),
  );
  const loaded = await vi
    .importActual<SafeWaitModule>("../widget/safeWait")
    .catch((): undefined => undefined);
  expect(loaded?.withSafeWait, "withSafeWait of ../widget/safeWait").toBeTypeOf("function");
  safeWait = loaded!;
});

afterEach(() => {
  safeWait?.safeWaitState.stop();
  cleanup();
  vi.unstubAllGlobals();
});

describe("a Deposit from a Safe whose wait is stopped", () => {
  it.each([
    ["approval", 0n, "approving", "approve"],
    ["deposit transaction", maxUint256, "confirming", "sendToken"],
  ])(
    "goes back to idle from the %s with the amount kept",
    async (_step, allowance, phase, write) => {
      const { result, waitingPhase } = await stopDeposit(allowance);

      expect(waitingPhase).toBe(phase);
      await waitFor(() => expect(result.current.state.phase).toBe("idle"));
      expect(result.current.form.amount).toBe("1");
      expect(writes).toEqual([write]);
    },
  );

  it("says in a toast that the Safe may still execute the transaction", async () => {
    await stopDeposit(maxUint256);

    await waitFor(() => expect(screen.queryAllByText(STOPPED)).not.toHaveLength(0));
    expect(screen.queryByText("Nothing was sent from your wallet.")).toBeNull();
  });
});
