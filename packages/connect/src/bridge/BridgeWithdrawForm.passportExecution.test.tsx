/**
 * @vitest-environment jsdom
 *
 * Passport execution on the testnet Withdrawal form.
 * Fakes:
 * - viem@2.52.0 custom transports for the chain reads and the unused bundler.
 * - SafeProxy and Safe runtime bytecode from @safe-global/safe-contracts@1.4.1.
 * - viem@2.52.0 disposable Signer behind @zerodev/sdk@5.5.10's ECDSA validator.
 * - @wagmi/core@2.22.1 mock connector for the recipient on Sepolia.
 * - fetch for prices, App balances and the service's withdrawal-execution.json.
 * - passportFunded.json uses the service's buildWithdrawal and withdrawalStatus for a mock Safe.
 * - the smart account's sendCalls rejects an ordinary Withdrawal before broadcast.
 * - Web Locks with one exclusive holder per name, including a holder in another tab.
 * - local storage that can refuse the reservation or a later status update.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useCallback, useContext, useState } from "react";
import { signerToEcdsaValidator } from "@zerodev/ecdsa-validator";
import { createKernelAccount, createKernelAccountClient } from "@zerodev/sdk";
import { getEntryPoint, KERNEL_V3_3 } from "@zerodev/sdk/constants";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  keccak256,
  stringToHex,
  verifyMessage,
  isHex,
  numberToHex,
  padHex,
  parseAbi,
  parseEther,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { getUserOperationHash, formatUserOperationRequest } from "viem/account-abstraction";
import { privateKeyToAccount, toAccount } from "viem/accounts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { WagmiProvider, createConfig } from "wagmi";
import { connect, disconnect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import funded from "../../test/fixtures/passportFunded.json";
import runtime from "../../test/fixtures/safe141.json";
import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { predictedAccount, PROFILE, rootValidator } from "../recovery/profile";
import { FluentBalanceObserver } from "../widget/FluentBalanceObserver";
import { useFluentWithdrawal } from "../widget/hooks/useFluentWithdrawal";
import { useWidgetExecution } from "../widget/hooks/useWidgetExecution";
import type { FluentZeroDevKernel } from "../widget/zerodevSession";
import { BridgeWithdrawForm } from "./BridgeWithdrawForm";
import { passportWithdrawalSigner } from "./passportExecution";
import { PassportSession } from "./passportSubsidy";
import { getFluentBridgeRoute } from "./route";

const testnet = getFluentBridgeRoute("testnet");
if (!testnet?.withdrawal) throw new Error("Missing testnet route");
const route = testnet;
const chain = route.destination;
const gateway = testnet.withdrawal.nativeGateway;
const weth = getAddress("0x927c469e58daab257ea60b2d8c37bedd2a203a54");
const simulation = getAddress("0x3333333333333333333333333333333333333333");
const proxy = getAddress("0x1122334455667788990011223344556677889900");
const singleton = getAddress("0x41675C099F32341bf84BFc5382aF534df5C7461a");
const disposable = privateKeyToAccount(keccak256(stringToHex("Passport Withdrawal test only")));
const owner = disposable.address;
let pin: Address | undefined;
const modes = [
  { mode: "simulation", safe: undefined },
  { mode: "funded", safe: proxy },
];
const sender = predictedAccount(owner);
const recipient = getAddress("0x291FDE751a065F3f11De9ba471A551a644614b0E");
const entryPoint = getEntryPoint("0.7");
const amount = 1000000000000000n;
const fee = 115425200000n;
const simulationNonce = (BigInt(PROFILE.validator) << 80n) | (7n << 64n);
const fundedNonce = (BigInt(PROFILE.validator) << 80n) | (32768n << 64n) | 1n;
const noHook = getAddress("0x0000000000000000000000000000000000000001");
const sign = vi.fn(disposable.signMessage);
const sendCalls = vi.fn();
const refreshBalances = vi.fn();
const onBalancesChange = vi.fn();
const readBalance = vi.fn(() => numberToHex(balance));
const session = {
  subject: sender,
  api: "https://service.test",
  getAuthToken: async () => "session",
};
let balance: bigint;
let currentFee: bigint;
let share: bigint;
let kernel: FluentZeroDevKernel;

function read(data: Hex, to?: string) {
  if (to?.toLowerCase() === proxy.toLowerCase()) {
    if (fault === "failed Safe read") throw new Error("RPC unavailable");
    if (data === toFunctionSelector("masterCopy()"))
      return padHex(fault === "wrong singleton" ? recipient : singleton);
    if (data === toFunctionSelector("getThreshold()"))
      return padHex(
        fault === "zero threshold" ? "0x00" : fault === "impossible threshold" ? "0x03" : "0x02",
      );
    if (data === toFunctionSelector("getOwners()"))
      return encodeAbiParameters(
        [{ type: "address[]" }],
        [[recipient, fault === "duplicate owners" ? recipient : simulation]],
      );
  }
  const selector = data.slice(0, 10);
  if (selector === toFunctionSelector("balanceOf(address)")) return padHex("0x00");
  if (selector === toFunctionSelector("getSentMessageFee()"))
    return numberToHex(currentFee, { size: 32 });
  if (selector === toFunctionSelector("entrypoint()")) return padHex(entryPoint.address);
  if (selector === toFunctionSelector("rootValidator()"))
    return padHex(rootValidator, { dir: "right" });
  if (selector === toFunctionSelector("ecdsaValidatorStorage(address)")) return padHex(owner);
  if (selector === toFunctionSelector("validationConfig(bytes21)"))
    return encodeAbiParameters(
      [{ type: "uint32" }, { type: "address" }],
      [1, pin ? noHook : zeroAddress],
    );
  if (selector === toFunctionSelector("getNonce(address,uint192)")) {
    const nonce = pin ? fundedNonce : simulationNonce;
    if (BigInt(`0x${data.slice(-64)}`) !== nonce >> 64n) throw new Error("Unexpected nonce key");
    return numberToHex(nonce, { size: 32 });
  }
  throw new Error("Unexpected call");
}

const rpc = custom(
  {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method === "eth_chainId") return numberToHex(fault === "wrong RPC chain" ? 1 : chain.id);
      if (method === "eth_getCode") {
        const address = String(params?.[0]).toLowerCase();
        if (address === proxy.toLowerCase()) {
          if (fault === "undeployed proxy") return "0x";
          return fault === "wrong proxy code" ? "0x1234" : runtime.proxy;
        }
        if (address === singleton.toLowerCase())
          return fault === "wrong singleton code" ? "0x1234" : runtime.singleton;
        return address === sender.toLowerCase() ? "0x1234" : "0x";
      }
      if (method === "eth_getStorageAt")
        return padHex(fault === "wrong implementation" ? recipient : PROFILE.implementation);
      if (method === "eth_getBalance") return readBalance();
      if (method === "eth_call" && params) {
        // viem sends the call object as the first RPC parameter.
        const call = params[0] as { data: Hex; to: string };
        return read(call.data, call.to);
      }
      throw new Error("Unexpected RPC method");
    },
  },
  { retryCount: 0 },
);

function terms() {
  return {
    ...funded.quote,
    covered_atomic: (fee - share).toString(),
    user_fee_atomic: share.toString(),
  };
}

type Fault =
  | "extra call"
  | "non-reverting batch"
  | "wrong recipient"
  | "wrong value"
  | "wrong nonce"
  | "wrong hash"
  | "paymaster"
  | "overpriced gas"
  | "wrong deployment"
  | "policy change"
  | "wrong contribution"
  | "wrong implementation"
  | "wrong chain"
  | "wrong RPC chain"
  | "wrong Safe"
  | "wrong transfer source"
  | "wrong spender"
  | "failed Safe read"
  | "undeployed proxy"
  | "wrong proxy code"
  | "wrong singleton code"
  | "wrong singleton"
  | "zero threshold"
  | "impossible threshold"
  | "duplicate owners";
let fault: Fault | undefined;
let quoteOverride: Record<string, unknown>;
let refuse: number | undefined;
let withdrawStatus: string;
let actualOutput: bigint;
let checkFunding: boolean;
let lost: boolean;
let submitConflict: boolean;
let statusOverride: Record<string, unknown>;
let lastHash: Hex;
let holdQuote: Promise<void> | undefined;
let hold: Promise<void> | undefined;
let holdReceipt: Promise<void> | undefined;
let changeAtConfirm: () => void;
async function prepared(operation_id: string) {
  if (pin && !fault && share === BigInt(funded.quote.user_fee_atomic))
    return { ...funded.confirm, operation_id };
  const sponsor = pin ? proxy : simulation;
  const calls = [
    {
      to: weth,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transferFrom",
        args: [
          fault === "wrong transfer source" ? simulation : sponsor,
          fault === "wrong spender" ? recipient : sender,
          fee - share + (fault === "wrong contribution" ? 1n : 0n),
        ],
      }),
    },
    {
      to: weth,
      data: encodeFunctionData({
        abi: parseAbi(["function withdraw(uint256)"]),
        functionName: "withdraw",
        args: [fee - share],
      }),
    },
    {
      to: gateway,
      value: amount + fee + (fault === "wrong value" ? 1n : 0n),
      data: encodeFunctionData({
        abi: parseAbi(["function sendNativeTokens(address)"]),
        functionName: "sendNativeTokens",
        args: [fault === "wrong recipient" ? owner : recipient],
      }),
    },
  ];
  if (fault === "extra call")
    calls.push({
      to: weth,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [recipient, amount],
      }),
    });
  const data = await kernel.account.encodeCalls(calls);
  const callData: Hex =
    fault === "non-reverting batch" ? `0x${data.slice(2, 12)}01${data.slice(14)}` : data;
  const operation = {
    sender,
    nonce: (pin ? fundedNonce : simulationNonce) + (fault === "wrong nonce" ? 1n : 0n),
    callData,
    callGasLimit: 2500000n,
    verificationGasLimit: 900000n,
    preVerificationGas: 65000n,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: fault === "overpriced gas" ? 1n : 0n,
  };
  return {
    ...terms(),
    policy_version: fault === "policy change" ? 4 : 3,
    source_chain_id: fault === "wrong chain" ? 1 : chain.id,
    operation_id,
    authorization_id: pin ? funded.confirm.authorization_id : "a1",
    entry_point: entryPoint.address,
    sponsor_address: fault === "wrong Safe" ? simulation : sponsor,
    weth_address: weth,
    gateway_address: fault === "wrong deployment" ? owner : gateway,
    user_op_hash:
      fault === "wrong hash"
        ? padHex("0xff")
        : getUserOperationHash({
            chainId: chain.id,
            entryPointAddress: entryPoint.address,
            entryPointVersion: "0.7",
            userOperation: { ...operation, signature: "0x" },
          }),
    user_operation: {
      ...formatUserOperationRequest(operation),
      ...(fault === "paymaster" ? { paymaster: recipient } : {}),
    },
  };
}

const requests: { path: string; body: unknown; auth: string | null }[] = [];
let lockedInAnotherTab: boolean;

function fakeLocks() {
  const held = new Map<string, Promise<void>>();
  return {
    request(name: string, ...args: unknown[]) {
      const callback = args.at(-1) as (lock: { name: string } | null) => Promise<void>;
      const previous = held.get(name);
      if ((previous || lockedInAnotherTab) && (args[0] as LockOptions).ifAvailable)
        return Promise.resolve().then(() => callback(null));
      const run = (previous ?? Promise.resolve()).then(() => callback({ name }));
      const done = run
        .catch(() => {})
        .finally(() => {
          if (held.get(name) === done) held.delete(name);
        });
      held.set(name, done);
      return run;
    },
  };
}

beforeEach(async () => {
  lockedInAnotherTab = false;
  Object.defineProperty(navigator, "locks", { configurable: true, value: fakeLocks() });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
  pin = undefined;
  fault = undefined;
  quoteOverride = {};
  refuse = undefined;
  withdrawStatus = "pending";
  actualOutput = amount;
  holdQuote = undefined;
  hold = undefined;
  holdReceipt = undefined;
  checkFunding = false;
  lost = false;
  submitConflict = false;
  statusOverride = {};
  changeAtConfirm = () => {};
  currentFee = fee;
  share = 23085040000n;
  balance = amount + share;
  requests.length = 0;
  const publicClient = createPublicClient({ chain, transport: rpc });
  const signer = toAccount({
    address: owner,
    signMessage: sign,
    signTransaction: vi.fn(),
    signTypedData: vi.fn(),
  });
  const sudo = await signerToEcdsaValidator(publicClient, {
    signer,
    entryPoint,
    kernelVersion: KERNEL_V3_3,
  });
  const account = await createKernelAccount(publicClient, {
    address: sender,
    entryPoint,
    kernelVersion: KERNEL_V3_3,
    plugins: { sudo },
  });
  kernel = {
    chain,
    account,
    smartAccountAddress: sender,
    signerSource: "privy",
    signerMode: "prompt",
    publicClient,
    zeroDevRpcUrl: "https://unused.test",
    client: createKernelAccountClient({ account, chain, bundlerTransport: rpc }),
  };
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    const prefix = `${session.api}/passport/subsidies/`;
    if (!String(url).startsWith(prefix)) {
      const request = JSON.parse(String(init?.body ?? "{}"));
      if (request.method === "eth_call" || request.method === "eth_getBalance")
        return Response.json({
          jsonrpc: "2.0",
          id: request.id,
          result:
            request.method === "eth_call" ? read(request.params[0].data) : numberToHex(balance),
        });
      return Response.json({});
    }
    const path = String(url).slice(prefix.length);
    const body = JSON.parse(String(init?.body ?? "null"));
    requests.push({ path, body, auth: new Headers(init?.headers).get("authorization") });
    if (path === "execution/quote") {
      await holdQuote;
      if (checkFunding && BigInt(body.amount_atomic) + share > balance)
        return Response.json({ eligible: false, reason: "funding_unavailable" });
      if (refuse === 404) return new Response(null, { status: 404 });
      return Response.json({
        ...terms(),
        expected_output_atomic: body.amount_atomic,
        ...quoteOverride,
      });
    }
    if (path === "execution/confirm") {
      await hold;
      if (refuse) return Response.json({ reason: "requote_required" }, { status: refuse });
      changeAtConfirm();
      return Response.json(await prepared(body.operation_id));
    }
    if (path === "execution/submit") {
      lastHash = body.user_op_hash;
      if (submitConflict) return Response.json({ reason: "requote_required" }, { status: 409 });
      if (lost) throw new TypeError("Connection lost");
      await holdReceipt;
      return Response.json(receipt(body.operation_id), { status: 202 });
    }
    if (path.startsWith("execution/status/") && init?.method === "GET") {
      await holdReceipt;
      return Response.json({
        ...receipt(path.slice("execution/status/".length)),
        ...statusOverride,
      });
    }
    return new Response(null, { status: 404 });
  });
});

function receipt(operation_id: string) {
  if (pin && lastHash === funded.confirm.user_op_hash) {
    if (withdrawStatus === "pending") return { ...funded.pending, operation_id };
    if (withdrawStatus === "review_required") return { ...funded.review, operation_id };
    if (withdrawStatus === "failed") return { ...funded.invalidated, operation_id };
  }
  const confirmed = withdrawStatus === "source_confirmed" || withdrawStatus === "delivered";
  if (confirmed && balance >= amount + share) balance -= amount + share;
  return {
    operation_id,
    status: withdrawStatus,
    user_op_hash: lastHash,
    tx_hash: confirmed ? padHex("0x01") : null,
    message_hash: confirmed ? padHex("0x02") : null,
    actual_output_atomic: confirmed ? actualOutput.toString() : null,
    reason: null,
  };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "locks");
  localStorage.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(rainbowKitResizeSettled);

type Control = {
  changeAccount: () => void;
  close: () => void;
  reopen: () => void;
  changeNetwork: () => void;
};

function Page({ active, control }: { active: Address; control: Control }) {
  const [visit, setVisit] = useState(0);
  const [network, setNetwork] = useState<"testnet" | "mainnet">("testnet");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => {
    refreshBalances();
    setRevision((current) => current + 1);
  }, []);
  control.close = () => setVisit(-1);
  control.changeNetwork = () => setNetwork("mainnet");
  control.reopen = () => setVisit((current) => current + 1);
  const widget = useWidgetExecution({
    chain,
    fluentAccountReady: true,
    wallet: null,
    smartAccount: {
      smartAccountReady: true,
      kernel,
      ensureExecutionReady: async () => kernel,
      sendCalls,
    },
    widgetAccount: {
      connected: true,
      address: active,
      type: "smart",
      executionReady: true,
      executionStatus: "ready",
      capabilities: { atomicBatch: true, erc20Gas: true },
    },
    defaultSigningMode: "prompt",
    selectedGasPaymentToken: { symbol: "ETH", decimals: 18 },
    confirmBatchOperation: vi.fn(),
    confirmSignature: vi.fn(),
    refreshBalances: vi.fn(),
    track: vi.fn(),
  });
  const withdrawal = useFluentWithdrawal({
    widget,
    network,
    passport: useContext(PassportSession),
    gasSymbol: "ETH",
    track: vi.fn(),
    refreshBalances: refresh,
  });
  return (
    <>
      {holdReceipt && (
        <FluentBalanceObserver
          key={active}
          address={active}
          accountType="smart"
          revisionCounter={revision}
          onBalancesChange={onBalancesChange}
        />
      )}
      {visit >= 0 && (
        <BridgeWithdrawForm
          key={visit}
          route={route}
          network="testnet"
          withdrawal={withdrawal}
          onOpenPortal={vi.fn()}
        />
      )}
    </>
  );
}

function ConnectedPage({ control }: { control: Control }) {
  const [active, setActive] = useState(sender);
  const [signer] = useState(() => passportWithdrawalSigner(kernel, sender, pin));
  control.changeAccount = () => setActive(owner);
  return (
    <PassportSession.Provider
      value={{
        ...session,
        funded: !!pin,
        subject: active,
        signer: active === sender ? signer : undefined,
      }}
    >
      <Page active={active} control={control} />
    </PassportSession.Provider>
  );
}

async function mount() {
  const control = {
    changeAccount: () => {},
    close: () => {},
    reopen: () => {},
    changeNetwork: () => {},
  };
  const config = createConfig({
    chains: [chain, route.source],
    transports: { [chain.id]: rpc, [route.source.id]: rpc },
    connectors: [mock({ accounts: [recipient] })],
    multiInjectedProviderDiscovery: false,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={client}>
        <ConnectedPage control={control} />
      </QueryClientProvider>
    </WagmiProvider>,
  );
  const [connector] = config.connectors;
  if (!connector) throw new Error("Missing connector");
  await act(async () => {
    await connect(config, { connector, chainId: route.source.id });
  });
  return {
    unmount: view.unmount,
    form: within(view.container),
    close: () => act(() => control.close()),
    changeNetwork: () => act(() => control.changeNetwork()),
    reopen: () => act(() => control.reopen()),
    changeAccount: () => act(() => control.changeAccount()),
    disconnect: () =>
      act(async () => {
        await disconnect(config);
      }),
  };
}

const input = () => screen.getByLabelText("Amount to withdraw in ETH");
const enter = () => fireEvent.change(input(), { target: { value: "0.001" } });
const accept = () => screen.getByRole("button", { name: "Accept and sign withdrawal" });

it("reviews the split and signs once with only the principal and the user's share", async () => {
  await mount();
  enter();
  await screen.findByText("Your fee 0.00000002308504 ETH");
  screen.getByText("Original fee 0.0000001154252 ETH");
  screen.getByText("Fluent contribution 0.00000009234016 ETH");
  screen.getByText("Estimated receipt 0.001 ETH");
  screen.getByText("Your gas 0 ETH");
  fireEvent.click(accept());
  await screen.findByText("Source pending");
  expect(sign).toHaveBeenCalledOnce();
  expect(sendCalls).not.toHaveBeenCalled();
  expect(
    requests.filter((r) => !r.path.startsWith("execution/status/")).map((r) => r.path),
  ).toEqual(["execution/quote", "execution/confirm", "execution/submit"]);
  expect(requests.every((r) => r.auth === "Bearer session")).toBe(true);
  const operation_id = expect.any(String);
  expect(requests[2]?.body).toEqual({
    operation_id,
    authorization_id: "a1",
    user_op_hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
    signature: await sign.mock.results[0]?.value,
  });
});

async function review() {
  const view = await mount();
  enter();
  await screen.findByText("Passport subsidy at execution");
  return view;
}

it.each([
  { safe: undefined, userFee: 23085040000n },
  { safe: undefined, userFee: 0n },
  { safe: proxy, userFee: 23085040000n },
  { safe: proxy, userFee: 0n },
])(
  "prices Max at the user's share of $userFee wei with Safe $safe and requotes the principal",
  async ({ safe, userFee }) => {
    pin = safe;
    checkFunding = true;
    share = userFee;
    balance = amount + share;
    await mount();
    const max = screen.getByRole("button", { name: "Max" });
    await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
    fireEvent.click(max);
    await screen.findByText("Estimated receipt 0.001 ETH");
    screen.getByDisplayValue("0.001");
    if (!userFee) screen.getByText("Your fee 0 ETH");
    screen.getByText(/Quote expires/);
    screen.getByText(/1 monthly use left/);
    screen.getByText(/amount received can change/);
    screen.getByText(`Sepolia recipient ${recipient}`);
    fireEvent.click(accept());
    await screen.findByText("Source pending");
    expect(sign).toHaveBeenCalledOnce();
    expect(sendCalls).not.toHaveBeenCalled();
    const submissions = requests.filter((r) => r.path === "execution/submit");
    expect(submissions).toHaveLength(1);
    expect(
      requests.every((r) => r.path.startsWith("execution/") && r.auth === "Bearer session"),
    ).toBe(true);
    const body = submissions[0]?.body;
    if (!body || typeof body !== "object" || !("signature" in body) || !isHex(body.signature))
      throw new Error("Missing signature");
    expect(
      await verifyMessage({
        address: owner,
        message: { raw: lastHash },
        signature: body.signature,
      }),
    ).toBe(true);
    expect(requests.find((r) => r.path === "execution/confirm")?.body).toMatchObject({
      sender,
      recipient,
      amount_atomic: amount.toString(),
      fee_atomic: fee.toString(),
      direction: "withdrawal",
      route: "canonical",
      source_chain_id: 20994,
      destination_chain_id: 11155111,
      asset: "native",
      fee_asset: "native",
      quote_id: "q1",
    });
  },
);

it.each(["0.0001", "0.001"])(
  "finds the subsidized Max of %s ETH after the service declines an unaffordable amount",
  async (principal) => {
    checkFunding = true;
    balance = parseEther(principal) + share;
    await mount();
    fireEvent.change(input(), { target: { value: "0.002" } });
    await screen.findByRole("button", { name: "Withdraw at full fee" });

    const max = screen.getByRole("button", { name: "Max" });
    expect(max.hasAttribute("disabled")).toBe(false);
    fireEvent.click(max);
    await screen.findByText(`Estimated receipt ${principal} ETH`);
    screen.getByDisplayValue(principal);
    expect(accept().hasAttribute("disabled")).toBe(false);
    expect(requests.every((request) => request.path === "execution/quote")).toBe(true);
    expect(requests.at(-1)?.body).toMatchObject({
      amount_atomic: parseEther(principal).toString(),
    });
  },
);

it.each(["missing", "ineligible", "unfunded", "stale on requote"])(
  "leaves Max empty when execution coverage is %s and the ordinary reserve exceeds the balance",
  async (coverage) => {
    balance = parseEther("0.0001");
    if (coverage === "missing") refuse = 404;
    if (coverage === "ineligible") quoteOverride = { eligible: false, reason: "disabled" };
    if (coverage === "unfunded") quoteOverride = { eligible: false, reason: "funding_unavailable" };
    if (coverage === "stale on requote")
      quoteOverride = { expected_output_atomic: balance.toString() };
    await mount();
    const max = screen.getByRole("button", { name: "Max" });
    await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
    fireEvent.click(max);
    await screen.findByText("No ETH available to withdraw after fees and gas.");
    expect(input().getAttribute("value")).toBe("");
    expect(screen.queryByText(/Not enough ETH/)).toBeNull();
    expect(requests.map((request) => request.path)).toEqual(
      coverage === "unfunded" || coverage === "stale on requote"
        ? ["execution/quote", "execution/quote"]
        : ["execution/quote"],
    );
    expect(sign).not.toHaveBeenCalled();
    expect(sendCalls).not.toHaveBeenCalled();
  },
);

it("keeps the previous input if the split changes again at the Max principal", async () => {
  balance = amount * 2n + share;
  await review();
  share++;
  fireEvent.click(screen.getByRole("button", { name: "Max" }));
  await screen.findByText("Terms changed. Try Max again.");
  screen.getByDisplayValue("0.001");
  await screen.findByText("Estimated receipt 0.001 ETH");
  fireEvent.click(screen.getByRole("button", { name: "Max" }));
  await screen.findByDisplayValue("0.001999999999999999");
  expect(screen.queryByText("Terms changed. Try Max again.")).toBeNull();
  expect(requests.every((request) => request.path === "execution/quote")).toBe(true);
});

it.each([
  { initial: "0.001", change: "higher share" },
  { initial: "0.001", change: "missing endpoint" },
  { initial: "", change: "empty field" },
  { initial: "", change: "below reserve" },
  { initial: "0.003", change: "unaffordable input" },
])(
  "preserves the input when the final sponsored Max loses coverage ($change)",
  async ({ initial, change }) => {
    checkFunding = true;
    balance = (change === "below reserve" ? parseEther("0.0001") : 2n * amount) + share;
    await mount();
    if (initial) {
      fireEvent.change(input(), { target: { value: initial } });
      await screen.findByText(
        change === "unaffordable input" ? "Withdraw at full fee" : "Passport subsidy at execution",
      );
    }
    const max = screen.getByRole("button", { name: "Max" });
    await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
    // The form's balance and share still reflect the first read.
    if (change === "higher share") share++;
    else if (change === "missing endpoint") refuse = 404;
    else balance--;
    fireEvent.click(max);
    await screen.findByText("Terms changed. Try Max again.");
    if (change === "unaffordable input") {
      await screen.findByText("Withdraw at full fee");
      screen.getByText("Terms changed. Try Max again.");
    }
    expect(input().getAttribute("value")).toBe(initial);
    expect(requests.some((r) => r.path === "execution/confirm")).toBe(false);
    expect(sendCalls).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  },
);

it("fills the ordinary Max when the execution endpoint is missing and the reserve fits", async () => {
  refuse = 404;
  balance = amount + fee + parseEther("0.0002");
  await mount();
  const max = screen.getByRole("button", { name: "Max" });
  await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
  fireEvent.click(max);
  await screen.findByDisplayValue("0.001");
  await screen.findByText(/Standard fee applies/);
  expect(sign).not.toHaveBeenCalled();
});

it("preserves an edit made while Max waits for coverage, even for the same wei amount", async () => {
  let release = () => {};
  holdQuote = new Promise<void>((resolve) => {
    release = resolve;
  });
  balance = amount;
  await mount();
  const max = screen.getByRole("button", { name: "Max" });
  await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
  fireEvent.click(max);
  await vi.waitFor(() => expect(requests.at(-1)?.path).toBe("execution/quote"));
  fireEvent.change(input(), { target: { value: "0.0010" } });
  release();
  await screen.findByText("Estimated receipt 0.001 ETH");
  screen.getByDisplayValue("0.0010");
  expect(accept().hasAttribute("disabled")).toBe(true);
});

it.each(modes)("blocks a balance one wei short of the net cost ($mode)", async ({ safe }) => {
  pin = safe;
  balance--;
  await review();
  expect(accept().hasAttribute("disabled")).toBe(true);
  expect(requests.map((r) => r.path)).toEqual(["execution/quote"]);
});

it.each(modes)("rechecks the net balance after confirmation ($mode)", async ({ safe }) => {
  pin = safe;
  changeAtConfirm = () => {
    balance--;
  };
  await review();
  fireEvent.click(accept());
  await screen.findByText("Insufficient balance for this withdrawal.");
  expect(sign).not.toHaveBeenCalled();
});

it.each(["missing endpoint", "ineligible quote", "no Web Locks", "silent Signer", "session key"])(
  "keeps ordinary pricing without reimbursement for a funded session with %s",
  async (reason) => {
    pin = proxy;
    balance = amount * 2n;
    if (reason === "missing endpoint") refuse = 404;
    if (reason === "ineligible quote") quoteOverride = { eligible: false, reason: "disabled" };
    if (reason === "no Web Locks") Reflect.deleteProperty(navigator, "locks");
    if (reason === "silent Signer") kernel.signerMode = "silent";
    if (reason === "session key") kernel.signerSource = "session";
    await mount();
    enter();
    const quoted = reason === "missing endpoint" || reason === "ineligible quote";
    const button = await screen.findByRole("button", {
      name: quoted ? "Withdraw at full fee" : "Withdraw to Sepolia",
    });
    await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    expect(requests.map((r) => r.path)).toEqual(quoted ? ["execution/quote"] : []);
    expect(sign).not.toHaveBeenCalled();
    expect(sendCalls).not.toHaveBeenCalled();
  },
);

it("requires a fresh funded Review when coverage disappears after acceptance", async () => {
  pin = proxy;
  balance = amount * 2n;
  await review();
  refuse = 409;
  quoteOverride = { eligible: false, reason: "disabled" };
  fireEvent.click(accept());
  const retry = await screen.findByText("Check coverage again");
  expect(screen.queryByText("Withdraw at full fee")).toBeNull();
  expect(screen.queryByText("Review full fee")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Passport coverage unavailable" }).hasAttribute("disabled"),
  ).toBe(true);
  refuse = undefined;
  quoteOverride = {};
  fireEvent.click(retry);
  await screen.findByText("Passport subsidy at execution");
  expect(sign).not.toHaveBeenCalled();
  expect(sendCalls).not.toHaveBeenCalled();
  fireEvent.click(accept());
  await screen.findByText("Source pending");
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  expect(requests.every((r) => r.path.startsWith("execution/"))).toBe(true);
});

it("leaves reimbursement available when the execution API is missing", async () => {
  balance = amount * 2n;
  refuse = 404;
  await mount();
  enter();
  await screen.findByText(/Standard fee applies/);
  expect(requests.map((r) => r.path)).toEqual(["execution/quote", "quote"]);
  expect(screen.queryByText("Accept and sign withdrawal")).toBeNull();
});

it.each([
  { mode: "reimbursement" },
  { covered_atomic: "01" },
  { user_gas_atomic: "1" },
  { covered_atomic: "0", user_fee_atomic: fee.toString() },
  { user_fee_atomic: 23085040000 },
  { user_fee_atomic: "-1" },
  { expected_output_atomic: "999999999999999" },
  { covered_atomic: "92340160001" },
  { eligible: false, reason: "disabled" },
])("rejects unavailable or malformed execution coverage %j", async (fields) => {
  quoteOverride = fields;
  await mount();
  enter();
  const ordinary = await screen.findByRole("button", { name: "Withdraw at full fee" });
  expect(ordinary.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText("Accept and sign withdrawal")).toBeNull();
});

it("requires a separate full-price review and keeps the ordinary gas reserve", async () => {
  await review();
  fireEvent.click(screen.getByRole("button", { name: "Review full fee" }));
  expect(
    screen.getByRole("button", { name: "Withdraw at full fee" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(requests.map((r) => r.path)).toEqual(["execution/quote"]);
});

it("clears the failed full-fee Withdrawal and its draft when accepting Passport coverage", async () => {
  balance = amount * 2n;
  withdrawStatus = "delivered";
  sendCalls.mockRejectedValueOnce(new Error("Full-fee send failed"));
  const view = await mount();
  fireEvent.change(input(), { target: { value: "0.0005" } });
  fireEvent.click(await screen.findByText("Review full fee"));
  fireEvent.click(screen.getByText("Withdraw at full fee"));
  await screen.findByText("Full-fee send failed");

  enter();
  await screen.findByText("Passport subsidy at execution");
  expect(screen.queryByText("Full-fee send failed")).toBeNull();
  fireEvent.click(accept());
  await screen.findByText("Delivered on Sepolia");
  fireEvent.click(screen.getByText("Make another withdrawal"));
  await screen.findByLabelText("Amount to withdraw in ETH");
  expect(screen.queryByText("Full-fee send failed")).toBeNull();
  view.reopen();
  expect(input().getAttribute("value")).toBe("");
  expect(sendCalls).toHaveBeenCalledOnce();
  expect(sign).toHaveBeenCalledOnce();
});

const invalidOperations: Fault[] = [
  "wrong hash",
  "wrong nonce",
  "extra call",
  "wrong recipient",
  "wrong value",
  "wrong deployment",
  "non-reverting batch",
  "wrong contribution",
  "paymaster",
  "overpriced gas",
  "policy change",
  "wrong implementation",
  "wrong chain",
  "wrong RPC chain",
  "wrong spender",
];
const invalidSafes: Fault[] = [
  "wrong Safe",
  "wrong transfer source",
  "failed Safe read",
  "undeployed proxy",
  "wrong proxy code",
  "wrong singleton code",
  "wrong singleton",
  "zero threshold",
  "impossible threshold",
  "duplicate owners",
];
it.each(
  modes.flatMap(({ mode, safe }) =>
    (safe ? [...invalidOperations, ...invalidSafes] : invalidOperations).map((problem) => ({
      mode,
      safe,
      problem,
    })),
  ),
)("rejects a $mode operation with $problem before signing", async ({ safe, problem }) => {
  pin = safe;
  fault = problem;
  await review();
  fireEvent.click(accept());
  await screen.findByText(/Review the (terms|fee)/);
  expect(sign).not.toHaveBeenCalled();
  expect(sendCalls).not.toHaveBeenCalled();
  expect(requests.some((r) => r.path === "execution/submit")).toBe(false);
});

it.each(modes)(
  "requires fresh consent when the native quote is one wei low just before signing ($mode)",
  async ({ safe }) => {
    pin = safe;
    changeAtConfirm = () => {
      currentFee++;
    };
    await review();
    fireEvent.click(accept());
    await vi.waitFor(() =>
      expect(requests.filter((r) => r.path === "execution/quote").at(-1)?.body).toMatchObject({
        fee_atomic: (fee + 1n).toString(),
      }),
    );
    await screen.findByText(/Terms changed/);
    expect(sign).not.toHaveBeenCalled();
    expect(sendCalls).not.toHaveBeenCalled();
  },
);

it.each(modes)("discards expired terms before confirming ($mode)", async ({ safe }) => {
  pin = safe;
  await review();
  vi.setSystemTime(new Date("2027-01-15T12:01:00Z"));
  fireEvent.click(accept());
  await screen.findByText(/Terms changed/);
  expect(requests.every((r) => r.path === "execution/quote")).toBe(true);
});

it("requests fresh consent and a new operation after an explicit requote", async () => {
  refuse = 409;
  await review();
  fireEvent.click(accept());
  await screen.findByText(/Terms changed/);
  await screen.findByText("Passport subsidy at execution");
  expect(sign).not.toHaveBeenCalled();
  refuse = undefined;
  fireEvent.click(accept());
  await screen.findByText("Source pending");
  const confirmations = requests.filter((r) => r.path === "execution/confirm");
  expect(confirmations).toHaveLength(2);
  expect(confirmations[0]?.body).not.toEqual(confirmations[1]?.body);
  const accepted = confirmations[1]?.body;
  if (!accepted || typeof accepted !== "object" || !("operation_id" in accepted))
    throw new Error("Missing operation ID");
  expect(requests.find((r) => r.path === "execution/submit")?.body).toMatchObject({
    operation_id: accepted.operation_id,
  });
  expect(sign).toHaveBeenCalledOnce();
});

it.each(modes)(
  "does not execute at the full price when the server pauses ($mode)",
  async ({ safe }) => {
    pin = safe;
    refuse = 503;
    balance = 2n * amount;
    await review();
    fireEvent.click(accept());
    await screen.findByText(/Withdrawal not submitted/);
    expect(sendCalls).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    refuse = undefined;
    fireEvent.click(accept());
    await screen.findByText("Source pending");
    const confirmations = requests.filter((r) => r.path === "execution/confirm");
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]?.body).toEqual(confirmations[1]?.body);
  },
);

it.each(["account", "recipient", "amount", "cancellation"])(
  "discards a late authorization after a change of %s",
  async (change) => {
    pin = proxy;
    const view = await review();
    let release: () => void = () => {};
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(accept());
    await vi.waitFor(() => expect(requests.some((r) => r.path === "execution/confirm")).toBe(true));
    if (change === "account") view.changeAccount();
    if (change === "recipient") await view.disconnect();
    if (change === "amount") fireEvent.change(input(), { target: { value: "0.0009" } });
    if (change === "cancellation") fireEvent.click(screen.getByText("Cancel withdrawal"));
    await act(async () => {
      release();
      await hold;
    });
    expect(sign).not.toHaveBeenCalled();
    expect(requests.some((r) => r.path === "execution/submit")).toBe(false);
  },
);

it.each([
  { receipt: "submit", active: "same account" },
  { receipt: "status", active: "same account" },
  { receipt: "submit", active: "another account" },
  { receipt: "submit", active: "another network" },
])(
  "refreshes balances only for the sender when $receipt arrives after closing Withdraw with $active active",
  async ({ receipt, active }) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    let release = () => {};
    holdReceipt = new Promise<void>((resolve) => {
      release = resolve;
    });
    lost = receipt === "status";
    withdrawStatus = "delivered";
    const view = await review();
    await vi.waitFor(() => expect(onBalancesChange).toHaveBeenCalled());
    fireEvent.click(accept());
    await vi.waitFor(() => expect(requests.at(-1)?.path).toContain(`execution/${receipt}`));
    view.close();
    if (active === "another account") view.changeAccount();
    if (active === "another network") view.changeNetwork();
    expect(screen.queryByText("Source pending")).toBeNull();
    expect(refreshBalances).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await holdReceipt;
    });
    if (active !== "same account") {
      expect(refreshBalances).not.toHaveBeenCalled();
      return;
    }
    expect(refreshBalances).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(onBalancesChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          account: { address: sender, type: "smart" },
          changes: [expect.objectContaining({ previousRaw: amount + share, raw: 0n })],
        }),
      ),
    );
    view.reopen();
    await screen.findByText("Delivered on Sepolia");
    expect(refreshBalances).toHaveBeenCalledOnce();
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  },
);

it("resumes a lost submit response by ID and distinguishes source confirmation from delivery", async () => {
  lost = true;
  const view = await review();
  fireEvent.click(accept());
  await screen.findByText("Source pending");
  view.unmount();
  expect(refreshBalances).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toContain(await sign.mock.results[0]?.value);
  expect(JSON.stringify(localStorage)).not.toContain("session");
  withdrawStatus = "source_confirmed";
  const resumed = await mount();
  await screen.findByText("Source confirmed");
  expect(refreshBalances).toHaveBeenCalledOnce();
  screen.getByText("Sepolia delivery pending");
  resumed.unmount();
  withdrawStatus = "delivered";
  await mount();
  await screen.findByText("Delivered on Sepolia");
  const statusRequest = requests.at(-1)?.path;
  expect(statusRequest).toMatch(/^execution\/status\//);
  expect(requests.find((r) => r.path === "execution/submit")?.body).toMatchObject({
    operation_id: statusRequest?.split("/").at(-1),
  });
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  expect(sign).toHaveBeenCalledOnce();
  expect(sendCalls).not.toHaveBeenCalled();
});

it.each(["submit", "status"])(
  "offers a new Review only after the funded Safe cancellation is proven by %s",
  async (source) => {
    pin = proxy;
    lost = source === "status";
    withdrawStatus = "failed";
    await review();
    fireEvent.click(accept());
    await screen.findByText(/Withdrawal failed/);
    expect(requests[0]?.body).toEqual(funded.request);
    expect(requests[2]?.body).toEqual({
      operation_id: expect.any(String),
      authorization_id: funded.confirm.authorization_id,
      user_op_hash: funded.confirm.user_op_hash,
      signature: await sign.mock.results[0]?.value,
    });
    expect(requests.at(-1)?.path).toContain(`execution/${source}`);
    expect(refreshBalances).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Review new terms"));
    await screen.findByText("Passport subsidy at execution");
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
    expect(sign).toHaveBeenCalledOnce();
    expect(sendCalls).not.toHaveBeenCalled();
  },
);

it.each([
  { reason: null },
  { reason: "execution_failed" },
  { user_op_hash: null },
  { user_op_hash: padHex("0x07") },
  { tx_hash: padHex("0x08") },
  { message_hash: padHex("0x09") },
  { actual_output_atomic: "0" },
  { actual_output_atomic: amount.toString() },
])("keeps a contradictory funded cancellation under review with %j", async (evidence) => {
  pin = proxy;
  lost = true;
  withdrawStatus = "failed";
  statusOverride = evidence;
  await review();
  fireEvent.click(accept());
  await screen.findByText(/review_required/);
  expect(screen.queryByText("Review new terms")).toBeNull();
  expect(sendCalls).not.toHaveBeenCalled();
});

it("keeps a failure without a transaction under review in simulation", async () => {
  lost = true;
  withdrawStatus = "failed";
  statusOverride = { reason: "authorization_invalidated" };
  await review();
  fireEvent.click(accept());
  await screen.findByText(/review_required/);
  expect(screen.queryByText("Check status")).toBeNull();
  expect(screen.queryByText("Review new terms")).toBeNull();
});

it.each(modes)(
  "accepts a proven inner failure with a source transaction ($mode)",
  async ({ safe }) => {
    pin = safe;
    lost = true;
    withdrawStatus = "failed";
    statusOverride = { reason: "execution_failed", tx_hash: padHex("0x08") };
    await review();
    fireEvent.click(accept());
    await screen.findByText(/Withdrawal failed/);
    screen.getByText("Review new terms");
    expect(refreshBalances).toHaveBeenCalledOnce();
    expect(sign).toHaveBeenCalledOnce();
    expect(sendCalls).not.toHaveBeenCalled();
  },
);

it("checks only the original funded operation after closing Withdraw, reloading and rotating the Safe", async () => {
  pin = proxy;
  lost = true;
  withdrawStatus = "review_required";
  const first = await review();
  fireEvent.click(accept());
  await screen.findByText(/review_required/);
  const path = requests.at(-1)?.path;
  expect(path).toMatch(/^execution\/status\//);
  const count = requests.length;
  first.close();
  first.reopen();
  await screen.findByText(/review_required/);
  first.changeAccount();
  expect(screen.queryByText(/review_required/)).toBeNull();
  first.unmount();

  pin = getAddress("0x0123456789012345678901234567890123456789");
  const wallet = await mount();
  await screen.findByText(/review_required/);
  expect(requests).toHaveLength(count);
  expect(screen.queryByText("Review new terms")).toBeNull();
  withdrawStatus = "failed";
  let release = () => {};
  holdReceipt = new Promise<void>((resolve) => {
    release = resolve;
  });
  fireEvent.click(screen.getByText("Check status"));
  await vi.waitFor(() => expect(requests).toHaveLength(count + 1));
  expect(requests.at(-1)).toEqual({ path, body: null, auth: "Bearer session" });
  expect(screen.getByRole("button", { name: "Checking status…" }).hasAttribute("disabled")).toBe(
    true,
  );
  wallet.close();
  await act(async () => {
    release();
    await holdReceipt;
  });
  wallet.unmount();
  await mount();
  await screen.findByText(/Withdrawal failed/);
  screen.getByText("Review new terms");
  expect(requests).toHaveLength(count + 1);
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  expect(sign).toHaveBeenCalledOnce();
  expect(sendCalls).not.toHaveBeenCalled();
});

it("keeps a funded review locked until a matching final status arrives", async () => {
  pin = proxy;
  withdrawStatus = "review_required";
  await review();
  fireEvent.click(accept());
  await screen.findByText(/review_required/);
  withdrawStatus = "failed";
  for (const response of [
    { status: "review_required" },
    { status: "pending", reason: null },
    { status: "expired", reason: null },
    { operation_id: "different" },
    { tx_hash: undefined },
    { actual_output_atomic: undefined },
    { message_hash: undefined },
    { user_op_hash: padHex("0x07") },
    { user_op_hash: null },
    { reason: "execution_failed" },
  ]) {
    statusOverride = response;
    const count = requests.length;
    await act(async () => {
      fireEvent.click(screen.getByText("Check status"));
    });
    await vi.waitFor(() => expect(requests).toHaveLength(count + 1));
    await screen.findByText("Check status");
    screen.getByText(/review_required/);
    expect(screen.queryByText("Review new terms")).toBeNull();
    expect(requests.at(-1)?.path).toMatch(/^execution\/status\//);
  }
  statusOverride = {};
  fireEvent.click(screen.getByText("Check status"));
  await screen.findByText(/Withdrawal failed/);
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  expect(sendCalls).not.toHaveBeenCalled();
});

it("recovers a lost funded submit across Safe rotation without exposing it in simulation", async () => {
  pin = proxy;
  lost = true;
  const first = await review();
  fireEvent.click(accept());
  await vi.waitFor(() => expect(requests.at(-1)?.path).toMatch(/^execution\/status\//));
  first.unmount();
  const statusPath = requests.at(-1)?.path;
  const keys = Object.keys(localStorage).filter((key) =>
    key.startsWith("fluent.passport.withdrawal."),
  );
  expect(keys).toHaveLength(1);
  expect(JSON.parse(localStorage.getItem(keys[0] ?? "") ?? "null")).toEqual({
    status: "pending",
    amount: amount.toString(),
    user_op_hash: lastHash,
    operation_id: statusPath?.split("/").at(-1),
  });

  pin = undefined;
  const simulated = await review();
  expect(screen.queryByText("Source pending")).toBeNull();
  simulated.unmount();

  pin = getAddress("0x0123456789012345678901234567890123456789");
  withdrawStatus = "source_confirmed";
  const rotated = await mount();
  await screen.findByText("Source confirmed");
  screen.getByText("Sepolia delivery pending");
  expect(requests.at(-1)?.path).toBe(statusPath);
  rotated.unmount();

  withdrawStatus = "review_required";
  const stopped = await mount();
  await screen.findByText(/review_required/);
  stopped.unmount();
  const count = requests.length;
  await mount();
  await screen.findByText(/review_required/);
  expect(requests).toHaveLength(count);
  withdrawStatus = "failed";
  fireEvent.click(screen.getByText("Check status"));
  await vi.waitFor(() => expect(requests).toHaveLength(count + 1));
  await screen.findByText("Check status");
  screen.getByText(/review_required/);
  expect(screen.queryByText("Review new terms")).toBeNull();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  expect(sign).toHaveBeenCalledOnce();
  expect(sendCalls).not.toHaveBeenCalled();
});

function fillStorage(before: "reservation" | "update") {
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (
      key.startsWith("fluent.passport.withdrawal.") &&
      (before === "reservation" || this.getItem(key))
    )
      throw new DOMException("Storage full", "QuotaExceededError");
    write.call(this, key, value);
  });
}

it("withholds the signature when storage refuses the reservation", async () => {
  await review();
  fillStorage("reservation");
  fireEvent.click(accept());
  await screen.findByText(/Withdrawal not submitted/);
  expect(requests.map((r) => r.path)).toEqual(["execution/quote", "execution/confirm"]);
  expect(refreshBalances).not.toHaveBeenCalled();
});

it.each(["writable", "full"])(
  "refreshes balances and keeps a one wei mismatch under review with %s storage",
  async (storage) => {
    withdrawStatus = "delivered";
    actualOutput--;
    const view = await review();
    if (storage === "full") fillStorage("update");
    fireEvent.click(accept());
    await screen.findByText(/review_required/);
    expect(refreshBalances).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(readBalance).toHaveLastReturnedWith("0x0"));
    expect(screen.queryByText("Delivered on Sepolia")).toBeNull();
    view.unmount();
    actualOutput = amount;
    await mount();
    await screen.findByText(/review_required/);
    expect(screen.queryByText("Delivered on Sepolia")).toBeNull();
    expect(sign).toHaveBeenCalledOnce();
  },
);

it("offers new terms after status confirms that the refused reservation expired", async () => {
  submitConflict = true;
  withdrawStatus = "expired";
  await review();
  fireEvent.click(accept());
  await screen.findByText(/Withdrawal expired/);
  expect(requests.at(-1)?.path).toMatch(/^execution\/status\//);
  fireEvent.click(screen.getByText("Review new terms"));
  await screen.findByText("Passport subsidy at execution");
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
});

it.each([{ user_op_hash: null }, { tx_hash: padHex("0x01") }])(
  "stops for review when expiry has inconsistent evidence %j",
  async (evidence) => {
    submitConflict = true;
    withdrawStatus = "expired";
    statusOverride = evidence;
    await review();
    fireEvent.click(accept());
    await screen.findByText(/review_required/);
    expect(screen.queryByText("Review new terms")).toBeNull();
    expect(refreshBalances).toHaveBeenCalledTimes(evidence.tx_hash ? 1 : 0);
  },
);

it("refreshes balances and stops for review when a reservation already has a source transaction", async () => {
  lost = true;
  withdrawStatus = "reserved";
  statusOverride = { tx_hash: padHex("0x01") };
  await review();
  fireEvent.click(accept());
  await screen.findByText(/review_required/);
  expect(refreshBalances).toHaveBeenCalledOnce();
});

it.each(modes)(
  "follows a conflicting submit through delivery without another signature ($mode)",
  async ({ safe }) => {
    pin = safe;
    submitConflict = true;
    const view = await review();
    fireEvent.click(accept());
    await vi.waitFor(() => expect(requests.at(-1)?.path).toMatch(/^execution\/status\//));
    screen.getByText("Source pending");
    expect(screen.queryByText("Review new terms")).toBeNull();
    withdrawStatus = "delivered";
    view.reopen();
    await screen.findByText("Delivered on Sepolia");
    expect(sign).toHaveBeenCalledOnce();
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  },
);

it("blocks another withdrawal if an already pending operation is later reported expired", async () => {
  const view = await review();
  fireEvent.click(accept());
  await screen.findByText("Source pending");
  withdrawStatus = "expired";
  view.reopen();
  await screen.findByText(/review_required/);
  expect(screen.queryByText("Review new terms")).toBeNull();
});

it.each(modes)(
  "allows only one Passport confirmation and signature across two open forms ($mode)",
  async ({ safe }) => {
    pin = safe;
    let release: () => void = () => {};
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = await review();
    const second = await mount();
    fireEvent.change(second.form.getByLabelText("Amount to withdraw in ETH"), {
      target: { value: "0.001" },
    });
    await second.form.findByText("Passport subsidy at execution");
    fireEvent.click(first.form.getByText("Accept and sign withdrawal"));
    await vi.waitFor(() => expect(requests.at(-1)?.path).toBe("execution/confirm"));
    try {
      const waiting = await second.form.findByRole("button", {
        name: "Waiting for previous withdrawal…",
      });
      expect(waiting.hasAttribute("disabled")).toBe(true);
      fireEvent.click(waiting);
      expect(second.form.queryByText(/another window/)).toBeNull();
    } finally {
      release();
    }
    await first.form.findByText("Source pending");
    await second.form.findByText("Source pending");
    expect(requests.filter((r) => r.path === "execution/confirm")).toHaveLength(1);
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
    expect(sign).toHaveBeenCalledOnce();
  },
);

it.each(modes)(
  "reports another window when the browser refuses the lock held by that window ($mode)",
  async ({ safe }) => {
    pin = safe;
    lockedInAnotherTab = true;
    await review();
    fireEvent.click(accept());
    await screen.findByText(/another window/);
    expect(requests.map((r) => r.path)).toEqual(["execution/quote"]);
    expect(sign).not.toHaveBeenCalled();
    lockedInAnotherTab = false;
    fireEvent.click(accept());
    await screen.findByText("Source pending");
    expect(sign).toHaveBeenCalledOnce();
  },
);

it("offers the ordinary Max before a receiving wallet connects without Web Locks", async () => {
  Reflect.deleteProperty(navigator, "locks");
  balance = amount + fee + parseEther("0.0002");
  const view = await mount();
  await view.disconnect();
  await screen.findByText("Connect a wallet");
  const max = screen.getByRole("button", { name: "Max" });
  await vi.waitFor(() => expect(max.hasAttribute("disabled")).toBe(false));
  fireEvent.click(max);
  screen.getByDisplayValue("0.001");
  screen.getByText("Connect a wallet");
  expect(requests).toHaveLength(0);
  expect(sendCalls).not.toHaveBeenCalled();
});

it("keeps ordinary pricing available without Web Locks", async () => {
  Reflect.deleteProperty(navigator, "locks");
  balance = amount * 2n;
  await mount();
  enter();
  await screen.findByText(/Standard fee applies/);
  expect(requests.map((request) => request.path)).toEqual(["quote"]);
  expect(screen.queryByText("Accept and sign withdrawal")).toBeNull();
});

it.each(modes)(
  "waits for the cancelled confirmation to release its lock before offering a retry ($mode)",
  async ({ safe }) => {
    pin = safe;
    let release = () => {};
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await review();
    fireEvent.click(accept());
    await vi.waitFor(() => expect(requests.at(-1)?.path).toBe("execution/confirm"));
    fireEvent.click(screen.getByText("Cancel withdrawal"));
    try {
      expect(screen.queryByText("Accept and sign withdrawal")).toBeNull();
      const cancelling = screen.getByRole("button", { name: "Cancelling withdrawal…" });
      expect(cancelling.hasAttribute("disabled")).toBe(true);
      fireEvent.click(cancelling);
    } finally {
      await act(async () => {
        release();
        await hold;
      });
    }
    await screen.findByText("Withdrawal cancelled.");
    expect(screen.queryByText(/another window/)).toBeNull();
    expect(sign).not.toHaveBeenCalled();
    fireEvent.click(accept());
    await screen.findByText("Source pending");
    const confirmations = requests.filter((r) => r.path === "execution/confirm");
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]?.body).toEqual(confirmations[1]?.body);
    expect(sign).toHaveBeenCalledOnce();
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  },
);

it.each(["edit", "cancel and edit", "reopen"])(
  "keeps the local confirmation locked across a preview change (%s)",
  async (change) => {
    let release = () => {};
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const view = await review();
    fireEvent.click(accept());
    await vi.waitFor(() => expect(requests.at(-1)?.path).toBe("execution/confirm"));
    if (change === "cancel and edit") fireEvent.click(screen.getByText("Cancel withdrawal"));
    if (change === "reopen") view.reopen();
    try {
      fireEvent.change(input(), { target: { value: "0.0009" } });
      await screen.findByText("Estimated receipt 0.0009 ETH");
      expect(screen.queryByText("Accept and sign withdrawal")).toBeNull();
      enter();
      await screen.findByText("Estimated receipt 0.001 ETH");
      const waiting = screen.getByRole("button", { name: "Waiting for previous withdrawal…" });
      expect(waiting.hasAttribute("disabled")).toBe(true);
      fireEvent.click(waiting);
    } finally {
      await act(async () => {
        release();
        await hold;
      });
    }
    expect(screen.queryByText(/another window/)).toBeNull();
    expect(sign).not.toHaveBeenCalled();
    expect(requests.filter((r) => r.path === "execution/confirm")).toHaveLength(1);
    fireEvent.click(await screen.findByRole("button", { name: "Accept and sign withdrawal" }));
    await screen.findByText("Source pending");
    expect(sign).toHaveBeenCalledOnce();
    expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
  },
);

it("keeps a second press from signing or submitting the same operation twice", async () => {
  await review();
  const button = accept();
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText("Source pending");
  expect(requests.filter((r) => r.path === "execution/confirm")).toHaveLength(1);
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(1);
});

it("withholds a funded signature from a different Signer", async () => {
  pin = proxy;
  const other = privateKeyToAccount(keccak256(stringToHex("Different test Signer")));
  sign.mockImplementationOnce(other.signMessage);
  await review();
  fireEvent.click(accept());
  await screen.findByText(/Withdrawal not submitted/);
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.some((r) => r.path === "execution/submit")).toBe(false);
  expect(sendCalls).not.toHaveBeenCalled();
});

it("discards a signature refused by the Signer without an ordinary withdrawal", async () => {
  sign.mockRejectedValueOnce(new Error("Cancelled"));
  await review();
  fireEvent.click(accept());
  await screen.findByText(/Withdrawal not submitted/);
  expect(sign).toHaveBeenCalledOnce();
  expect(requests.filter((r) => r.path === "execution/submit")).toHaveLength(0);
  expect(sendCalls).not.toHaveBeenCalled();
});
