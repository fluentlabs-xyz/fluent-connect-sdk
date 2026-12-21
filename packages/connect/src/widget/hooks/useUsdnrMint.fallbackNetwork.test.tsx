/**
 * @vitest-environment jsdom
 *
 * A Get USDnr press whose Sponsorship is refused and whose fallback, the account paying its own
 * gas, then fails: what the person reads depends on why the fallback failed, which the rejection's
 * `fallbackError` no longer says by type once it is summarized.
 *
 * The press runs over the real `createFluentBatchOp` and the `sendCalls` of
 * `useFluentZeroDevAccount` (`test/fakes/smartAccountSend.ts`) on Fluent testnet.
 *
 * Fakes, and nothing else (`test/fakes/fluentId.ts` says what each mirrors and how):
 * - `@privy-io/react-auth` 2.25.0: the signed-in user and its Signer;
 * - `@zerodev/sdk` 5.5.10 `createKernelAccount` and `@zerodev/ecdsa-validator` 5.4.9
 *   `signerToEcdsaValidator`: the smart account;
 * - `fetch`: Fluent testnet, the ZeroDev bundler, the sponsorship paymaster and
 *   fluent-connect-service.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Address } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetBoundary, stubNetwork, type Boundary } from "../../../test/fakes/fluentId";
import { renderSmartAccount } from "../../../test/fakes/smartAccountSend";
import { createFluentBatchOp, type FluentBatchApi } from "../batchOperation";
import { resetAuthTokenSessions } from "./useAuthToken";
import { useUsdnrMint } from "./useUsdnrMint";

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);

const RECIPIENT = "0x092AE7564C6611a114C20C6df766B5B35A52334A" as Address;

/** Presses Get USDnr for a Fluent ID whose boundary `script` describes, and returns the result. */
async function mintAgainst(script: Partial<Boundary>) {
  resetAuthTokenSessions();
  resetBoundary(script);
  stubNetwork();
  const account = renderSmartAccount({ sponsored: true });
  await waitFor(() => expect(account.current.privyAuthenticated).toBe(true));
  const rejections: unknown[] = [];
  const sendCalls = async (...args: Parameters<typeof account.current.sendCalls>) => {
    try {
      return await account.current.sendCalls(...args);
    } catch (error) {
      rejections.push(error);
      throw error;
    }
  };
  // Safe: `useUsdnrMint` reaches only `createBatchOp` of the Widget API.
  const widget = {
    createBatchOp: (input: Parameters<FluentBatchApi["createBatchOp"]>[0]) =>
      createFluentBatchOp(input, {
        smartAccountReady: true,
        defaultSigningMode: "silent",
        // Safe: every send here fails, so the `hashes` and `atomic` that `useWidgetExecution` adds
        // to a result are never read.
        sendCalls: sendCalls as never,
      }),
  } as unknown as FluentBatchApi;
  const view = renderHook(() =>
    useUsdnrMint({ widget, network: "testnet", gasSymbol: "ETH", track: vi.fn() }),
  );
  let result: unknown;
  await act(async () => {
    result = await view.result.current.mintUsdnr(RECIPIENT);
  });
  return { result, rejections };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useUsdnrMint after a refused Sponsorship", () => {
  it("says Fluent could not be reached when the own-gas submission gets no answer", async () => {
    const { result, rejections } = await mintAgainst({
      sponsorship: "denies",
      submissions: ["no_response"],
    });

    // The App would receive the error unchanged: a policy denial, whose fallback went unanswered.
    expect(rejections).toHaveLength(1);
    expect(rejections[0]).toMatchObject({ name: "FluentSponsorshipFallbackError", code: "denied" });
    expect(result).toEqual({
      status: "failed",
      message: "Fluent could not be reached. Check your connection and try again.",
    });
  });

  it("asks for ETH or USDnr when the own-gas submission is refused for its prefund", async () => {
    const { result } = await mintAgainst({ sponsorship: "denies", submissions: ["reject"] });

    expect(result).toEqual({
      status: "failed",
      message:
        "Not enough ETH to pay the network fee. Add ETH, or choose USDnr as the Gas payment in Settings.",
    });
  });
});
