/**
 * @vitest-environment jsdom
 *
 * The send that follows `ensureReady` in the same tick, through the real hook.
 * `createBatchOp().execute()` keeps the `sendCalls` of the render the operation was created in,
 * where `fluentAccountReady` is still `false` while `execute()` awaits `ensureReady`: React has
 * not re-rendered yet. The route is decided by the account `ensureReady` resolved with instead.
 *
 * Fakes:
 * - `sendCallsViaExternalWallet`, the one dependency that would reach an External wallet and a
 *   node;
 * - the smart account `useFluentZeroDevAccount` returns, the hook's `smartAccount` parameter;
 * - the App account's execution and refusal under the session key opt-in, the hook's
 *   `appAccountExecution` and `appAccountRefusal` parameters.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chain, Hash, TransactionReceipt } from "viem";

import type { FluentExternalWalletState } from "../../core/types";
import type {
  FluentBatchOperationExecuteOptions,
  FluentExecuteResult,
  FluentWidgetAccount,
} from "../batchOperation";
import { sendCallsViaExternalWallet } from "../sendCallsViaExternalWallet";
import { useWidgetExecution } from "./useWidgetExecution";

vi.mock("../sendCallsViaExternalWallet", () => ({
  sendCallsViaExternalWallet: vi.fn(),
}));

type ExecutionParams = Parameters<typeof useWidgetExecution>[0];
type SmartAccount = ExecutionParams["smartAccount"];
type Kernel = NonNullable<SmartAccount["kernel"]>;

const TARGET = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E" as const;
const EOA = "0x2222222222222222222222222222222222222222" as const;
const USER_OP_HASH = `0x${"2".repeat(64)}` as Hash;
const SMART_HASH = `0x${"1".repeat(64)}` as Hash;
const EOA_HASH = `0x${"3".repeat(64)}` as Hash;

const chain = {
  id: 20994,
  name: "Fluent Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.invalid"] } },
} as const satisfies Chain;

/**
 * A kernel is only a handle in this file: the hook never reads it, it hands it to
 * `smartAccount.sendCalls`, which is where the real shape matters.
 */
const readyKernel = { signerMode: "prompt", signerSource: "privy" } as unknown as Kernel;

const receipt = { transactionHash: SMART_HASH } as unknown as TransactionReceipt;
const smartAccountResult = {
  hash: SMART_HASH,
  receipt,
  userOpHash: USER_OP_HASH,
  sponsored: false,
} as Awaited<ReturnType<SmartAccount["sendCalls"]>>;
const eoaResult: FluentExecuteResult = {
  hash: EOA_HASH,
  hashes: [EOA_HASH],
  atomic: false,
  sponsored: false,
};

const wallet = {
  configured: true,
  connected: true,
  address: EOA,
  walletClient: {},
  open: () => {},
  disconnect: () => {},
  switchChain: async () => {},
} as unknown as FluentExternalWalletState;

function smartAccountStub(overrides: Partial<SmartAccount> = {}): SmartAccount {
  return {
    smartAccountReady: false,
    kernel: null,
    ensureExecutionReady: async () => readyKernel,
    sendCalls: async () => smartAccountResult,
    ...overrides,
  };
}

function renderExecution(params: {
  fluentAccountReady: boolean;
  smartAccount: SmartAccount;
  wallet?: FluentExternalWalletState | null;
  /** What `deriveWidgetAccount` reported for this render: an EOA is execution-ready too. */
  account?: Partial<FluentWidgetAccount>;
  /** The parameters the session key opt-in sets. */
  optIn?: Partial<ExecutionParams>;
}) {
  const widgetAccount: FluentWidgetAccount = {
    connected: true,
    executionReady: false,
    executionStatus: "unavailable",
    capabilities: { atomicBatch: true, erc20Gas: true },
    ...params.account,
  };
  return renderHook(() =>
    useWidgetExecution({
      chain,
      fluentAccountReady: params.fluentAccountReady,
      wallet: params.wallet ?? null,
      smartAccount: params.smartAccount,
      widgetAccount,
      defaultSigningMode: "prompt",
      selectedGasPaymentToken: { symbol: "ETH", decimals: 18 },
      confirmBatchOperation: async () => {},
      confirmSignature: async () => {},
      refreshBalances: () => {},
      track: vi.fn(),
      ...params.optIn,
    }),
  );
}

const calls = [{ to: TARGET, data: "0x" }] as const;

beforeEach(() => {
  vi.mocked(sendCallsViaExternalWallet).mockReset();
});
afterEach(cleanup);

describe("useWidgetExecution", () => {
  it("sends through the account ensureReady produced, not the readiness flag of that render", async () => {
    const ensureExecutionReady = vi.fn<SmartAccount["ensureExecutionReady"]>(
      async () => readyKernel,
    );
    const sendCalls = vi.fn<SmartAccount["sendCalls"]>(async () => smartAccountResult);
    const { result } = renderExecution({
      fluentAccountReady: false,
      smartAccount: smartAccountStub({ ensureExecutionReady, sendCalls }),
    });

    const op = result.current.createBatchOp({ calls: [...calls] });
    await expect(op.execute()).resolves.toMatchObject({
      hash: SMART_HASH,
      userOpHash: USER_OP_HASH,
      atomic: true,
    });
    expect(ensureExecutionReady).toHaveBeenCalledOnce();
    expect(sendCalls).toHaveBeenCalledOnce();
    expect(sendCallsViaExternalWallet).not.toHaveBeenCalled();
  });

  it("hands that same account to the smart-account send, so nothing initialises twice", async () => {
    const sendCalls = vi.fn<SmartAccount["sendCalls"]>(async () => smartAccountResult);
    const { result } = renderExecution({
      fluentAccountReady: false,
      smartAccount: smartAccountStub({ sendCalls }),
    });

    await result.current.createBatchOp({ calls: [...calls] }).execute();
    expect(sendCalls.mock.calls[0]?.[2]).toBe(readyKernel);
  });

  it("passes no ready account along when the account was already ready in this render", async () => {
    const ensureExecutionReady = vi.fn<SmartAccount["ensureExecutionReady"]>(
      async () => readyKernel,
    );
    const sendCalls = vi.fn<SmartAccount["sendCalls"]>(async () => smartAccountResult);
    const { result } = renderExecution({
      fluentAccountReady: true,
      account: { executionReady: true, executionStatus: "ready", type: "smart" },
      smartAccount: smartAccountStub({
        smartAccountReady: true,
        ensureExecutionReady,
        sendCalls,
      }),
    });

    await result.current.createBatchOp({ calls: [...calls] }).execute();
    expect(ensureExecutionReady).not.toHaveBeenCalled();
    expect(sendCalls.mock.calls[0]?.[2]).toBeUndefined();
  });

  it("refuses when there is neither a ready account nor an External wallet", async () => {
    const { result } = renderExecution({
      fluentAccountReady: false,
      wallet: null,
      smartAccount: smartAccountStub({
        // A readiness path that produced nothing: no ready flag, no account and no wallet, so
        // the send has nothing to go through and refuses.
        ensureExecutionReady: async () => undefined as unknown as Kernel,
        sendCalls: async () => {
          throw new Error("the smart account should not be asked to send");
        },
      }),
    });

    await expect(result.current.createBatchOp({ calls: [...calls] }).execute()).rejects.toThrow(
      "No Fluent account is available to execute this operation",
    );
  });

  it("sends through the External wallet when no Fluent ID is ready", async () => {
    vi.mocked(sendCallsViaExternalWallet).mockResolvedValue(eoaResult);
    const sendCalls = vi.fn<SmartAccount["sendCalls"]>(async () => smartAccountResult);
    const { result } = renderExecution({
      fluentAccountReady: false,
      wallet,
      account: { executionReady: true, executionStatus: "ready", type: "eoa" },
      smartAccount: smartAccountStub({ sendCalls }),
    });

    await expect(result.current.createBatchOp({ calls: [...calls] }).execute()).resolves.toBe(
      eoaResult,
    );
    expect(sendCallsViaExternalWallet).toHaveBeenCalledOnce();
    expect(vi.mocked(sendCallsViaExternalWallet).mock.calls[0]?.[1]).toBe(wallet);
    expect(sendCalls).not.toHaveBeenCalled();
  });

  const failingTrack = () => {
    throw new Error("analytics failed");
  };

  it("resolves a Fluent ID's operation when the analytics throw", async () => {
    const { result } = renderExecution({
      fluentAccountReady: true,
      smartAccount: smartAccountStub(),
      optIn: { track: failingTrack },
    });
    await expect(
      result.current.createBatchOp({ calls: [...calls] }).execute({ confirmation: "silent" }),
    ).resolves.toMatchObject({ hash: smartAccountResult.hash });
  });

  describe("of the App account", () => {
    function renderAppAccount(
      defaultSponsorship: "auto" | "never" = "auto",
      track: ExecutionParams["track"] = vi.fn(),
    ) {
      const appAccountExecution = vi.fn(async () => smartAccountResult as FluentExecuteResult);
      const refreshBalances = vi.fn();
      const { result } = renderExecution({
        fluentAccountReady: false,
        smartAccount: smartAccountStub(),
        optIn: {
          appAccountExecution,
          appAccountRefusal: async () => new Error("refused"),
          defaultSponsorship,
          refreshBalances,
          sponsorshipUrl: "https://service.invalid",
          track,
        },
      });
      const execute = (options?: FluentBatchOperationExecuteOptions) =>
        result.current.createBatchOp({ calls: [...calls] }).execute(options);
      return { execute, appAccountExecution, refreshBalances };
    }

    it.each([
      undefined,
      {},
      { confirmation: "silent" },
      { gasPayment: { symbol: "ETH" } },
      { gasPayment: { symbol: "ETH", sponsorship: "auto" } },
    ] as const)("executes with the options %j and refreshes the balances", async (options) => {
      const { execute, appAccountExecution, refreshBalances } = renderAppAccount();
      await expect(execute(options)).resolves.toBe(smartAccountResult);
      expect(appAccountExecution).toHaveBeenCalledWith({
        encodedCalls: [{ to: TARGET, data: "0x", value: 0n }],
        confirmation: "silent",
        chain,
        sponsorshipUrl: "https://service.invalid",
        isCurrent: expect.any(Function),
      });
      expect(refreshBalances).toHaveBeenCalledOnce();
    });

    it("hands an operation that asks for a Review to the App account in prompt", async () => {
      const { execute, appAccountExecution } = renderAppAccount();
      await expect(execute({ confirmation: "prompt" })).resolves.toBe(smartAccountResult);
      expect(appAccountExecution).toHaveBeenCalledWith(
        expect.objectContaining({ confirmation: "prompt" }),
      );
    });

    it("signs for the App account in the Wallet Review, with bytes as hex and integers as decimal strings", async () => {
      const appAccountSign = vi.fn(async () => "0xabcd" as const);
      const { result } = renderExecution({
        fluentAccountReady: false,
        smartAccount: smartAccountStub(),
        optIn: { appAccountSign, appAccountRefusal: async () => new Error("refused") },
      });
      await expect(result.current.signMessage({ message: "hello" })).resolves.toBe("0xabcd");
      await expect(
        result.current.signMessage({ message: { raw: new Uint8Array([1, 255]) } }),
      ).resolves.toBe("0xabcd");
      await expect(
        result.current.signTypedData({
          domain: { name: "Test", chainId: 20994 },
          types: { Note: [{ name: "amount", type: "uint256" }] },
          primaryType: "Note",
          message: { amount: 10n ** 30n },
        }),
      ).resolves.toBe("0xabcd");
      expect(appAccountSign.mock.calls).toEqual([
        [{ message: "hello" }],
        [{ message: { raw: "0x01ff" } }],
        [
          {
            typed_data: {
              domain: { name: "Test", chainId: "20994" },
              types: { Note: [{ name: "amount", type: "uint256" }] },
              primaryType: "Note",
              message: { amount: (10n ** 30n).toString() },
            },
          },
        ],
      ]);
    });

    it.each([
      ["a Gas token", { gasPayment: { symbol: "BLEND" } }],
      ["its own gas", { gasPayment: { symbol: "ETH", sponsorship: "never" } }],
      ["a fixed gas limit", { userOperationGas: { callGasLimit: 100_000n } }],
    ] as const)("refuses an operation that asks for %s", async (_name, options) => {
      const { execute, appAccountExecution } = renderAppAccount();
      await expect(execute(options)).rejects.toThrow("refused");
      expect(appAccountExecution).not.toHaveBeenCalled();
    });

    it("resolves with the included operation when the analytics throw", async () => {
      const { execute, refreshBalances } = renderAppAccount("auto", failingTrack);
      await expect(execute()).resolves.toBe(smartAccountResult);
      expect(refreshBalances).toHaveBeenCalledOnce();
    });

    it("refuses under a config without Sponsorship unless the operation asks for it", async () => {
      const { execute, appAccountExecution } = renderAppAccount("never");
      await expect(execute()).rejects.toThrow("refused");
      expect(appAccountExecution).not.toHaveBeenCalled();
      await expect(
        execute({ gasPayment: { symbol: "ETH", sponsorship: "auto" } }),
      ).resolves.toBeDefined();
    });

    it("ends an operation once another Widget account is shown, even after it comes back", async () => {
      const appAccountExecution = vi.fn(async () => smartAccountResult as FluentExecuteResult);
      const appAccount: FluentWidgetAccount = {
        type: "smart",
        address: TARGET,
        connected: true,
        executionReady: true,
        executionStatus: "ready",
        capabilities: { atomicBatch: true, erc20Gas: true },
      };
      const { result, rerender } = renderHook(
        ({ widgetAccount }: { widgetAccount: FluentWidgetAccount }) =>
          useWidgetExecution({
            chain,
            fluentAccountReady: false,
            wallet,
            smartAccount: smartAccountStub(),
            widgetAccount,
            defaultSigningMode: "silent",
            selectedGasPaymentToken: { symbol: "ETH", decimals: 18 },
            confirmBatchOperation: async () => {},
            confirmSignature: async () => {},
            refreshBalances: () => {},
            track: vi.fn(),
            appAccountExecution,
            appAccountRefusal: async () => new Error("refused"),
          }),
        { initialProps: { widgetAccount: appAccount } },
      );
      await result.current.createBatchOp({ calls: [...calls] }).execute();
      const [[{ isCurrent }]] = appAccountExecution.mock.calls as unknown as [
        [{ isCurrent: () => boolean }],
      ];
      expect(isCurrent()).toBe(true);
      rerender({ widgetAccount: { ...appAccount, type: "eoa", address: EOA } });
      expect(isCurrent()).toBe(false);
      rerender({ widgetAccount: { ...appAccount } });
      expect(isCurrent()).toBe(false);
    });
  });
});
