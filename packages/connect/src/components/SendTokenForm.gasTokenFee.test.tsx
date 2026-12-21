/**
 * @vitest-environment jsdom
 *
 * The Send page, the one widget flow with a fee selector, when its operation's fee cannot be
 * paid. When the Gas token cannot cover the fee, the page says what happened, offers paying the
 * fee in ETH, and choosing that makes ETH the fee of the next send. When Sponsorship is refused
 * and the account cannot pay the fee in ETH, the page says to add ETH or to choose USDnr as the
 * Gas payment. The form runs over the real `useTokenTransfer` and `createFluentBatchOp`, as
 * `FluentWidgetContent` wires them.
 *
 * Fakes:
 * - the executor's `sendCalls`, which rejects the first send with `FluentGasPaymentError` code
 *   `insufficient_gas_token`, as `zerodevSession.gasTokenFee.test.ts` shows the real one does,
 *   and resolves the next; in the cases of an account that cannot pay the gas, it calls through to
 *   the real `sendCalls` of `useFluentZeroDevAccount` (`test/fakes/smartAccountSend.ts`), whose
 *   own fakes from `test/fakes/fluentId.ts` are `@privy-io/react-auth@2.25.0`,
 *   `@zerodev/sdk@5.5.10` `createKernelAccount`, `@zerodev/ecdsa-validator@5.4.9`
 *   `signerToEcdsaValidator`, and `fetch` for Fluent testnet, the ZeroDev bundler, the
 *   sponsorship paymaster and fluent-connect-service;
 * - `fetch`, which the fee estimate reaches and which fails, so the estimate decides nothing,
 *   outside those cases.
 */
import {
  fluentTokenIdentity,
  type FluentDisplayToken,
  type FluentTokenBalance,
} from "@fluent.xyz/connect-sdk";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hash } from "viem";

import { resetBoundary, stubNetwork, type Boundary } from "../../test/fakes/fluentId";
import { renderSmartAccount } from "../../test/fakes/smartAccountSend";
import { FluentGasPaymentError } from "../core/zerodevPaymaster";
import {
  createFluentBatchOp,
  type FluentBatchApi,
  type FluentBatchOperationExecuteOptions,
} from "../widget/batchOperation";
import { resetAuthTokenSessions } from "../widget/hooks/useAuthToken";
import { useTokenTransfer } from "../widget/hooks/useTokenTransfer";
import { SendTokenForm } from "./SendTokenForm";

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);

const SMART_ACCOUNT = "0x092AE7564C6611a114C20C6df766B5B35A52334A";
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const TRANSACTION_HASH = `0x${"cc".repeat(32)}` as Hash;
const COPY = "Not enough USDnr to pay the network fee. Pay the fee in ETH or add USDnr.";
const CANNOT_PAY_GAS =
  "Not enough ETH to pay the network fee. Add ETH, or choose USDnr as the Gas payment in Settings.";
function display(definition: Omit<FluentDisplayToken, "source" | "identity">): FluentDisplayToken {
  return { ...definition, source: "default", identity: fluentTokenIdentity(definition) };
}

const ETH = display({ chainId: 20994, symbol: "ETH", name: "Ether", decimals: 18, native: true });
const USDNR = display({
  chainId: 20994,
  symbol: "USDnr",
  name: "USDnr",
  decimals: 6,
  address: "0x279a6DC6354374473f6f3CFB3999e6C2e146f8a1",
});

function balance(token: FluentDisplayToken, raw: bigint): FluentTokenBalance {
  return { ...token, raw, formatted: null, status: "ready" };
}

/** The `gasPayment` of every operation the executor was asked to send. */
let sentGasPayments: FluentBatchOperationExecuteOptions["gasPayment"][];
let sendCalls: ReturnType<typeof vi.fn>;

function SendPage({ defaultGasSymbol = "USDnr" }: { defaultGasSymbol?: string }) {
  // Safe: `useTokenTransfer` reaches only `createBatchOp` of the Widget API.
  const widget = {
    createBatchOp: (input: Parameters<FluentBatchApi["createBatchOp"]>[0]) =>
      createFluentBatchOp(input, {
        smartAccountReady: true,
        defaultSigningMode: "silent",
        sendCalls: sendCalls as never,
      }),
  } as unknown as FluentBatchApi;
  const onSend = useTokenTransfer({
    widget,
    track: () => {},
    beginTransfer: () => "pending",
    settleTransfer: () => {},
    endTransfer: () => {},
  });
  return (
    <SendTokenForm
      tokens={[ETH, USDNR]}
      balances={[balance(ETH, 10n ** 18n), balance(USDNR, 5_000_000n)]}
      balancesBusy={false}
      accountAddress={SMART_ACCOUNT}
      gasTokens={[ETH, USDNR]}
      defaultGasSymbol={defaultGasSymbol}
      onSend={onSend}
      onSent={() => {}}
    />
  );
}

async function fillAndSend() {
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: RECIPIENT } });
  fireEvent.change(screen.getByLabelText("Amount of ETH to send"), { target: { value: "0.1" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Send ETH$/ }));
  });
}

beforeEach(() => {
  sentGasPayments = [];
  sendCalls = vi.fn(async (_calls: unknown, options: FluentBatchOperationExecuteOptions) => {
    sentGasPayments.push(options.gasPayment);
    if (options.gasPayment?.symbol === "USDnr") {
      throw new FluentGasPaymentError(
        "insufficient_gas_token" as never,
        "The paymaster could not charge the fee in USDnr: the balance does not cover it",
      );
    }
    return { hash: TRANSACTION_HASH, hashes: [TRANSACTION_HASH], atomic: true };
  });
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in tests");
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Send page's fee selector after insufficient_gas_token", () => {
  it("shows the copy and offers paying the fee in ETH", async () => {
    render(<SendPage />);

    await fillAndSend();

    expect(sentGasPayments.map((payment) => payment?.symbol)).toEqual(["USDnr"]);
    expect(screen.getAllByText(COPY).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /(pay|switch|use).*\bETH\b/i })).toBeTruthy();
  });

  it("selects ETH as the fee when the offer is chosen, and the next send pays in ETH", async () => {
    render(<SendPage />);
    await fillAndSend();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /(pay|switch|use).*\bETH\b/i }));
    });

    expect(screen.getByLabelText("Token the fee is paid in").textContent).toContain("ETH");
    expect(screen.getByLabelText("Token the fee is paid in").textContent).not.toContain("USDnr");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Send ETH$/ }));
    });
    expect(sentGasPayments.map((payment) => payment?.symbol)).toEqual(["USDnr", "ETH"]);
  });
});

describe("the Send page when the account cannot pay the gas", () => {
  const cases: Array<[string, Partial<Boundary>, boolean]> = [
    ["Sponsorship is refused", { sponsorship: "denies", submissions: ["reject"] }, true],
    ["Sponsorship is off", { submissions: ["reject"] }, false],
  ];
  it.each(cases)(
    "asks for ETH or USDnr as the Gas payment when %s, and shows no bundler text",
    async (_case, script, sponsored) => {
      resetAuthTokenSessions();
      resetBoundary(script);
      stubNetwork();
      const account = renderSmartAccount({ sponsored });
      await waitFor(() => expect(account.current.privyAuthenticated).toBe(true));
      let sent: Promise<unknown> = Promise.resolve();
      sendCalls.mockImplementation(
        (calls: unknown, options: FluentBatchOperationExecuteOptions) => {
          sentGasPayments.push(options.gasPayment);
          sent = account.current.sendCalls(calls as never, options as never);
          return sent;
        },
      );
      render(<SendPage defaultGasSymbol="ETH" />);

      await fillAndSend();
      await act(() => sent.catch(() => undefined));

      expect(sentGasPayments.map((payment) => payment?.symbol)).toEqual(["ETH"]);
      await expect(sent).rejects.toBeDefined();
      expect(screen.queryAllByText(/AA21/)).toHaveLength(0);
      expect(screen.queryAllByText(CANNOT_PAY_GAS)).not.toHaveLength(0);
    },
  );
});
