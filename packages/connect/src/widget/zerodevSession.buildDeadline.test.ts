/**
 * @vitest-environment jsdom
 *
 * The deadline `useFluentZeroDevAccount` puts on one build of the smart account: when `refresh`,
 * which is `initialize({ throwOnError: true })`, gives up on a build, and what the next call and
 * a build that finishes past its deadline do.
 *
 * Fakes, from `test/fakes/fluentId.ts`:
 * - `@privy-io/react-auth@2.25.0`: a signed-in user with one Signer, whose provider answers
 *   `eth_chainId` or leaves it pending;
 * - `@zerodev/sdk@5.5.10` `createKernelAccount` and `@zerodev/ecdsa-validator@5.4.9`
 *   `signerToEcdsaValidator`: the smart account and its validator, the account answered when the
 *   case lets it;
 * - `fetch`: the widget chain's JSON-RPC.
 */
import { fluentTestnet } from "@fluent.xyz/connect-sdk";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SMART_ACCOUNT, boundary, resetBoundary, stubNetwork } from "../../test/fakes/fluentId";
import { FluentWidgetNetworkContext } from "./widgetNetworkContext";
import { useFluentZeroDevAccount } from "./zerodevSession";

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);

const TIMEOUT_MESSAGE = "Fluent did not answer in time. Check your connection and try again.";

function NetworkWrapper({ children }: { children: ReactNode }) {
  return createElement(
    FluentWidgetNetworkContext.Provider,
    { value: { network: "testnet", chain: fluentTestnet } },
    children,
  );
}

function renderAccount() {
  return renderHook(() => useFluentZeroDevAccount(), { wrapper: NetworkWrapper });
}

type Kernel = Awaited<ReturnType<ReturnType<typeof useFluentZeroDevAccount>["refresh"]>>;

/** Starts a `refresh()` the case does not await yet, and records how it settles. */
function startRefresh(account: { current: ReturnType<typeof useFluentZeroDevAccount> }) {
  const state: { settled: boolean; kernel?: Kernel; error?: unknown } = { settled: false };
  act(() => {
    account.current.refresh().then(
      (kernel) => Object.assign(state, { settled: true, kernel }),
      (error: unknown) => Object.assign(state, { settled: true, error }),
    );
  });
  return state;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** A `createKernelAccount` wait the case ends itself. */
function derivation() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const wait = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { wait, finish, fail };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetBoundary();
  stubNetwork();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a build that has not finished 30 000 ms after it started", () => {
  it("rejects refresh with the timeout message, and not a millisecond earlier", async () => {
    boundary.accountDerivations = [derivation().wait];
    const { result } = renderAccount();
    const refresh = startRefresh(result);

    await advance(29_999);
    expect(refresh.settled).toBe(false);

    await advance(1);
    expect(refresh.error).toBeInstanceOf(Error);
    expect((refresh.error as Error).message).toBe(TIMEOUT_MESSAGE);
    expect(result.current.error?.message).toBe(TIMEOUT_MESSAGE);
  });

  it("rejects with the same message when the Signer's provider has not answered the chain request", async () => {
    boundary.signerChainAnswers = false;
    const { result } = renderAccount();
    const refresh = startRefresh(result);

    await advance(30_000);
    expect((refresh.error as Error).message).toBe(TIMEOUT_MESSAGE);
    expect(boundary.providerRequests).toEqual(["eth_chainId"]);
    expect(boundary.accountDerivationCalls).toBe(0);
  });

  it("is followed by a second build on the next refresh, which resolves with that build's account", async () => {
    const second = derivation();
    boundary.accountDerivations = [derivation().wait, second.wait];
    const { result } = renderAccount();
    startRefresh(result);
    await advance(30_000);
    expect(boundary.accountDerivationCalls).toBe(1);

    const refresh = startRefresh(result);
    await advance(0);
    expect(boundary.accountDerivationCalls).toBe(2);
    expect(refresh.settled).toBe(false);

    second.finish();
    await advance(0);
    expect(refresh.error).toBeUndefined();
    expect(refresh.kernel?.smartAccountAddress).toBe(SMART_ACCOUNT);
    expect(result.current.smartAccountReady).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("keeps the smart account address when it finishes after a newer build", async () => {
    const first = derivation();
    boundary.accountDerivations = [first.wait];
    const { result } = renderAccount();
    startRefresh(result);
    await advance(30_000);
    const newer = startRefresh(result);
    await advance(0);
    expect(newer.kernel?.smartAccountAddress).toBe(SMART_ACCOUNT);

    first.finish();
    await advance(0);

    const after = startRefresh(result);
    await advance(0);
    expect(after.kernel?.smartAccountAddress).toBe(SMART_ACCOUNT);
    expect(result.current.smartAccountAddress).toBe(SMART_ACCOUNT);
    expect(result.current.error).toBeNull();
    expect(boundary.accountDerivationCalls).toBe(2);
  });
});

describe("a build that finishes past its deadline while a newer build is pending", () => {
  it("resolves the pending refresh with its account, and keeps the account when the newer build fails", async () => {
    const first = derivation();
    const second = derivation();
    boundary.accountDerivations = [first.wait, second.wait];
    const { result } = renderAccount();
    startRefresh(result);
    await advance(30_000);
    const retry = startRefresh(result);
    await advance(1_000);
    expect(retry.settled).toBe(false);

    first.finish();
    await advance(0);
    expect(retry.error).toBeUndefined();
    expect(retry.kernel?.smartAccountAddress).toBe(SMART_ACCOUNT);

    second.fail(new Error("the chain refused the account's read"));
    await advance(30_000);
    expect(result.current.smartAccountAddress).toBe(SMART_ACCOUNT);
    expect(result.current.smartAccountReady).toBe(true);
    expect(result.current.error).toBeNull();
    const after = startRefresh(result);
    await advance(0);
    expect(after.kernel?.smartAccountAddress).toBe(SMART_ACCOUNT);
    expect(boundary.accountDerivationCalls).toBe(2);
  });
});

describe("a build that fails before its deadline", () => {
  it("rejects refresh with the build's own error, unchanged", async () => {
    const failing = derivation();
    boundary.accountDerivations = [failing.wait];
    const { result } = renderAccount();
    const refresh = startRefresh(result);
    const refusal = new Error("the chain refused the account's read");

    await advance(1_000);
    failing.fail(refusal);
    await advance(0);

    expect(refresh.error).toBe(refusal);
    await advance(30_000);
    expect(result.current.error).toBe(refusal);
  });
});
