/**
 * The ZeroDev and sponsorship RPC URLs per Network, the Gas tokens the ERC-20 paymaster can
 * charge, the paymaster address read once per URL and never kept after a failure, and what
 * approval of a session key operation is taken.
 *
 * Fakes: `fetch`, where the ERC-20 paymaster RPC answers `zd_pm_accounts` as
 * `@zerodev/sdk@5.5.10` asks it, and fluent-connect-service at `9467e6d2` answers
 * `POST /paymaster/{app_id}`.
 */
import {
  fluentMainnetTokenDefaults,
  fluentTestnetTokenDefaults,
  getFluentDefaultWidgetGasTokens,
  isFluentNativeToken,
} from "@fluent.xyz/connect-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createFluentSponsorshipRpcUrl,
  createFluentZeroDevErc20PaymasterRpcUrl,
  createFluentZeroDevRpcUrl,
  FluentGasPaymentError,
  getFluentZeroDevErc20PaymasterTokens,
  readFluentZeroDevErc20PaymasterAddress,
  requestSessionSponsorship,
  resolveFluentZeroDevErc20PaymasterToken,
} from "./zerodevPaymaster";

const TESTNET_PROJECT_ID = "893acc63-da39-4b57-8789-5784ed7f1969";
const MAINNET_PROJECT_ID = "216ca7d9-2b97-4894-ac23-7aa6a287dd97";

describe("createFluentZeroDevRpcUrl", () => {
  it("builds the testnet URL with the testnet project when no chain is named", () => {
    expect(createFluentZeroDevRpcUrl()).toBe(
      `https://rpc.zerodev.app/api/v3/${TESTNET_PROJECT_ID}/chain/20994`,
    );
  });

  it("keeps the testnet project for the testnet chain", () => {
    expect(createFluentZeroDevRpcUrl({ chainId: 20994 })).toBe(
      `https://rpc.zerodev.app/api/v3/${TESTNET_PROJECT_ID}/chain/20994`,
    );
  });

  it("uses the production project for the mainnet chain", () => {
    const url = createFluentZeroDevRpcUrl({ chainId: 25363 });

    expect(url).toBe(`https://rpc.zerodev.app/api/v3/${MAINNET_PROJECT_ID}/chain/25363`);
    // The two projects are funded separately: a mainnet account built on the testnet project
    // would derive a different address and bill the wrong balance.
    expect(url).not.toContain(TESTNET_PROJECT_ID);
  });

  it("lets a host's own project win over the network's", () => {
    expect(createFluentZeroDevRpcUrl({ chainId: 25363, projectId: "host-project" })).toBe(
      "https://rpc.zerodev.app/api/v3/host-project/chain/25363",
    );
  });

  it("carries the self-funded query into the ERC-20 form, per network", () => {
    expect(createFluentZeroDevErc20PaymasterRpcUrl({ chainId: 25363 })).toBe(
      `https://rpc.zerodev.app/api/v3/${MAINNET_PROJECT_ID}/chain/25363?selfFunded=true`,
    );
    expect(createFluentZeroDevErc20PaymasterRpcUrl({ chainId: 20994 })).toBe(
      `https://rpc.zerodev.app/api/v3/${TESTNET_PROJECT_ID}/chain/20994?selfFunded=true`,
    );
  });
});

describe("createFluentSponsorshipRpcUrl", () => {
  it("puts the app id in the paymaster path, with no trailing slash doubled", () => {
    expect(
      createFluentSponsorshipRpcUrl({
        sponsorshipUrl: "https://sponsorship.example/",
        appId: "app_8908941315934a06b738c6804ce26132",
      }),
    ).toBe("https://sponsorship.example/paymaster/app_8908941315934a06b738c6804ce26132");
  });
});

describe("getFluentZeroDevErc20PaymasterTokens", () => {
  it("derives address and decimals from the token definitions", () => {
    expect(getFluentZeroDevErc20PaymasterTokens("testnet")).toEqual({
      USDNR: {
        address: fluentTestnetTokenDefaults.USDnr.address,
        decimals: fluentTestnetTokenDefaults.USDnr.decimals,
        symbol: "USDnr",
      },
      BLEND: {
        address: fluentTestnetTokenDefaults.BLEND.address,
        decimals: fluentTestnetTokenDefaults.BLEND.decimals,
        symbol: "BLEND",
      },
    });
  });

  it("uses each network's own addresses", () => {
    const mainnet = getFluentZeroDevErc20PaymasterTokens("mainnet");

    expect(mainnet.USDNR?.address).toBe(fluentMainnetTokenDefaults.USDnr.address);
    expect(mainnet.USDNR?.address).not.toBe(fluentTestnetTokenDefaults.USDnr.address);
  });

  it("leaves out the native currency, which has no token to approve", () => {
    expect(getFluentZeroDevErc20PaymasterTokens("testnet")).not.toHaveProperty("ETH");
  });

  it("stays in step with the gas tokens on every network", () => {
    // A token given a `gasPriority` appears in the gas selector, and a hand-written
    // map would not know it, so the user operation paying in it would fail.
    for (const network of ["testnet", "mainnet"] as const) {
      const payable = getFluentDefaultWidgetGasTokens(network).filter(
        (token) => !isFluentNativeToken(token),
      );
      const paymaster = getFluentZeroDevErc20PaymasterTokens(network);

      expect(Object.keys(paymaster).sort()).toEqual(
        payable.map((token) => token.symbol.toUpperCase()).sort(),
      );
    }
  });
});

describe("resolveFluentZeroDevErc20PaymasterToken", () => {
  it("defaults to BLEND", () => {
    expect(resolveFluentZeroDevErc20PaymasterToken()).toMatchObject({
      address: fluentTestnetTokenDefaults.BLEND.address,
      symbol: "BLEND",
    });
  });

  it("accepts the symbol in any casing", () => {
    expect(resolveFluentZeroDevErc20PaymasterToken("USDnr")).toEqual(
      resolveFluentZeroDevErc20PaymasterToken("USDNR"),
    );
  });

  it("passes a raw address through untouched", () => {
    const address = "0x000000000000000000000000000000000000dEaD" as const;

    expect(resolveFluentZeroDevErc20PaymasterToken(address)).toEqual({ address });
  });

  it("passes an explicit token object through untouched", () => {
    const token = { address: "0x000000000000000000000000000000000000dEaD" as const, symbol: "X" };

    expect(resolveFluentZeroDevErc20PaymasterToken(token)).toBe(token);
  });

  it("throws on a symbol the paymaster cannot charge", () => {
    // Callers reach straight for `.address`, so returning undefined would send
    // `gasToken: undefined` to the paymaster instead of failing here.
    expect(() => resolveFluentZeroDevErc20PaymasterToken("ETH")).toThrow(/cannot pay gas/);
    expect(() => resolveFluentZeroDevErc20PaymasterToken("NOPE")).toThrow(/BLEND, USDNR/);
  });
});

/**
 * The ZeroDev ERC-20 paymaster as `fetch` reaches it: `zd_pm_accounts` answered with `answer`
 * (a JSON-RPC result, or an error when `answer` is an `Error`). Each test uses its own RPC URL,
 * since the module keeps an address it was given per URL.
 */
function stubPaymaster(answer: unknown) {
  const fetch = vi.fn(async (_input: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? "{}") as { id?: unknown; method?: string };
    if (body.method !== "zd_pm_accounts") throw new Error(`unexpected request ${body.method}`);
    const reply =
      answer instanceof Error
        ? { jsonrpc: "2.0", id: body.id, error: { code: -32602, message: answer.message } }
        : { jsonrpc: "2.0", id: body.id, result: answer };
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("readFluentZeroDevErc20PaymasterAddress", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names the paymaster zd_pm_accounts returns, and asks only once per URL", async () => {
    const fetch = stubPaymaster(["0x9999999999999999999999999999999999999999"]);
    const read = () =>
      readFluentZeroDevErc20PaymasterAddress({ paymasterRpcUrl: "https://pm.test/once" });

    await expect(read()).resolves.toBe("0x9999999999999999999999999999999999999999");
    await expect(read()).resolves.toBe("0x9999999999999999999999999999999999999999");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["an error", new Error("no paymaster")],
    ["no address", []],
    ["something that is no address", ["0x1234"]],
  ])("rejects with FluentGasPaymentError paymaster_unavailable on %s", async (label, answer) => {
    const fetch = stubPaymaster(answer);
    const read = () =>
      readFluentZeroDevErc20PaymasterAddress({ paymasterRpcUrl: `https://pm.test/${label}` });

    const error = await read().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(FluentGasPaymentError);
    expect(error).toMatchObject({ name: "FluentGasPaymentError", code: "paymaster_unavailable" });
    // Never kept: the next operation asks again.
    await read().catch(() => {});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("requestSessionSponsorship", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
  const PAYMASTER_DATA = `0x01${"00".repeat(12)}${"7b".repeat(65)}`;
  const APPROVAL = {
    paymaster: PAYMASTER,
    paymasterData: PAYMASTER_DATA,
    callGasLimit: "0x1",
    verificationGasLimit: "0x2",
    preVerificationGas: "0x3",
    paymasterVerificationGasLimit: "0x4",
    paymasterPostOpGasLimit: "0x0",
  };
  /** Answers the request with `change` made to the service's approval of it. */
  function ask(change: (answer: Record<string, unknown>) => Record<string, unknown>) {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const { id } = JSON.parse(String(init.body)) as { id: number };
      return new Response(JSON.stringify(change({ jsonrpc: "2.0", id, result: APPROVAL })));
    });
    return requestSessionSponsorship({
      sponsorshipUrl: "https://service.test",
      appId: "app_test",
      authToken: "token",
      chainId: 20994,
      userOperation: {},
      paymaster: PAYMASTER,
    });
  }

  it("returns the approval of the paymaster the grant pins", async () => {
    await expect(ask((answer) => answer)).resolves.toEqual({
      paymaster: PAYMASTER,
      paymasterData: PAYMASTER_DATA,
      callGasLimit: 1n,
      verificationGasLimit: 2n,
      preVerificationGas: 3n,
      paymasterVerificationGasLimit: 4n,
      paymasterPostOpGasLimit: 0n,
    });
  });

  it.each([
    [
      "another paymaster",
      { result: { ...APPROVAL, paymaster: "0x1111111111111111111111111111111111111111" } },
    ],
    ["no paymaster", { result: { ...APPROVAL, paymaster: undefined } }],
    ["paymaster data of another length", { result: { ...APPROVAL, paymasterData: "0x01" } }],
    ["another request's id", { id: 0 }],
    ["an error beside the approval", { error: { code: -32000, message: "grant_absent" } }],
  ])("refuses an approval with %s as request_failed", async (_name, change) => {
    await expect(ask((answer) => ({ ...answer, ...change }))).rejects.toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      status: 200,
    });
  });

  const UNAVAILABLE = "call gas estimate unavailable";
  it.each([
    ["a reason of the grant under another code", -32603, "grant_ended", undefined],
    ["a reason of the budget under another code", -32603, "not sponsored", "insufficient_budget"],
    ["a reason beside the code of unreadable parameters", -32602, "out_of_policy", undefined],
    ["a rule's reason beside the code of a missing method", -32601, "not sponsored", "app_limit"],
    ["a sentence under a code of its own", -32050, "this operation is not sponsored", undefined],
    ["a name in the message and another in the data", -32000, "app_disabled", "app_limit"],
    ["a retryable reason beside a rule's", -32000, UNAVAILABLE, "app_limit"],
  ])("takes %s for no refusal it knows", async (_name, code, message, dataCode) => {
    const data = dataCode && { code: dataCode, sentence: message };
    await expect(
      ask(({ result: _, ...answer }) => ({ ...answer, error: { code, message, data } })),
    ).rejects.toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
      status: 200,
      cause: { status: 200, rpcCode: code, message, ...(dataCode && { dataCode }) },
    });
  });

  /** Answers the request with HTTP `status` and `error` under `id`, the request's own by default. */
  function answerWith(status: number, error: unknown, id?: number) {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body)) as { id: number };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? sent.id, error }), {
        status,
        headers: { "Content-Type": "application/json", "Retry-After": "1" },
      });
    });
    return requestSessionSponsorship({
      sponsorshipUrl: "https://service.test",
      appId: "app_test",
      authToken: "token",
      chainId: 20994,
      userOperation: {},
      paymaster: PAYMASTER,
    });
  }
  const SLOW = "The network was slow to estimate the operation, so it was not sent. Try again.";

  it.each(["call gas estimate timed out, retry", "connect is busy"])(
    "reads HTTP 503 with -32603 %s as a slow estimate, keeping its cause",
    async (message) => {
      const error = await answerWith(503, { code: -32603, message }).catch((thrown) => thrown);
      expect(error).toMatchObject({
        name: "FluentAuthError",
        code: "request_failed",
        status: 503,
        message: SLOW,
        cause: { status: 503, rpcCode: -32603, message, retryAfter: "1" },
      });
      expect(error.message).not.toContain("did not approve");
    },
  );

  it("words an unavailable estimate under HTTP 200 as a slow one", async () => {
    await expect(answerWith(200, { code: -32000, message: UNAVAILABLE })).rejects.toMatchObject({
      code: "request_failed",
      message: SLOW,
      cause: { status: 200, rpcCode: -32000, message: UNAVAILABLE },
    });
  });

  it.each([
    ["HTTP 502", 502, -32603, undefined],
    ["HTTP 504", 504, -32603, undefined],
    ["HTTP 503 with another code", 503, -32000, undefined],
    ["HTTP 503 under another request's id", 503, -32603, 0],
  ])("reads %s as a bare request_failed", async (_name, status, code, id) => {
    const error = await answerWith(status, { code, message: "connect is busy" }, id).catch(
      (thrown) => thrown,
    );
    expect(error).toMatchObject({ code: "request_failed", status, cause: { status } });
    expect(error.cause).not.toHaveProperty("rpcCode");
    expect(error.message).toBe(
      `The App's Sponsorship did not approve the operation (HTTP ${status})`,
    );
  });

  it("keeps the refusal's own words for any other refusal", async () => {
    await expect(
      answerWith(200, { code: -32000, message: "session_nonce_conflict" }),
    ).rejects.toMatchObject({
      code: "request_failed",
      message: "The App's Sponsorship did not approve the operation: session_nonce_conflict",
    });
  });

  it("takes an answer that is not JSON-RPC 2.0 for no refusal it knows", async () => {
    const error = { code: -32000, message: "grant_ended" };
    await expect(ask(({ id }) => ({ id, error }))).rejects.toMatchObject({
      code: "request_failed",
      status: 200,
    });
  });
});
