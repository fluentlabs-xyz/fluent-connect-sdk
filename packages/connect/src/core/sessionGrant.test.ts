/**
 * @vitest-environment jsdom
 *
 * Keeping and recovering a Session grant: the grant is kept per App, App account, chain and
 * session key, beside the known grant a logout deletes at the service, and is read back only for
 * that same key while its validity lasts; storage that refuses the write leaves no usable grant
 * and says so. A grant whose window return was lost is read from `GET /me/grant` with the App's
 * Auth token, and only a live, usable answer yields the grant's twelve fields.
 *
 * Fakes, at the boundaries only: `fetch` answers as fluent-connect-service at
 * 3bce7a922a8fb214c71b60cd13c71cd674477ec3 does (`docs/session-grants.md`, `wire: grant-live` and
 * `wire: grant-absent`, errors `{ code, message }` with the status outside the body); jsdom's
 * `localStorage` is the browser's, made to refuse writes where a case says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readKnownSessionGrant } from "./sessionGrantCleanup";

import * as grants from "./sessionGrant";

type Grant = Parameters<typeof grants.storeSessionGrant>[0];

const SERVICE = "https://api.fluent-connect.dev.gblend.xyz/api/v1";
const APP_ID = "app_8908941315934a06b738c6804ce26132";
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const X = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const Y = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const PUBKEY = `0x04${X.slice(2)}${Y.slice(2)}`;
const OTHER_PUBKEY = `0x04${X.slice(2)}b01cbd1c01e58065711814b583f061e9d431cca994cea1313449bf97c840ae0a`;
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const VALID_AFTER = 1_800_000_000;
const VALID_UNTIL = 1_800_003_600;

const GRANT = {
  app_id: APP_ID,
  app_origin: "http://localhost:5173",
  chain_id: 20994,
  account: ACCOUNT,
  session_pubkey: { x: X, y: Y },
  revision: 1,
  policy: {
    rules: [
      {
        target: BLEND,
        signature: "transfer(address,uint256)",
        selector: "0xa9059cbb",
        arguments: [
          { name: "to", type: "address", equals: "account" },
          { name: "amount", type: "uint256", equals: "0" },
        ],
        native_value_per_call: "0",
        registry_entry_id: "6f0e8d2a-4b1c-4e2f-9a3b-1c2d3e4f5a6b",
      },
    ],
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
    period: "utc_day",
    paymaster: "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
    permission_flag: "0x0002",
    valid_after: VALID_AFTER,
    valid_until: VALID_UNTIL,
  },
  permission_id: "0xd41134e3",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: "0x0000000000000000000000000000000000000000", selector: "0xe9ae5c53" },
  validity: { valid_after: VALID_AFTER, valid_until: VALID_UNTIL },
};

const LIVE = {
  grant_id: "0e5c4f1a-2b3d-4c5e-8f6a-7b8c9d0e1f2a",
  status: "live",
  end_reason: null,
  usable: true,
  unusable_reason: null,
  expires_at: VALID_UNTIL,
  remaining: { period: "utc_day", native: "0", tokens: [{ token: BLEND, amount: "0" }] },
  ...GRANT,
};

const READ = {
  appId: APP_ID,
  account: ACCOUNT,
  chainId: 20994,
  pubkey: PUBKEY,
  now: VALID_AFTER + 100,
};

type Request = { url: string; method: string; authorization: string | null };
let requests: Request[];

/** Answers every `fetch` with `status` and `body`, recording what was asked. */
function serviceAnswers(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        authorization: headers.get("authorization"),
      });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

beforeEach(() => {
  requests = [];
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("fetchSessionGrant", () => {
  const lookup = () =>
    grants.fetchSessionGrant({
      publicApiUrl: SERVICE,
      authToken: "app-token",
      chainId: 20994,
      pubkey: PUBKEY,
    });

  it("reads GET /me/grant for the chain and the key with the App's Auth token", async () => {
    serviceAnswers(200, LIVE);
    await lookup();
    expect(requests).toEqual([
      {
        url: `${SERVICE}/me/grant?chain_id=20994&pubkey=${PUBKEY}`,
        method: "GET",
        authorization: "Bearer app-token",
      },
    ]);
  });

  it("answers the twelve grant fields of a live, usable grant, without its lifecycle", async () => {
    serviceAnswers(200, LIVE);
    await expect(lookup()).resolves.toEqual(GRANT);
  });

  it.each<[string, unknown]>([
    ["absent", { status: "absent" }],
    [
      "ended by its holder",
      {
        ...LIVE,
        status: "ended",
        end_reason: "revoked",
        usable: false,
        unusable_reason: "grant_ended",
      },
    ],
    [
      "expired",
      {
        ...LIVE,
        status: "ended",
        end_reason: "expired",
        usable: false,
        unusable_reason: "grant_ended",
      },
    ],
    [
      "ended with its revision",
      {
        ...LIVE,
        status: "ended",
        end_reason: "revision_revoked",
        usable: false,
        unusable_reason: "grant_ended",
      },
    ],
    ["live in a disabled App", { ...LIVE, usable: false, unusable_reason: "app_disabled" }],
    [
      "live with session keys off",
      { ...LIVE, usable: false, unusable_reason: "session_keys_disabled" },
    ],
    ["missing its status", { ...LIVE, status: undefined }],
    ["missing whether it is usable", { ...LIVE, usable: undefined }],
  ])("answers null for a grant that is %s", async (_name, body) => {
    serviceAnswers(200, body);
    await expect(lookup()).resolves.toBe(null);
  });

  it("rejects with FluentAuthError carrying the status when the service refuses", async () => {
    serviceAnswers(401, { code: "invalid_token", message: "a valid Fluent token is required" });
    await expect(lookup()).rejects.toMatchObject({ name: "FluentAuthError", status: 401 });
  });

  it("rejects with FluentAuthError request_failed when the request does not reach the service", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(lookup()).rejects.toMatchObject({
      name: "FluentAuthError",
      code: "request_failed",
    });
  });
});

describe("storeSessionGrant and readSessionGrant", () => {
  it("keeps the grant for its App, account, chain and key, and reads it back", () => {
    expect(grants.storeSessionGrant(GRANT as Grant)).toBe(true);
    expect(grants.readSessionGrant(READ)).toEqual(GRANT);
  });

  it("records the known grant a logout deletes at the service", () => {
    grants.storeSessionGrant(GRANT as Grant);
    expect(readKnownSessionGrant(APP_ID, ACCOUNT, 20994)).toEqual({
      chainId: 20994,
      pubkey: PUBKEY,
    });
  });

  it.each<[string, Partial<typeof READ>]>([
    ["another App", { appId: "app_00000000000000000000000000000000" }],
    ["another account", { account: "0x2222222222222222222222222222222222222222" }],
    ["another chain", { chainId: 20993 }],
    ["another session key", { pubkey: OTHER_PUBKEY }],
    ["the time the grant ends", { now: VALID_UNTIL }],
  ])("reads no grant for %s", (_name, change) => {
    grants.storeSessionGrant(GRANT as Grant);
    expect(grants.readSessionGrant({ ...READ, ...change })).toBe(null);
  });

  it("reads the grant for the account written in any case", () => {
    grants.storeSessionGrant(GRANT as Grant);
    expect(grants.readSessionGrant({ ...READ, account: ACCOUNT.toLowerCase() })).toEqual(GRANT);
  });

  it("reads no grant once the known grant is forgotten, as a logout forgets it", async () => {
    const { forgetKnownSessionGrant } = await import("./sessionGrantCleanup");
    grants.storeSessionGrant(GRANT as Grant);
    forgetKnownSessionGrant(APP_ID, ACCOUNT, 20994);
    expect(grants.readSessionGrant(READ)).toBe(null);
  });

  it("reads no grant from a record kept for another key under the same App account", () => {
    grants.storeSessionGrant({
      ...GRANT,
      session_pubkey: { x: X, y: `0x${OTHER_PUBKEY.slice(-64)}` },
    } as Grant);
    expect(grants.readSessionGrant(READ)).toBe(null);
  });

  it("answers false, keeps no usable grant and throws nothing when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    expect(grants.storeSessionGrant(GRANT as Grant)).toBe(false);
    expect(grants.readSessionGrant(READ)).toBe(null);
  });

  it("answers null and throws nothing when storage refuses the read", () => {
    grants.storeSessionGrant(GRANT as Grant);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    });
    expect(grants.readSessionGrant(READ)).toBe(null);
  });
});
