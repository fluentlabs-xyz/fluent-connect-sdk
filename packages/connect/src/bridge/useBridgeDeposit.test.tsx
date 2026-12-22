/**
 * @vitest-environment jsdom
 *
 * A bridge deposit that lacks a value it needs fails with an Error that names the value: the
 * fast-path fee and the gas estimate without a public client for the source chain, and a
 * fast-path deposit of a token with no Fluent address, before anything is sent from the wallet.
 * A Deposit with no Fluent ID to credit names the connected wallet's own address as its
 * recipient, unless that address holds a contract on the source chain. A Deposit in flight is
 * followed at the address it was sent to, whatever the form's recipient becomes meanwhile.
 * The fee and the estimate are queries the hook keeps disabled without a public client and
 * returns no `refetch` for, so their tests fetch the query the hook registered, as a manual
 * refetch would.
 *
 * Fakes:
 * - `wagmi@2.19.5`'s hooks, as a wallet whose account is connected or not and whose own reads
 *   have not answered, the deposit's receipt apart once a test supplies it; `usePublicClient`
 *   returns the public client below, or `undefined` as wagmi does for a chain it cannot serve;
 * - the source chain's public client, a `viem@2.52.0` `PublicClient` answering the fast-path fee
 *   quote, the allowance read and the wallet's code;
 * - `@rainbow-me/rainbowkit@2.2.8`'s `useConnectModal`, with no modal to open;
 * - `fetch`, standing for every RPC endpoint and the bridge indexer, plus the Passport subsidy API. RPC answers only
 *   in the test that follows a Deposit, where Fluent's endpoint answers the balance reads.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import {
  maxUint256,
  padHex,
  toHex,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PassportSession } from "./passportSubsidy";
import { getFluentBridgeRoute } from "./route";
import { getBridgeToken } from "./tokens";
import { useBridgeDeposit } from "./useBridgeDeposit";

const fakes = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  publicClient: undefined as unknown,
  receipt: undefined as { status: "success" | "reverted" } | undefined,
  writeContractAsync: undefined as unknown as (...args: unknown[]) => Promise<`0x${string}`>,
  refetch: async () => ({}),
}));

vi.mock("wagmi", () => ({
  useAccount: () =>
    fakes.address
      ? { address: fakes.address, isConnected: true, connector: undefined, status: "connected" }
      : { address: undefined, isConnected: false, connector: undefined, status: "disconnected" },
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
  useWaitForTransactionReceipt: () => ({ data: fakes.receipt, isError: false }),
  useWriteContract: () => ({ writeContractAsync: fakes.writeContractAsync, isPending: false }),
}));

vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({ openConnectModal: undefined }),
}));

const route = getFluentBridgeRoute("mainnet")!;
const usdnr = getBridgeToken("mainnet", "USDnr");
const sender: Address = "0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df";
const recipient: Address = "0x1ccF23916C572379630b067e9a0CbBddb56C5e72";
const hash: Hash = `0x${"4".repeat(64)}`;

// `null` for no Fluent ID: `undefined` would take the default.
function mount(token = usdnr, fluentId: Address | null = recipient, passport = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const session = passport
    ? { subject: recipient, api: "https://service.test", getAuthToken: async () => "session" }
    : undefined;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <PassportSession.Provider value={session}>{children}</PassportSession.Provider>
    </QueryClientProvider>
  );
  const view = renderHook(
    (props: { fluentId: Address | null }) =>
      useBridgeDeposit({
        route,
        network: "mainnet",
        recipient: props.fluentId ?? undefined,
        token,
      }),
    { wrapper, initialProps: { fluentId } },
  );
  return { client, ...view };
}

/** A public client that quotes the fast-path fee, reports the allowance spent and the code. */
function publicClientWithCode(getCode: () => Promise<Hex | undefined>) {
  // Safe: a deposit reads only these members of the public client.
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "allowance" ? maxUint256 : 10n ** 15n,
    ),
    estimateContractGas: vi.fn(async () => 100_000n),
    getGasPrice: vi.fn(async () => 1n),
    waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
    getCode: vi.fn(getCode),
  } as unknown as PublicClient;
}

/**
 * Makes Fluent's RPC endpoint answer every balance read with `balance()`, and returns the
 * accounts whose balance was read, in order. Any other request fails, as the indexer's does.
 */
function stubFluentBalances(balance: () => bigint): string[] {
  const accounts: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("the bridge indexer is unreachable");
      const { id, method, params } = JSON.parse(init.body);
      if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
      // `balanceOf(address)`: the account is the last 20 bytes of the call data.
      accounts.push(`0x${params[0].data.slice(-40)}`);
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id, result: toHex(balance(), { size: 32 }) }),
        { headers: { "content-type": "application/json" } },
      );
    }),
  );
  return accounts;
}

beforeEach(() => {
  fakes.address = undefined;
  fakes.publicClient = undefined;
  fakes.receipt = undefined;
  fakes.writeContractAsync = vi.fn(async () => hash);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("no request leaves this test");
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useBridgeDeposit without a public client for the source chain", () => {
  it("fails the fast-path fee read with an Error naming the missing public client and sends no request", async () => {
    const { client } = mount();

    const query = client
      .getQueryCache()
      .find({ queryKey: ["fluent-bridge-fast-path-fee"], exact: false });

    await expect(query!.fetch()).rejects.toEqual(
      new Error("useBridgeDeposit fast path fee: publicClient is missing"),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fails the gas estimate with an Error naming the missing public client and sends no request", async () => {
    fakes.address = sender;
    const { client } = mount();

    const query = client.getQueryCache().find({ queryKey: ["fluent-bridge-gas"], exact: false });

    await expect(query!.fetch()).rejects.toEqual(
      new Error("useBridgeDeposit gas estimate: publicClient is missing"),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("useBridgeDeposit for a fast-path token with no Fluent address", () => {
  it("fails the deposit with an Error naming the missing address and sends nothing", async () => {
    fakes.address = sender;
    // Safe: the deposit reads only these members of the public client before it fails.
    fakes.publicClient = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
        functionName === "allowance" ? maxUint256 : 10n ** 15n,
      ),
      estimateContractGas: vi.fn(async () => 100_000n),
      getGasPrice: vi.fn(async () => 1n),
      waitForTransactionReceipt: vi.fn(async () => ({ status: "success" })),
    } as unknown as PublicClient;
    const { result } = mount({ ...usdnr, l2Address: undefined });

    act(() => result.current.form.setAmount("1"));
    await waitFor(() => expect(result.current.fee).toBeDefined());
    act(() => result.current.submit());

    await waitFor(() => expect(result.current.state.phase).toBe("error"));
    expect(result.current.state.message).toBe("USDnr has no Fluent token address on this network");
    expect(fakes.writeContractAsync).not.toHaveBeenCalled();
  });
});

describe("useBridgeDeposit's typed amount when the token changes", () => {
  it("clears the amount for a token with another symbol and keeps it for any other change", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </StrictMode>
    );
    const { result, rerender } = renderHook(
      ({ token }: { token: typeof usdnr }) =>
        useBridgeDeposit({ route, network: "mainnet", recipient, token }),
      { wrapper, initialProps: { token: usdnr } },
    );

    act(() => result.current.form.setAmount("1"));
    expect(result.current.form.amount).toBe("1");

    rerender({ token: usdnr });
    expect(result.current.form.amount).toBe("1");

    rerender({ token: { ...usdnr } });
    expect(result.current.form.amount).toBe("1");

    // Pins current behaviour: a token that changes its decimals but keeps its symbol keeps the amount.
    rerender({ token: { ...usdnr, decimals: 18 } });
    expect(result.current.form.amount).toBe("1");

    rerender({ token: getBridgeToken("mainnet", "BLEND") });
    expect(result.current.form.amount).toBe("");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("useBridgeDeposit with no Fluent ID to credit", () => {
  it("sends the deposit to the connected wallet's own address", async () => {
    fakes.address = sender;
    fakes.publicClient = publicClientWithCode(async () => undefined);
    const { result } = mount(usdnr, null);

    expect(result.current.walletRecipientProblem).toBe("checking");
    expect(result.current.recipient).toBeUndefined();
    await waitFor(() => expect(result.current.recipient).toBe(sender));
    expect(result.current.recipientIsWallet).toBe(true);

    act(() => result.current.form.setAmount("1"));
    await waitFor(() => expect(result.current.form.canSubmit).toBe(true));
    act(() => result.current.submit());

    await waitFor(() => expect(fakes.writeContractAsync).toHaveBeenCalled());
    expect(fakes.writeContractAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: "sendToken",
        args: expect.arrayContaining([padHex(sender, { size: 32 })]),
      }),
    );
  });

  it("credits a wallet whose code on the source chain is an EIP-7702 delegation", async () => {
    fakes.address = sender;
    fakes.publicClient = publicClientWithCode(async () => `0xef0100${"ab".repeat(20)}`);
    const { result } = mount(usdnr, null);

    await waitFor(() => expect(result.current.recipient).toBe(sender));
    expect(result.current.walletRecipientProblem).toBeUndefined();
  });

  it("names no recipient for a wallet that is a contract on the source chain", async () => {
    fakes.address = sender;
    fakes.publicClient = publicClientWithCode(async () => "0x6080604052");
    const { result } = mount(usdnr, null);

    await waitFor(() => expect(result.current.walletRecipientProblem).toBe("contract"));
    expect(result.current.recipient).toBeUndefined();
    act(() => result.current.form.setAmount("1"));
    await waitFor(() => expect(result.current.fee).toBeDefined());
    expect(result.current.form.canSubmit).toBe(false);
    act(() => result.current.submit());
    expect(fakes.writeContractAsync).not.toHaveBeenCalled();
  });

  it("names no recipient while the wallet's code cannot be read", async () => {
    fakes.address = sender;
    fakes.publicClient = publicClientWithCode(async () => {
      throw new Error("the RPC endpoint is down");
    });
    const { result } = mount(usdnr, null);

    await waitFor(() => expect(result.current.walletRecipientProblem).toBe("unchecked"));
    expect(result.current.recipient).toBeUndefined();
  });

  it("keeps the wallet as the recipient when a later read of its code fails", async () => {
    fakes.address = sender;
    const getCode = vi.fn<() => Promise<Hex | undefined>>(async () => undefined);
    fakes.publicClient = publicClientWithCode(getCode);
    const { client, result } = mount(usdnr, null);
    await waitFor(() => expect(result.current.recipient).toBe(sender));

    getCode.mockRejectedValue(new Error("the RPC endpoint is down"));
    // A query tells its observers of a settled fetch one task after the fetch settles.
    await act(async () => {
      await client.refetchQueries({ queryKey: ["fluent-bridge-wallet-code"] });
      await new Promise((resolve) => setTimeout(resolve));
    });

    expect(getCode).toHaveBeenCalledTimes(2);
    expect(result.current.walletRecipientProblem).toBeUndefined();
    expect(result.current.recipient).toBe(sender);
  });

  it("follows a deposit in flight at the address it was sent to once a Fluent ID signs in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fakes.address = sender;
    fakes.publicClient = publicClientWithCode(async () => undefined);
    let balance = 0n;
    const balancesRead = stubFluentBalances(() => balance);
    const { result, rerender } = mount(usdnr, null);

    await waitFor(() => expect(result.current.recipient).toBe(sender));
    act(() => result.current.form.setAmount("1"));
    await waitFor(() => expect(result.current.form.canSubmit).toBe(true));
    act(() => result.current.submit());
    await waitFor(() => expect(result.current.state.phase).toBe("submitted"));
    fakes.receipt = { status: "success" };
    rerender({ fluentId: null });
    await waitFor(() => expect(balancesRead).toEqual([sender.toLowerCase()]));

    balance = 1n;
    rerender({ fluentId: recipient });
    expect(result.current.recipient).toBe(recipient);
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    await waitFor(() => expect(result.current.state.phase).toBe("settled"));
    expect(new Set(balancesRead)).toEqual(new Set([sender.toLowerCase()]));
  });

  it("credits the Fluent ID and leaves the wallet's code unread when there is one", async () => {
    fakes.address = sender;
    const client = publicClientWithCode(async () => "0x6080604052");
    fakes.publicClient = client;
    const { result } = mount();

    expect(result.current.recipient).toBe(recipient);
    expect(result.current.recipientIsWallet).toBe(false);
    expect(result.current.walletRecipientProblem).toBeUndefined();
    expect(client.getCode).not.toHaveBeenCalled();
  });
});

describe("Passport on a Fast Path Deposit", () => {
  it.each(["sent", "rejected", "changed"])(
    "keeps the portal fee and reports only a broadcast when the transfer is %s",
    async (outcome) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
      fakes.address = sender;
      const client = publicClientWithCode(async () => undefined);
      fakes.publicClient = client;
      const calls: { path: string; body: Record<string, unknown> }[] = [];
      let attempts = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          const path = String(url).split("/subsidies/")[1];
          if (!path) return Response.json({});
          calls.push({ path, body: JSON.parse(String(init?.body)) });
          if (path === "quote")
            return Response.json({
              eligible: true,
              quote_id: "q1",
              expires_at: "2027-01-15T12:01:00Z",
              policy_version: 3,
              original_fee_usd_cents: 500,
              covered_usd_cents: 500,
              user_fee_usd_cents: 0,
              remaining: 1,
              resets_at: "2027-02-01T00:00:00Z",
              mode: "reimbursement",
              reason: null,
            });
          if (path === "confirm")
            return Response.json({
              authorization_id: "a1",
              remaining: 0,
              expires_at: "2027-01-15T12:02:00Z",
            });
          return Response.json({ status: "pending" }, { status: ++attempts === 1 ? 503 : 202 });
        }),
      );
      const { result } = mount(usdnr, recipient, true);
      act(() => result.current.form.setAmount("1"));
      await waitFor(() => expect(result.current.subsidy.discounted).toBe(true));
      const fee = result.current.fee;
      expect(calls[0]?.body).toMatchObject({
        route: "fast_path",
        direction: "inbound",
        sender,
        recipient,
        fee_atomic: String(fee),
      });
      if (outcome === "changed") vi.mocked(client.readContract).mockResolvedValue(10n ** 18n);
      if (outcome === "rejected")
        vi.mocked(fakes.writeContractAsync).mockRejectedValueOnce(
          Object.assign(new Error("User rejected the request."), { code: 4001 }),
        );
      vi.useRealTimers();
      vi.useFakeTimers({ now: new Date("2027-01-15T12:00:00Z") });
      await act(async () => {
        result.current.submit();
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(1500);
      });
      if (outcome === "changed") {
        expect(fakes.writeContractAsync).not.toHaveBeenCalled();
        expect(calls.some((c) => c.path === "confirm")).toBe(false);
        return;
      }
      expect(fakes.writeContractAsync).toHaveBeenCalledTimes(1);
      expect(fakes.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({ functionName: "sendToken", value: fee }),
      );
      expect(calls[1]?.body).toMatchObject({ ...calls[0]?.body, quote_id: "q1" });
      const reports = calls.filter((c) => c.path === "submissions");
      expect(reports).toHaveLength(outcome === "sent" ? 2 : 0);
      if (outcome === "sent") {
        expect(reports[0]?.body).toEqual({
          operation_id: calls[1]?.body.operation_id,
          authorization_id: "a1",
          tx_hash: hash,
        });
        expect(reports[1]).toEqual(reports[0]);
      }
    },
  );
});
