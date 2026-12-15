/**
 * @vitest-environment jsdom
 *
 * An Unverified token on the Bridge form: an address typed into the Send list's search is looked
 * up on Ethereum, the token it names can be picked and is deposited over the canonical bridge,
 * and nothing a Default token owns is lent to it by its symbol.
 *
 * Fakes:
 * - the JSON-RPC endpoints of both chains, a `viem@2.52.0` `custom()` transport answering the
 *   wallet's code and balance, the token's ERC-20 reads, the gateway's mapping reads and the
 *   receipt of a transaction sent;
 * - Fluent's own RPC endpoint, which the form reads the arrival from over `fetch`: the balance
 *   of the bridged token;
 * - the wallet, `mock` of `@wagmi/core@2.22.1`, connected on the source chain, whose
 *   `eth_sendTransaction` leaves through `fetch`, where it is recorded;
 * - `fetch`, also for the price reads and the Order deposit probe the form starts;
 * - browser storage, jsdom's own `localStorage`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentChainForNetwork } from "../core/network";
import { erc20GatewayAbi } from "./abi";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { getFluentBridgeRoute } from "./route";

const WALLET = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const FLUENT_ID = getAddress("0x1ccF23916C572379630b067e9a0CbBddb56C5e72");
const TOKEN = getAddress("0xdAC17F958D2ee523a2206206994597C13D831ec7");
/** Another contract that calls itself what `TOKEN` does. */
const TOKEN_TWIN = getAddress("0x3A63DE3572c69a1307ff08394f3Ee7702C16d25d");
const PEGGED = getAddress("0x272D16013823935eD0D32a77131014b26bd9d008");
const NOT_A_TOKEN = getAddress("0x00000000000000000000000000000000000000Aa");
const APPROVAL_HASH = `0x${"ab".repeat(32)}`;

const mainnetRoute = getFluentBridgeRoute("mainnet");
if (!mainnetRoute?.erc20Gateway) throw new Error("mainnet has no ERC-20 gateway");
const route = mainnetRoute;
const gateway = mainnetRoute.erc20Gateway;

/** What the token at `TOKEN` calls itself; a test renames it. */
let tokenSymbol = "USDT";
/** How much of `TOKEN` the gateway may already move for the wallet. */
let allowance = 0n;
/** Whether `TOKEN` reverts an approval that changes one non-zero allowance into another. */
let refusesAllowanceChange = false;
/** Whether `TOKEN` has stopped answering as an ERC-20: its metadata reads revert. */
let tokenGone = false;
/** Whether a transaction the wallet sends is mined reverted. */
let transactionReverts = false;
/** Whether Ethereum fails the gateway's reads, so that no lookup can be answered. */
let gatewayDown = false;
/** How much of the bridged token the Fluent ID holds on Fluent. */
let bridgedBalance = 0n;

/** The receipt of whatever the wallet sent: mined, and not reverted. */
const RECEIPT = {
  transactionHash: APPROVAL_HASH,
  transactionIndex: "0x0",
  blockHash: `0x${"cd".repeat(32)}`,
  blockNumber: "0x1",
  from: WALLET,
  to: null,
  contractAddress: null,
  cumulativeGasUsed: "0x5208",
  gasUsed: "0x5208",
  effectiveGasPrice: "0x1",
  logs: [],
  logsBloom: `0x${"00".repeat(256)}`,
  status: "0x1",
  type: "0x2",
};

const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`;

/** A contract read of either chain: the token, the gateway, or the bridge's fee. */
function contractRead({ to, data }: { to: Address; data: Hex }): Hex | string {
  if (to.toLowerCase() === gateway.toLowerCase()) {
    if (gatewayDown) throw new Error("the RPC endpoint is down");
    const call = decodeFunctionData({ abi: erc20GatewayAbi, data });
    if (call.functionName === "sendTokens") throw new Error("nothing is simulated in this test");
    return encodeFunctionResult({
      abi: erc20GatewayAbi,
      functionName: call.functionName,
      result: call.functionName === "getTokenMapping" ? zeroAddress : PEGGED,
    });
  }
  if ([TOKEN, TOKEN_TWIN].some((token) => token.toLowerCase() === to.toLowerCase())) {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName === "approve" && refusesAllowanceChange && allowance > 0n && args[1] > 0n) {
      // What a node answers for a call that reverts without a reason.
      throw Object.assign(new Error("execution reverted"), { code: 3 });
    }
    if (tokenGone && functionName !== "balanceOf" && functionName !== "allowance") {
      throw new Error("execution reverted");
    }
    if (functionName === "symbol") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: tokenSymbol });
    }
    if (functionName === "name") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: "Tether USD" });
    }
    if (functionName === "decimals") {
      return encodeFunctionResult({ abi: erc20Abi, functionName, result: 6 });
    }
    // A thousand of the token held.
    return word(functionName === "balanceOf" ? 1_000_000_000n : allowance);
  }
  if (to.toLowerCase() === NOT_A_TOKEN.toLowerCase()) throw new Error("execution reverted");
  // The bridge's message fee.
  return word(100_000_000_000_000n);
}

/** The widget's wagmi config for `WALLET`, an account a key controls that holds one ETH. */
function widgetConfig(): Config {
  const fluent = getFluentChainForNetwork("mainnet");
  const rpc = custom(
    {
      async request({ method, params }: { method: string; params?: unknown[] }) {
        if (method === "eth_getCode") return "0x";
        if (method === "eth_getBalance") return word(10n ** 18n);
        if (method === "eth_call") return contractRead((params as [{ to: Address; data: Hex }])[0]);
        if (method === "eth_blockNumber") return "0x2";
        if (method === "eth_getTransactionReceipt") {
          return transactionReverts ? { ...RECEIPT, status: "0x0" } : RECEIPT;
        }
        throw new Error(`${method} is not answered in this test`);
      },
    },
    // No retries: a reverted read is this fake's answer, and a retry would wait out its delay.
    { retryCount: 0 },
  );
  return createConfig({
    chains: [fluent, route.source],
    transports: { [fluent.id]: rpc, [route.source.id]: rpc },
    connectors: [mock({ accounts: [WALLET] })],
    multiInjectedProviderDiscovery: false,
  });
}

/**
 * Renders the form for a Fluent ID and then connects `WALLET` on the source chain:
 * `WagmiProvider` drops the connections a config holds when it mounts without reconnecting.
 */
async function renderForm(onDepositSent?: Parameters<typeof BridgeForm>[0]["onDepositSent"]) {
  const config = widgetConfig();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>
        <BridgeWalletPicker route={route}>
          <BridgeForm
            route={route}
            network="mainnet"
            recipient={FLUENT_ID}
            onOpenPortal={vi.fn()}
            onDepositSent={onDepositSent}
          />
        </BridgeWalletPicker>
      </QueryClientProvider>
    </WagmiProvider>,
  );
  const [connector] = config.connectors;
  if (!connector) throw new Error("the config registers no connector");
  await act(async () => {
    await connect(config, { connector, chainId: route.source.id });
  });
  return { queryClient };
}

/** Opens the Send list and types `text` into its search. */
function search(text: string) {
  fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
  fireEvent.change(screen.getByLabelText("Search tokens"), { target: { value: text } });
}

/** Looks `TOKEN` up by its address and picks the row it resolves to. */
async function pickToken() {
  search(TOKEN);
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(tokenSymbol) }));
}

const STORAGE_KEY = "fluent-connect:bridge-unverified-tokens:v1:mainnet";

/** Puts one Unverified token in browser storage, as a script of the App's origin could. */
function storeToken(fields: {
  symbol: string;
  decimals: number;
  l1Address: Address;
  l2Address: Address;
}) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify([{ name: "Stored", ...fields }]));
}

/** Opens the Send list and picks the row of a token kept in browser storage. */
function pickStored(name: RegExp) {
  fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
  fireEvent.click(screen.getByRole("option", { name }));
}

/** The transactions the wallet was asked to send. */
let sent: { to: Address; data: Hex }[] = [];

beforeEach(() => {
  tokenSymbol = "USDT";
  allowance = 0n;
  refusesAllowanceChange = false;
  gatewayDown = false;
  transactionReverts = false;
  tokenGone = false;
  bridgedBalance = 0n;
  sent = [];
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { id?: number; method?: string; params?: unknown[] })
          : {};
      if (request.method === "eth_sendTransaction") {
        sent.push((request.params as [{ to: Address; data: Hex }])[0]);
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: request.id, result: APPROVAL_HASH }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (request.method === "eth_call") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: request.id, result: word(bridgedBalance) }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

afterAll(rainbowKitResizeSettled);

describe("BridgeForm with an Unverified token", () => {
  it("finds a token by its address on Ethereum and labels it unverified", async () => {
    await renderForm();
    search(TOKEN);

    const row = await screen.findByRole("option", { name: /USDT/ });

    expect(row.textContent).toContain("Tether USD · unverified · 0xdAC1...1ec7");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("deposits the picked token over the canonical bridge, approving the gateway first", async () => {
    await renderForm();
    await pickToken();

    expect(screen.getByRole("button", { name: "Token to deposit" }).textContent).toContain("USDT");
    // Where it arrives on Fluent is said before anything is signed.
    expect(screen.getByText(/arrives on .+ as the bridged token 0x272D\.\.\.d008/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const approve = await screen.findByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(approve);
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(getAddress(sent[0]?.to ?? zeroAddress)).toBe(TOKEN);
    expect(decodeFunctionData({ abi: erc20Abi, data: sent[0]?.data ?? "0x" })).toMatchObject({
      functionName: "approve",
      args: [gateway, 25_000_000n],
    });
  });

  it("sets a left-over allowance to zero first for a token that refuses to change it", async () => {
    allowance = 10_000_000n;
    refusesAllowanceChange = true;
    await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const approve = await screen.findByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(approve);
    });

    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ data }) => decodeFunctionData({ abi: erc20Abi, data }).args)).toEqual([
      [gateway, 0n],
      [gateway, 25_000_000n],
    ]);
  });

  it("raises a left-over allowance in one approval for a token that allows it", async () => {
    allowance = 10_000_000n;
    await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const approve = await screen.findByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(approve);
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // The approval is over once its button is back: a second one would have been sent by then.
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Approve USDT" }).textContent).not.toContain(
        "Approving",
      ),
    );
    expect(sent.map(({ data }) => decodeFunctionData({ abi: erc20Abi, data }).args)).toEqual([
      [gateway, 25_000_000n],
    ]);
  });

  it("lets an approval that failed be tried again", async () => {
    transactionReverts = true;
    await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const approve = await screen.findByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((approve as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(approve);
    });
    // The failure is said on the form, which stays on screen.
    await vi.waitFor(() =>
      expect(document.querySelector("span.text-destructive")?.textContent).toBeTruthy(),
    );

    // The form is back with its failure, and the token is still the one Ethereum answered for.
    transactionReverts = false;
    const again = screen.getByRole("button", { name: "Approve USDT" });
    await vi.waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(again);
    });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(screen.getByText(/arrives on .+ as the bridged token 0x272D\.\.\.d008/)).toBeTruthy();
  });

  it("picks the listed token for an address the page lists", async () => {
    await renderForm();
    search("0xd8a271974e8edae9d7b58e3370dc1669427503f4");

    const rows = await screen.findAllByRole("option");

    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("BLEND");
    expect(rows[0]?.textContent).not.toContain("unverified");
  });

  it("finds the token for its address typed all in capitals", async () => {
    await renderForm();
    search(`0x${TOKEN.slice(2).toUpperCase()}`);

    const row = await screen.findByRole("option", { name: /USDT/ });
    expect(row.textContent).toContain("unverified");
  });

  it("offers no deposit of a token that has a gateway of its own", async () => {
    await renderForm();
    search("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");

    expect(await screen.findByText("This token is not deposited here")).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("says so when no ERC-20 answers at the address", async () => {
    await renderForm();
    search(NOT_A_TOKEN);

    expect(
      await screen.findByText(/^No ERC-20 token the bridge carries answers at this address/),
    ).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("lists a token picked before without its address being typed again", async () => {
    await renderForm();
    await pickToken();

    fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));

    const row = screen.getByRole("option", { name: /USDT/ });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.textContent).toContain("unverified");
  });

  it("clears the amount when another token of the same symbol is picked", async () => {
    await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });

    search(TOKEN_TWIN);
    fireEvent.click(await screen.findByRole("option", { name: /3A63\.\.\.d25d/ }));

    const amount = screen.getByLabelText("Amount to deposit in USDT") as HTMLInputElement;
    expect(amount.value).toBe("");
  });

  it("shows a stored token as Ethereum answers for it, not as the browser kept it", async () => {
    const elsewhere = getAddress("0x00000000000000000000000000000000000000bB");
    storeToken({ symbol: "USDnr", decimals: 18, l1Address: TOKEN, l2Address: elsewhere });
    await renderForm();
    // The listed USDnr is a row of its own; the stored one says it is unverified.
    pickStored(/USDnr.*unverified/);

    // Its symbol, its decimals and where it arrives are read again before anything is signed.
    expect(await screen.findByLabelText("Amount to deposit in USDT")).toBeTruthy();
    expect(screen.getByText(/arrives on .+ as the bridged token 0x272D\.\.\.d008/)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")).toEqual([
      { symbol: "USDT", name: "Tether USD", decimals: 6, l1Address: TOKEN, l2Address: PEGGED },
    ]);
  });

  it("drops a stored token no ERC-20 answers for on Ethereum", async () => {
    storeToken({ symbol: "FAKE", decimals: 18, l1Address: NOT_A_TOKEN, l2Address: PEGGED });
    await renderForm();
    pickStored(/FAKE/);

    await vi.waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toBe("[]"));
    expect(screen.queryByLabelText("Amount to deposit in FAKE")).toBeNull();
    expect(screen.queryByText(/is not a token Fluent lists/)).toBeNull();
  });

  it("deposits nothing for a stored token Ethereum could not be asked about", async () => {
    allowance = 1_000_000_000n;
    gatewayDown = true;
    storeToken({ symbol: "USDT", decimals: 6, l1Address: TOKEN, l2Address: PEGGED });
    await renderForm();
    pickStored(/USDT/);
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });

    expect(await screen.findByText(/could not be checked: .+ did not answer/)).toBeTruthy();
    const deposit = screen.getByRole("button", { name: /^Deposit to / });
    expect((deposit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/arrives on .+ as the bridged token/)).toBeNull();

    // Ethereum answers again, and the person asks once more.
    gatewayDown = false;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    expect(
      await screen.findByText(/arrives on .+ as the bridged token 0x272D\.\.\.d008/),
    ).toBeTruthy();
    await vi.waitFor(() => expect((deposit as HTMLButtonElement).disabled).toBe(false));
  });

  it("returns to a listed token when one is picked after it", async () => {
    await renderForm();
    await pickToken();

    fireEvent.click(screen.getByRole("button", { name: "Token to deposit" }));
    fireEvent.click(screen.getByRole("option", { name: /^ETH/ }));

    expect(screen.getByLabelText("Amount to deposit in ETH")).toBeTruthy();
    expect(screen.queryByText(/is not a token Fluent lists/)).toBeNull();
  });

  it("offers no Fluent swap and no price to a token that calls itself USDnr", async () => {
    tokenSymbol = "USDnr";
    await renderForm();
    await pickToken();

    fireEvent.change(screen.getByLabelText("Amount to deposit in USDnr"), {
      target: { value: "25" },
    });

    expect(await screen.findByRole("button", { name: "Approve USDnr" })).toBeTruthy();
    // The Receive side is a chip, not the list a Two-step deposit is picked from.
    expect(screen.queryByRole("button", { name: "Token to receive on Fluent" })).toBeNull();
    expect(screen.getByText(/USDnr is not a token Fluent lists/)).toBeTruthy();
  });

  it("reports where the Deposit arrives and who is credited, once it is signed", async () => {
    allowance = 1_000_000_000n;
    const onDepositSent = vi.fn();
    await renderForm(onDepositSent);
    await pickToken();
    // Told of the Deposit, whoever mounts the form keeps the arrived token for the person.
    expect(
      screen.getByText(/which is added to your token list when it arrives, while this page stays/),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const deposit = await screen.findByRole("button", { name: /^Deposit to / });
    await vi.waitFor(() => expect((deposit as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(deposit);
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(decodeFunctionData({ abi: erc20GatewayAbi, data: sent[0]?.data ?? "0x" })).toMatchObject(
      { functionName: "sendTokens", args: [TOKEN, FLUENT_ID, 25_000_000n] },
    );
    await vi.waitFor(() => expect(onDepositSent).toHaveBeenCalledTimes(1));
    expect(onDepositSent.mock.calls[0]?.[0]).toMatchObject({
      tokenSymbol: "USDT",
      unverified: true,
      amount: 25_000_000n,
      arrivesAs: { chainId: route.destination.id, address: PEGGED, holder: FLUENT_ID },
    });
  });

  it("sends one Deposit for two presses in a row", async () => {
    allowance = 1_000_000_000n;
    await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const deposit = await screen.findByRole("button", { name: /^Deposit to / });
    await vi.waitFor(() => expect((deposit as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(deposit);
      fireEvent.click(deposit);
    });

    // Past the signature, where a second Deposit would have been sent by now.
    expect(await screen.findByText("Funds on the way")).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it("follows a signed Deposit as the token it was signed for, whatever a later lookup says", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    allowance = 1_000_000_000n;
    const { queryClient } = await renderForm();
    await pickToken();
    fireEvent.change(screen.getByLabelText("Amount to deposit in USDT"), {
      target: { value: "25" },
    });
    const deposit = await screen.findByRole("button", { name: /^Deposit to / });
    await vi.waitFor(() => expect((deposit as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(deposit);
    });
    expect(await screen.findByText("Funds on the way")).toBeTruthy();

    // The lookup goes stale and would now answer that no token is there.
    tokenGone = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["fluent-bridge-unverified-token"] });
    });
    // Time for a lookup to be answered, were one asked, before the funds land.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText("Funds on the way")).toBeTruthy();
    bridgedBalance = 25_000_000n;
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    expect(await screen.findByText("Success")).toBeTruthy();
    expect(screen.getByText(/Your USDT has landed/)).toBeTruthy();
  });

  it("still asks the person to add the token where nothing keeps it for them", async () => {
    await renderForm();
    await pickToken();

    expect(screen.getByText(/which your token list shows once you add it there\./)).toBeTruthy();
  });
});
