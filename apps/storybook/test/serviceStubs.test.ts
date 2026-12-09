/**
 * @vitest-environment jsdom
 *
 * `FLUENT_RPC_STUBS` answers the reads of the Send page's fee estimate with fixed values: each
 * stub answers `eth_estimateGas` and `eth_gasPrice` with a `result`, the same one whatever the
 * call's id and parameters, never the `is not stubbed` error. The Send page's own fee estimate,
 * `useTransferFeeEstimate` on the testnet chain, comes out ready for a native transfer and for a
 * token transfer, every JSON-RPC call it makes answered with a `result` and none with an `error`,
 * and its figure is the same on every run.
 *
 * Fakes: the network, a `fetch` that answers only from `FLUENT_RPC_STUBS` (`url` matched as a
 * prefix, its `body` function called with `{ url, body }`, the request's body parsed as JSON) and
 * records each JSON-RPC call it is asked and what it answered.
 */
import { useTransferFeeEstimate } from "@fluent.xyz/connect/internal/widget/hooks/useTransferFeeEstimate";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COUNTERPARTY, EXTERNAL_WALLET, FLUENT_ID, token } from "../src/fixtures";
import type { NetworkStubRequest } from "../src/networkStubs";
import { FLUENT_RPC_STUBS, TESTNET } from "../src/serviceStubs";

const RPC_URL = TESTNET.rpcUrls.default.http[0] ?? "";

/** What a stub's `body` function answers for `request`, settled. */
async function answer(request: NetworkStubRequest): Promise<Record<string, unknown>> {
  const stub = FLUENT_RPC_STUBS.find((candidate) => request.url.startsWith(candidate.url));
  expect(stub, `a stub answers ${request.url}`).toBeDefined();
  const body = stub?.body;
  const answered = typeof body === "function" ? await body(request) : body;
  return answered as Record<string, unknown>;
}

/** One JSON-RPC call the fake network was asked, and what the stub answered it with. */
type Exchange = { method: string; answered: Record<string, unknown> };

/** Installs a `fetch` answering from `FLUENT_RPC_STUBS`; returns the calls it answers. */
function fakeNetwork(): Exchange[] {
  const exchanges: Exchange[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
    const answered = await answer({ url, body });
    exchanges.push({ method: String(body.method), answered });
    return new Response(JSON.stringify(answered), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return exchanges;
}

/** The Send page's fee estimate of `amount` of `symbol`, once it settled. */
async function settledEstimate(symbol: string, amount: bigint) {
  const { result, unmount } = renderHook(() =>
    useTransferFeeEstimate({
      chain: TESTNET,
      account: FLUENT_ID,
      token: token(symbol),
      to: COUNTERPARTY,
      amount,
    }),
  );
  // The estimate waits out its typing debounce before it asks the chain.
  await waitFor(() => expect(result.current.status).not.toMatch(/^(idle|loading)$/), {
    timeout: 3000,
  });
  const settled = result.current;
  unmount();
  return settled;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FLUENT_RPC_STUBS", () => {
  it.each(["eth_estimateGas", "eth_gasPrice"])(
    "answers %s with one fixed result, whatever the call's id and parameters",
    async (method) => {
      const first = await answer({
        url: RPC_URL,
        body: { jsonrpc: "2.0", id: 7, method, params: [{ from: FLUENT_ID, to: COUNTERPARTY }] },
      });
      const second = await answer({
        url: RPC_URL,
        body: {
          jsonrpc: "2.0",
          id: 8,
          method,
          params: [{ from: FLUENT_ID, to: EXTERNAL_WALLET, value: "0x1" }],
        },
      });

      expect(first).not.toHaveProperty("error");
      expect(second).not.toHaveProperty("error");
      expect(first.id).toBe(7);
      expect(second.id).toBe(8);
      expect(first.result).toMatch(/^0x[0-9a-f]+$/);
      expect(second.result).toBe(first.result);
    },
  );

  it.each([
    ["a native transfer", "ETH", 10n ** 16n],
    ["a token transfer", "USDnr", 10_000n],
  ])(
    "answers every call of the Send page's fee estimate of %s with a result, and the estimate comes out ready and the same each run",
    async (_, symbol, amount) => {
      const exchanges = fakeNetwork();
      const first = await settledEstimate(symbol, amount);
      const second = await settledEstimate(symbol, amount);

      expect(exchanges.length).toBeGreaterThan(0);
      expect(
        exchanges
          .filter(({ answered }) => !("result" in answered) || "error" in answered)
          .map(({ method, answered }) => `${method}: ${JSON.stringify(answered.error)}`),
      ).toEqual([]);
      expect([...new Set(exchanges.map(({ method }) => method))].sort()).toEqual([
        "eth_estimateGas",
        "eth_gasPrice",
      ]);
      expect(first.status).toBe("ready");
      expect(first.status === "ready" && first.wei).toBeGreaterThan(0n);
      expect(second).toEqual(first);
    },
  );
});
