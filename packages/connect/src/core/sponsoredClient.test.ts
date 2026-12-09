import { fluentTestnet } from "@fluent.xyz/connect-sdk";
import {
  BaseError,
  HttpRequestError,
  RpcRequestError,
  TimeoutError,
  type Chain,
  type Hash,
} from "viem";
import { InsufficientPrefundError } from "viem/account-abstraction";
import { describe, expect, it, vi } from "vitest";

import { FluentAuthError } from "./authToken";
import { createFluentZeroDevSponsoredPaymaster } from "./zerodevPaymaster";
import {
  buildSponsoredClient,
  resolveSponsorshipBearer,
  sendWithSponsorship,
  type SponsorshipBearer,
  type SponsorshipLog,
} from "./sponsoredClient";
import { FluentSponsorshipFallbackError } from "./sponsorshipFailure";
import { isFluentFeeRejection } from "./userOperationFees";

const APP_ID = "app_8908941315934a06b738c6804ce26132";
const SPONSORSHIP_URL = "https://api.fluent-connect.dev.gblend.xyz/api/v1";
const PAYMASTER_URL = `${SPONSORSHIP_URL}/paymaster/${APP_ID}`;
/** An Auth token, as `getAuthToken()` mints it; never a Privy access token. */
const FLUENT_TOKEN = "fluent.token.first";
const FRESH_TOKEN = "fluent.token.forced-refresh";
const SPONSORED_HASH = `0x${"11".repeat(32)}` as Hash;
const RETRY_HASH = `0x${"22".repeat(32)}` as Hash;
const OWN_GAS_HASH = `0x${"33".repeat(32)}` as Hash;
const POLICY_DENIAL =
  "userOp did not match any gas sponsoring policies or (no ERC20 gas token data present)";

function policyDenial() {
  return new BaseError("sendUserOperation failed", {
    cause: new RpcRequestError({
      body: { method: "zd_sponsorUserOperation", params: [] },
      error: { code: -32602, message: POLICY_DENIAL },
      url: PAYMASTER_URL,
    }),
  });
}

type FakeClient = { id: string };
type FakeReceipt = { settledBy: string; userOpHash: Hash };

function makeLog() {
  return { debug: vi.fn(), warn: vi.fn() } satisfies SponsorshipLog;
}

/** A rejection, narrowed to the error both failed submissions make. */
function fallbackErrorOf(error: unknown): FluentSponsorshipFallbackError {
  expect(error).toBeInstanceOf(FluentSponsorshipFallbackError);
  if (!(error instanceof FluentSponsorshipFallbackError)) throw error;
  return error;
}

/** A send failure as viem wraps the paymaster proxy's HTTP answer. */
function paymasterHttpError(status: number) {
  return new BaseError("sendUserOperation failed", {
    cause: new HttpRequestError({ status, url: PAYMASTER_URL }),
  });
}

describe("resolveSponsorshipBearer", () => {
  it("gives a Fluent ID the Auth token getAuthToken() minted", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => FLUENT_TOKEN);

    await expect(
      resolveSponsorshipBearer({ accountType: "smart", getAuthToken, log }),
    ).resolves.toEqual({ token: FLUENT_TOKEN });
    expect(getAuthToken).toHaveBeenCalledTimes(1);
    expect(getAuthToken).toHaveBeenCalledWith({ fresh: false });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("forces a new exchange when the paymaster rejected the last token", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => FRESH_TOKEN);

    await expect(
      resolveSponsorshipBearer({ accountType: "smart", getAuthToken, fresh: true, log }),
    ).resolves.toEqual({ token: FRESH_TOKEN });
    expect(getAuthToken).toHaveBeenCalledWith({ fresh: true });
  });

  it("does not sponsor an External wallet, and mints it no token", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => FLUENT_TOKEN);

    await expect(
      resolveSponsorshipBearer({ accountType: "eoa", getAuthToken, log }),
    ).resolves.toEqual({ token: null, reason: "no_token" });
    expect(getAuthToken).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("asks for nothing before the widget has derived an account", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => FLUENT_TOKEN);

    await expect(
      resolveSponsorshipBearer({ accountType: undefined, getAuthToken, log }),
    ).resolves.toEqual({ token: null, reason: "no_token" });
    expect(getAuthToken).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("names the code of any FluentAuthError the exchange rejects with", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => {
      throw new FluentAuthError("origin_not_allowed", "register this origin on your App");
    });

    await expect(
      resolveSponsorshipBearer({ accountType: "smart", getAuthToken, log }),
    ).resolves.toEqual({ token: null, reason: "no_token" });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(expect.any(String), { code: "origin_not_allowed" });
  });

  it("normalizes anything else to unknown, and logs neither the error nor a token", async () => {
    const log = makeLog();
    const getAuthToken = vi.fn(async () => {
      throw new Error(`fetch failed while exchanging ${FLUENT_TOKEN}`);
    });

    await expect(
      resolveSponsorshipBearer({ accountType: "smart", getAuthToken, log }),
    ).resolves.toEqual({ token: null, reason: "no_token" });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(expect.any(String), { code: "unknown" });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(FLUENT_TOKEN);
  });
});

describe("buildSponsoredClient", () => {
  it("puts the App in the paymaster path and the Auth token in the bearer", () => {
    const createPaymaster = vi.fn((args: { bearerToken: string }) => ({
      carries: args.bearerToken,
    }));
    const createClient = vi.fn(({ paymaster }: { paymaster: { carries: string } }) => ({
      id: "sponsored",
      paymaster,
    }));
    const kernel = { chain: fluentTestnet, zeroDevRpcUrl: "https://rpc.zerodev.example" };

    const client = buildSponsoredClient({
      kernel,
      bearerToken: FLUENT_TOKEN,
      sponsorshipUrl: SPONSORSHIP_URL,
      appId: APP_ID,
      createPaymaster,
      createClient,
    });

    expect(createPaymaster).toHaveBeenCalledWith({
      chain: fluentTestnet,
      rpcUrl: PAYMASTER_URL,
      bearerToken: FLUENT_TOKEN,
    });
    expect(createClient).toHaveBeenCalledWith({
      kernel,
      paymaster: { carries: FLUENT_TOKEN },
    });
    expect(client).toEqual({ id: "sponsored", paymaster: { carries: FLUENT_TOKEN } });
  });

  it("sends the Auth token to /paymaster/{app_id} as the Authorization bearer", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 1, jsonrpc: "2.0", result: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const paymaster = buildSponsoredClient({
        kernel: { chain: fluentTestnet },
        bearerToken: FLUENT_TOKEN,
        sponsorshipUrl: SPONSORSHIP_URL,
        appId: APP_ID,
        createPaymaster: createFluentZeroDevSponsoredPaymaster,
        createClient: ({ paymaster: built }) => built,
      });

      // The answer above is not a real sponsorship result; only the request is under test.
      await paymaster
        .getPaymasterData({ chainId: fluentTestnet.id } as never)
        .catch(() => undefined);

      expect(fetchSpy).toHaveBeenCalled();
      const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe(PAYMASTER_URL);
      expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${FLUENT_TOKEN}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * One scripted operation: the bearers `resolveBearer` answers with in order, and the answers
 * `sendSponsored` gives in order — a hash for a submission that went through, an error for one
 * the paymaster refused.
 */
function harness(script: {
  bearers: SponsorshipBearer[];
  sponsored: Array<Hash | Error>;
  /** Omitted, every submission failure is read as the paymaster's. */
  isOperationFailure?: (err: unknown) => boolean;
}) {
  const bearers = [...script.bearers];
  const sponsored = [...script.sponsored];
  const log = makeLog();
  const ownGasClient: FakeClient = { id: "own-gas" };
  const resolveBearer = vi.fn(async (): Promise<SponsorshipBearer> => {
    const next = bearers.shift();
    if (!next) throw new Error("resolveBearer was called more often than the script allows");
    return next;
  });
  const buildClient = vi.fn(
    (bearerToken: string): FakeClient => ({ id: `sponsored:${bearerToken}` }),
  );
  // Takes the client so the test can read which one each attempt was made with.
  const sendSponsored = vi.fn(async (_client: FakeClient): Promise<Hash> => {
    const next = sponsored.shift();
    if (next === undefined) {
      throw new Error("sendSponsored was called more often than the script allows");
    }
    if (next instanceof Error) throw next;
    return next;
  });
  const sendOwnGas = vi.fn(async (): Promise<Hash> => OWN_GAS_HASH);
  const waitFor = vi.fn(
    async (args: { client: FakeClient; userOpHash: Hash }): Promise<FakeReceipt> => ({
      settledBy: args.client.id,
      userOpHash: args.userOpHash,
    }),
  );
  const disableSponsorship = vi.fn();

  return {
    log,
    ownGasClient,
    resolveBearer,
    buildClient,
    sendSponsored,
    sendOwnGas,
    waitFor,
    disableSponsorship,
    run: () =>
      sendWithSponsorship<FakeClient, FakeReceipt>({
        resolveBearer,
        buildClient,
        sendSponsored,
        sendOwnGas,
        ownGasClient,
        waitFor,
        disableSponsorship,
        isOperationFailure: script.isOperationFailure,
        log,
      }),
  };
}

describe("sendWithSponsorship", () => {
  it("sponsors the operation with the token it resolved, and warns not at all", async () => {
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [SPONSORED_HASH] });

    const outcome = await h.run();

    expect(h.resolveBearer).toHaveBeenCalledWith({ fresh: false });
    expect(h.buildClient).toHaveBeenCalledWith(FLUENT_TOKEN);
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      userOpHash: SPONSORED_HASH,
      receipt: { settledBy: `sponsored:${FLUENT_TOKEN}`, userOpHash: SPONSORED_HASH },
      settlementClient: { id: `sponsored:${FLUENT_TOKEN}` },
      sponsored: true,
      sponsorshipReason: undefined,
    });
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("pays own gas with reason no_token when no token could be resolved, building no client", async () => {
    const h = harness({ bearers: [{ token: null, reason: "no_token" }], sponsored: [] });

    const outcome = await h.run();

    expect(h.buildClient).not.toHaveBeenCalled();
    expect(h.sendSponsored).not.toHaveBeenCalled();
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("no_token");
    expect(outcome.settlementClient).toBe(h.ownGasClient);
    expect(outcome.receipt).toEqual({ settledBy: "own-gas", userOpHash: OWN_GAS_HASH });
    // The one warning about a missing token belongs to `resolveSponsorshipBearer`.
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("answers a first 401 with one fresh token, one rebuild and one retry", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: FRESH_TOKEN }],
      sponsored: [paymasterHttpError(401), RETRY_HASH],
    });

    const outcome = await h.run();

    expect(h.resolveBearer.mock.calls).toEqual([[{ fresh: false }], [{ fresh: true }]]);
    expect(h.buildClient.mock.calls).toEqual([[FLUENT_TOKEN], [FRESH_TOKEN]]);
    expect(h.sendSponsored).toHaveBeenCalledTimes(2);
    expect(h.sendSponsored.mock.calls[1]?.[0]).toEqual({ id: `sponsored:${FRESH_TOKEN}` });
    expect(h.sendOwnGas).not.toHaveBeenCalled();
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    // Settled through the client that submitted the retry, not the one whose token was rejected.
    expect(h.waitFor).toHaveBeenCalledTimes(1);
    expect(h.waitFor).toHaveBeenCalledWith({
      client: { id: `sponsored:${FRESH_TOKEN}` },
      userOpHash: RETRY_HASH,
    });
    expect(outcome.userOpHash).toBe(RETRY_HASH);
    expect(outcome.settlementClient).toEqual({ id: `sponsored:${FRESH_TOKEN}` });
    expect(outcome.sponsored).toBe(true);
    expect(outcome.sponsorshipReason).toBeUndefined();
    // A recoverable 401 was never "paying own gas": no warning before the refresh or after it.
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("falls back once after a second 401, with reason unauthorized and no latch", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: FRESH_TOKEN }],
      sponsored: [paymasterHttpError(401), paymasterHttpError(401)],
    });

    const outcome = await h.run();

    expect(h.sendSponsored).toHaveBeenCalledTimes(2);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("unauthorized");
    expect(outcome.settlementClient).toBe(h.ownGasClient);
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(h.log.warn).toHaveBeenCalledWith(expect.any(String), { reason: "unauthorized" });
  });

  it("latches sponsorship off on a 403 and retries nothing", async () => {
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [paymasterHttpError(403)] });

    const outcome = await h.run();

    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.resolveBearer).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsorshipReason).toBe("unauthorized");
    expect(outcome.sponsored).toBe(false);
    expect(h.log.warn).toHaveBeenCalledTimes(1);
  });

  it("latches sponsorship off on a 403 answering the retry, and attempts nothing further", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: FRESH_TOKEN }],
      sponsored: [paymasterHttpError(401), paymasterHttpError(403)],
    });

    const outcome = await h.run();

    expect(h.sendSponsored).toHaveBeenCalledTimes(2);
    expect(h.disableSponsorship).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsorshipReason).toBe("unauthorized");
    expect(h.log.warn).toHaveBeenCalledTimes(1);
  });

  it("does not refresh for a 502: the bearer was never the problem", async () => {
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [paymasterHttpError(502)] });

    const outcome = await h.run();

    expect(h.resolveBearer).toHaveBeenCalledTimes(1);
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(outcome.sponsorshipReason).toBe("unreachable");
    expect(h.log.warn).toHaveBeenCalledTimes(1);
  });

  it("does not refresh or latch for a request that timed out", async () => {
    const timeout = new BaseError("sendUserOperation failed", {
      cause: new TimeoutError({ body: { method: "zd_sponsorUserOperation" }, url: PAYMASTER_URL }),
    });
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [timeout] });

    const outcome = await h.run();

    expect(h.resolveBearer).toHaveBeenCalledTimes(1);
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(outcome.sponsorshipReason).toBe("unreachable");
    expect(h.log.warn).toHaveBeenCalledWith(
      "[fluent zerodev] sponsorship unavailable, paying own gas",
      { reason: "unreachable" },
    );
  });

  it("does not refresh for a policy denial", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }],
      sponsored: [new Error("rule refused the operation")],
    });

    const outcome = await h.run();

    expect(h.resolveBearer).toHaveBeenCalledTimes(1);
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(outcome.sponsorshipReason).toBe("denied");
  });

  it("reports the paymaster denial when the account cannot pay for the fallback", async () => {
    const sponsorshipError = policyDenial();
    const fallbackError = new InsufficientPrefundError({});
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [sponsorshipError] });
    h.sendOwnGas.mockRejectedValueOnce(fallbackError);

    const error = await h.run().catch((err: unknown) => err);

    expect(error).toMatchObject({
      name: "FluentSponsorshipFallbackError",
      sponsorshipReason: "denied",
    });
    expect(fallbackErrorOf(error).cause).toStrictEqual({
      name: "BaseError",
      message: POLICY_DENIAL,
    });
    expect(fallbackErrorOf(error).fallbackError).toStrictEqual({
      name: "InsufficientPrefundError",
      message: fallbackError.shortMessage,
    });
    expect((error as Error).message).toContain(POLICY_DENIAL);
    expect((error as Error).message).toContain(fallbackError.shortMessage);
    expect((error as Error).message).not.toContain("Request body:");
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(h.waitFor).not.toHaveBeenCalled();
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(h.log.warn).toHaveBeenCalledTimes(1);
  });

  it("still settles a funded fallback after the same policy denial", async () => {
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [policyDenial()] });

    await expect(h.run()).resolves.toMatchObject({
      userOpHash: OWN_GAS_HASH,
      sponsored: false,
      sponsorshipReason: "denied",
      settlementClient: h.ownGasClient,
    });
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(h.waitFor).toHaveBeenCalledTimes(1);
  });

  it("preserves the retry's denial when a refreshed bearer and own gas both fail", async () => {
    const sponsorshipError = policyDenial();
    const fallbackError = new Error("bundler unavailable");
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: FRESH_TOKEN }],
      sponsored: [paymasterHttpError(401), sponsorshipError],
    });
    h.sendOwnGas.mockRejectedValueOnce(fallbackError);

    const error = await h.run().catch((err: unknown) => err);

    expect(error).toMatchObject({
      sponsorshipReason: "denied",
      message: expect.stringContaining(POLICY_DENIAL),
    });
    // The retry's denial, not the first 401: a summary of the second submission's error.
    expect(fallbackErrorOf(error).cause).toStrictEqual({
      name: "BaseError",
      message: POLICY_DENIAL,
    });
    expect(fallbackErrorOf(error).fallbackError).toStrictEqual({
      name: "Error",
      message: "bundler unavailable",
    });
    expect(h.sendSponsored).toHaveBeenCalledTimes(2);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(h.waitFor).not.toHaveBeenCalled();
  });

  it("preserves the rejected bearer error when refresh returns no token and fallback fails", async () => {
    const sponsorshipError = paymasterHttpError(401);
    const fallbackError = new InsufficientPrefundError({});
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: null, reason: "no_token" }],
      sponsored: [sponsorshipError],
    });
    h.sendOwnGas.mockRejectedValueOnce(fallbackError);

    const error = await h.run().catch((err: unknown) => err);

    expect(error).toMatchObject({
      sponsorshipReason: "no_token",
      message: expect.stringContaining("HTTP request failed."),
    });
    expect(fallbackErrorOf(error).cause).toStrictEqual({
      name: "BaseError",
      message: "HTTP request failed.",
      status: 401,
    });
    expect(fallbackErrorOf(error).fallbackError).toStrictEqual({
      name: "InsufficientPrefundError",
      message: fallbackError.shortMessage,
    });
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
  });

  it("leaves an own-gas error unchanged when sponsorship was never attempted", async () => {
    const fallbackError = new InsufficientPrefundError({});
    const h = harness({ bearers: [{ token: null, reason: "no_token" }], sponsored: [] });
    h.sendOwnGas.mockRejectedValueOnce(fallbackError);

    await expect(h.run()).rejects.toBe(fallbackError);
    expect(h.sendSponsored).not.toHaveBeenCalled();
  });

  it("does not replace a fallback receipt failure with the sponsorship denial", async () => {
    const receiptError = new Error("receipt timed out");
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [policyDenial()] });
    h.waitFor.mockRejectedValueOnce(receiptError);

    await expect(h.run()).rejects.toBe(receiptError);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
  });

  it("lets a failure waiting for the receipt through: that one is not the paymaster's", async () => {
    const h = harness({ bearers: [{ token: FLUENT_TOKEN }], sponsored: [SPONSORED_HASH] });
    h.waitFor.mockRejectedValueOnce(paymasterHttpError(401));

    await expect(h.run()).rejects.toThrow();
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).not.toHaveBeenCalled();
  });
});

/**
 * The resolver and the orchestrator over one `log`, which is how the widget wires them: the
 * whole path from "which account is connected" to "what the paymaster was sent", with the
 * warning budget countable across both.
 */
describe("the sponsored-client path, end to end", () => {
  function compose(params: {
    accountType: "smart" | "eoa" | undefined;
    getAuthToken: (options?: { fresh?: boolean }) => Promise<string>;
    sendSponsored: () => Promise<Hash>;
    createPaymaster?: typeof createFluentZeroDevSponsoredPaymaster;
  }) {
    const log = makeLog();
    const ownGasClient: FakeClient = { id: "own-gas" };
    const createPaymaster = vi.fn<
      (args: { chain: Chain; rpcUrl: string; bearerToken: string }) => unknown
    >(params.createPaymaster ?? ((args) => ({ fake: true, args })));
    const sendSponsored = vi.fn(params.sendSponsored);
    const sendOwnGas = vi.fn(async (): Promise<Hash> => OWN_GAS_HASH);
    const disableSponsorship = vi.fn();

    return {
      log,
      ownGasClient,
      createPaymaster,
      sendSponsored,
      sendOwnGas,
      disableSponsorship,
      run: () =>
        sendWithSponsorship<FakeClient, FakeReceipt>({
          resolveBearer: ({ fresh }) =>
            resolveSponsorshipBearer({
              accountType: params.accountType,
              getAuthToken: params.getAuthToken,
              fresh,
              log,
            }),
          buildClient: (bearerToken) =>
            buildSponsoredClient({
              kernel: { chain: fluentTestnet },
              bearerToken,
              sponsorshipUrl: SPONSORSHIP_URL,
              appId: APP_ID,
              createPaymaster,
              createClient: () => ({ id: `sponsored:${bearerToken}` }),
            }),
          sendSponsored,
          sendOwnGas,
          ownGasClient,
          waitFor: async ({ client, userOpHash }) => ({ settledBy: client.id, userOpHash }),
          disableSponsorship,
          log,
        }),
    };
  }

  it("authenticates the paymaster with the Auth token, not a Privy access token", async () => {
    // Fails the test if the sponsored-client path reaches for Privy at all.
    const getAccessToken = vi.fn(async () => {
      throw new Error("the sponsored-client path must not consult Privy's getAccessToken");
    });
    const getAuthToken = vi.fn(async () => FLUENT_TOKEN);
    const h = compose({
      accountType: "smart",
      getAuthToken,
      sendSponsored: async () => SPONSORED_HASH,
      createPaymaster: createFluentZeroDevSponsoredPaymaster,
    });

    const outcome = await h.run();

    expect(h.createPaymaster).toHaveBeenCalledWith({
      chain: fluentTestnet,
      rpcUrl: PAYMASTER_URL,
      bearerToken: FLUENT_TOKEN,
    });
    expect(getAuthToken).toHaveBeenCalledTimes(1);
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(outcome.sponsored).toBe(true);
    expect(outcome.sponsorshipReason).toBeUndefined();
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("exchanges no token for an External wallet, and sponsors nothing", async () => {
    const getAuthToken = vi.fn(async () => FLUENT_TOKEN);
    const h = compose({
      accountType: "eoa",
      getAuthToken,
      sendSponsored: async () => SPONSORED_HASH,
    });

    const outcome = await h.run();

    expect(getAuthToken).not.toHaveBeenCalled();
    expect(h.createPaymaster).not.toHaveBeenCalled();
    expect(h.sendSponsored).not.toHaveBeenCalled();
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("no_token");
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("leaves a refused exchange paying its own gas, on one warning and no throw", async () => {
    const getAuthToken = vi.fn(async () => {
      throw new FluentAuthError("origin_not_allowed", "register this origin on your App");
    });
    const h = compose({
      accountType: "smart",
      getAuthToken,
      sendSponsored: async () => SPONSORED_HASH,
    });

    const outcome = await h.run();

    expect(h.sendSponsored).not.toHaveBeenCalled();
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("no_token");
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(h.log.warn).toHaveBeenCalledWith(expect.any(String), { code: "origin_not_allowed" });
  });

  it("spends exactly one warning when a 401's forced refresh then fails", async () => {
    const getAuthToken = vi.fn(async (options?: { fresh?: boolean }) => {
      if (options?.fresh) throw new FluentAuthError("rate_limited", "slow down");
      return FLUENT_TOKEN;
    });
    const h = compose({
      accountType: "smart",
      getAuthToken,
      sendSponsored: async () => {
        throw paymasterHttpError(401);
      },
    });

    const outcome = await h.run();

    expect(getAuthToken.mock.calls).toEqual([[{ fresh: false }], [{ fresh: true }]]);
    // Token resolution returned nothing, so there was no second client to try.
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("no_token");
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(h.log.warn).toHaveBeenCalledWith(expect.any(String), { code: "rate_limited" });
  });

  it("recovers a 401 with a fresh Auth token and stays silent", async () => {
    const getAuthToken = vi.fn(async (options?: { fresh?: boolean }) =>
      options?.fresh ? FRESH_TOKEN : FLUENT_TOKEN,
    );
    const hashes = [paymasterHttpError(401), RETRY_HASH];
    const h = compose({
      accountType: "smart",
      getAuthToken,
      sendSponsored: async () => {
        const next = hashes.shift();
        if (next instanceof Error) throw next;
        return next as Hash;
      },
      createPaymaster: createFluentZeroDevSponsoredPaymaster,
    });

    const outcome = await h.run();

    expect(h.createPaymaster.mock.calls.map((call) => call[0].bearerToken)).toEqual([
      FLUENT_TOKEN,
      FRESH_TOKEN,
    ]);
    expect(outcome.sponsored).toBe(true);
    expect(outcome.settlementClient).toEqual({ id: `sponsored:${FRESH_TOKEN}` });
    expect(h.log.warn).not.toHaveBeenCalled();
  });
});

/**
 * The bundler's fee rejection, which is the operation's failure and not the paymaster's. The
 * send has already answered it with ZeroDev's own quote by the time it gets here
 * (`widget/zerodevSession.ts`), so sponsorship must neither re-send it nor rename it.
 */
describe("sendWithSponsorship and a fee the bundler refused", () => {
  function feeRejection() {
    return new BaseError("UserOperation failed", {
      cause: new RpcRequestError({
        body: { method: "eth_sendUserOperation", params: [] },
        error: { code: -32602, message: "maxFeePerGas must be at least 1100000000" },
        url: PAYMASTER_URL,
      }),
    });
  }

  it("returns the bundler's own error and submits nothing with own gas", async () => {
    const rejection = feeRejection();
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }],
      sponsored: [rejection],
      isOperationFailure: isFluentFeeRejection,
    });

    await expect(h.run()).rejects.toBe(rejection);
    expect(h.sendSponsored).toHaveBeenCalledTimes(1);
    expect(h.sendOwnGas).not.toHaveBeenCalled();
    expect(h.resolveBearer).toHaveBeenCalledTimes(1);
    expect(h.disableSponsorship).not.toHaveBeenCalled();
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("still falls back to own gas for a policy denial", async () => {
    // The predicate is narrow on purpose: the sponsorship path keeps every failure of its own.
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }],
      sponsored: [policyDenial()],
      isOperationFailure: isFluentFeeRejection,
    });

    const outcome = await h.run();

    expect(h.sendOwnGas).toHaveBeenCalledTimes(1);
    expect(outcome.sponsored).toBe(false);
    expect(outcome.sponsorshipReason).toBe("denied");
  });

  it("still refreshes the bearer and retries on a 401", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }, { token: FRESH_TOKEN }],
      sponsored: [paymasterHttpError(401), RETRY_HASH],
      isOperationFailure: isFluentFeeRejection,
    });

    const outcome = await h.run();

    expect(h.resolveBearer).toHaveBeenNthCalledWith(2, { fresh: true });
    expect(outcome.userOpHash).toBe(RETRY_HASH);
    expect(outcome.sponsored).toBe(true);
  });

  it("still latches sponsorship off on a 403", async () => {
    const h = harness({
      bearers: [{ token: FLUENT_TOKEN }],
      sponsored: [paymasterHttpError(403)],
      isOperationFailure: isFluentFeeRejection,
    });

    await h.run();

    expect(h.disableSponsorship).toHaveBeenCalledTimes(1);
  });
});
