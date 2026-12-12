/**
 * Verifying a Session grant before the widget keeps it: the permission is rebuilt with the
 * installed `@zerodev/permissions` from the grant's own policy and the App's own session public
 * key, and the grant is usable only when the rebuilt 4-byte id equals its `permission_id` and every
 * other field binds the App, origin, account, chain, key, action and validity it is checked for.
 * A grant that fails any of it is `null`, never an exception, and never a partly trusted grant.
 *
 * The vectors are fluent-connect-service at 3bce7a922a8fb214c71b60cd13c71cd674477ec3,
 * `internal/sessiongrant/testdata/compiler-vectors.json`, which the service's own compiler
 * reproduces: a fixture whose session key is the P-256 generator point and whose account is
 * synthetic. Each id under "mutations" is the id that file gives the changed input.
 *
 * Nothing is faked: `toPermissionValidator` is the installed one, wrapped only to record its
 * arguments.
 */
import * as permissions from "@zerodev/permissions";
import { describe, expect, it, vi } from "vitest";

vi.mock("@zerodev/permissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zerodev/permissions")>();
  return { ...actual, toPermissionValidator: vi.fn(actual.toPermissionValidator) };
});

import { verifySessionGrant } from "./sessionGrantPolicy";

const APP_ID = "app_8908941315934a06b738c6804ce26132";
const APP_ORIGIN = "http://localhost:5173";
const CHAIN_ID = 20994;
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const X = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const Y = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
/** The same point with `y` negated: another valid P-256 public key, the vector's "key" mutation. */
const NEGATED_Y = "0xb01cbd1c01e58065711814b583f061e9d431cca994cea1313449bf97c840ae0a";
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const ONE = "0x0000000000000000000000000000000000000001";
const ZERO = "0x0000000000000000000000000000000000000000";
const VALID_AFTER = 1_800_000_000;
const VALID_UNTIL = 1_800_003_600;

const pubkeyOf = (x: string, y: string) => `0x04${x.slice(2)}${y.slice(2)}`;

/** The twelve fields of a Session grant, as the wallet sends it and the service stores it. */

/** The item at `index` of a fixture list, which every case here names by position. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  expect(item, `fixture item ${index}`).toBeDefined();
  return item as T;
}

const GRANT = {
  app_id: APP_ID,
  app_origin: APP_ORIGIN,
  chain_id: CHAIN_ID,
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
      {
        target: ST_BLEND,
        signature: "deposit(uint256,address)",
        selector: "0x6e553f65",
        arguments: [
          { name: "assets", type: "uint256", equals: "0" },
          { name: "receiver", type: "address", equals: "account" },
        ],
        native_value_per_call: "0",
        registry_entry_id: "7a1f9e3b-5c2d-4f3a-8b4c-2d3e4f5a6b7c",
      },
    ],
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
    period: "utc_day",
    paymaster: PAYMASTER,
    permission_flag: "0x0002",
    valid_after: VALID_AFTER,
    valid_until: VALID_UNTIL,
  },
  permission_id: "0xd41134e3",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: ZERO, selector: "0xe9ae5c53" },
  validity: { valid_after: VALID_AFTER, valid_until: VALID_UNTIL },
};

type Grant = typeof GRANT;

const CONTEXT = {
  appId: APP_ID,
  appOrigin: APP_ORIGIN,
  chainId: CHAIN_ID,
  account: ACCOUNT,
  pubkey: pubkeyOf(X, Y),
  now: VALID_AFTER + 100,
};

/** A deep copy of the canonical grant with `change` applied. */
function grantWith(change: (grant: Grant) => void): Grant {
  const grant = structuredClone(GRANT);
  change(grant);
  return grant;
}

const recorded = vi.mocked(permissions.toPermissionValidator);

describe("verifySessionGrant on the canonical grant", () => {
  it("accepts the grant whose rebuilt permission id is its permission_id and answers its twelve fields", async () => {
    await expect(verifySessionGrant(GRANT, CONTEXT)).resolves.toEqual(GRANT);
  });

  it("rebuilds the permission with the installed toPermissionValidator, the vector's exact signer and policies, NOT_FOR_VALIDATE_SIG and no permissionId", async () => {
    recorded.mockClear();
    await verifySessionGrant(GRANT, CONTEXT);
    expect(recorded).toHaveBeenCalled();
    const [, params] = recorded.mock.calls.at(-1) ?? [];
    expect(params).toBeDefined();
    if (!params) return;
    expect(params.flag).toBe(permissions.PolicyFlags.NOT_FOR_VALIDATE_SIG);
    expect(params.permissionId).toBeUndefined();
    expect(params.entryPoint.version).toBe("0.7");
    expect(params.signer.signerContractAddress.toLowerCase()).toBe(
      permissions.WEBAUTHN_SIGNER_CONTRACT_V0_0_4.toLowerCase(),
    );
    expect(params.signer.getSignerData().toLowerCase()).toBe(
      "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5a000ddb94882f9f9cd0a859ed3a9f047ad43d7e2e4e7e491f1fe2e657a2651b6",
    );
    // Call v0.0.4, Timestamp, Gas: the info bytes name each policy's module, as the vector does.
    expect(params.policies.map((policy) => policy.getPolicyInfoInBytes().toLowerCase())).toEqual([
      "0x00009a52283276a0ec8740df50bf01b28a80d880eaf2",
      "0x0000b9f8f524be6ecd8c945b1b87f9ae5c192fdce20f",
      "0x0000aefc5abc67ffd258abd0a3e54f65e70326f84b23",
    ]);
    expect(params.policies[1]?.getPolicyData().toLowerCase()).toBe(
      "0x000000000000000000000000000000000000000000000000000000006b49d200000000000000000000000000000000000000000000000000000000006b49e010",
    );
    expect(params.policies[2]?.getPolicyData().toLowerCase()).toBe(
      "0x00000000000000000000000000000000ffffffffffffffffffffffffffffffff0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000c1f36bf0b66f8ac4ac8a7477378fe9c718c57c56",
    );
  });
});

describe("verifySessionGrant on a changed signed input that keeps the old permission_id", () => {
  it.each<[string, (grant: Grant) => void, Partial<typeof CONTEXT>?]>([
    [
      "a rule's target",
      (grant) => {
        at(grant.policy.rules, 0).target = ST_BLEND;
      },
    ],
    [
      "a rule's selector",
      (grant) => {
        at(grant.policy.rules, 0).selector = "0x23b872dd";
      },
    ],
    [
      "a rule's argument value",
      (grant) => {
        at(at(grant.policy.rules, 0).arguments, 1).equals = "1";
      },
    ],
    [
      "a rule's native value",
      (grant) => {
        at(grant.policy.rules, 0).native_value_per_call = "1";
      },
    ],
    ["a rule removed", (grant) => void grant.policy.rules.pop()],
    [
      "a rule added",
      (grant) =>
        void grant.policy.rules.push({
          ...structuredClone(at(GRANT.policy.rules, 0)),
          target: "0x1111111111111111111111111111111111111111",
        }),
    ],
    [
      "the expiry",
      (grant) => {
        grant.policy.valid_until += 1;
        grant.validity.valid_until += 1;
      },
    ],
    [
      "the start",
      (grant) => {
        grant.policy.valid_after -= 1;
        grant.validity.valid_after -= 1;
      },
    ],
    [
      "the paymaster",
      (grant) => {
        grant.policy.paymaster = ONE;
      },
    ],
    [
      "the flag",
      (grant) => {
        grant.policy.permission_flag = "0x0000";
      },
    ],
    [
      "the permission id",
      (grant) => {
        grant.permission_id = "0xd41134e4";
      },
    ],
    [
      "the session key, checked for that same key",
      (grant) => {
        grant.session_pubkey.y = NEGATED_Y;
      },
      { pubkey: pubkeyOf(X, NEGATED_Y) },
    ],
  ])("refuses %s", async (_name, change, context) => {
    await expect(verifySessionGrant(grantWith(change), { ...CONTEXT, ...context })).resolves.toBe(
      null,
    );
  });
});

describe("verifySessionGrant on a grant whose permission_id matches its own changed input", () => {
  it("refuses the flag 0x0000 with its own id: a permission that may validate signatures", async () => {
    const grant = grantWith((changed) => {
      changed.policy.permission_flag = "0x0000";
      changed.permission_id = "0x864f8fc0";
    });
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
  });

  it("refuses the negated key with its own id when checked for the App's own key", async () => {
    const grant = grantWith((changed) => {
      changed.session_pubkey.y = NEGATED_Y;
      changed.permission_id = "0xb59bb6eb";
    });
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
  });
});

describe("verifySessionGrant without the paymaster pin", () => {
  it.each<[string, (grant: Grant) => void]>([
    [
      "with no paymaster",
      (grant) => void delete (grant.policy as { paymaster?: string }).paymaster,
    ],
    [
      "with an empty paymaster",
      (grant) => {
        grant.policy.paymaster = "";
      },
    ],
    [
      "with the zero paymaster",
      (grant) => {
        grant.policy.paymaster = ZERO;
      },
    ],
  ])("refuses a policy %s", async (_name, change) => {
    await expect(verifySessionGrant(grantWith(change), CONTEXT)).resolves.toBe(null);
  });
});

describe("verifySessionGrant on a serialized permission transport", () => {
  it("refuses a serialized permission account in place of the grant", async () => {
    const serialized = Buffer.from(
      JSON.stringify({
        permissionParams: { permissionId: "0xd41134e3", policies: [] },
        accountParams: { accountAddress: ACCOUNT },
        isPreInstalled: false,
      }),
    ).toString("base64");
    await expect(verifySessionGrant(serialized, CONTEXT)).resolves.toBe(null);
  });

  it("refuses a grant that also carries a serialized permission account", async () => {
    await expect(
      verifySessionGrant({ ...GRANT, serialized_permission_account: "ey..." }, CONTEXT),
    ).resolves.toBe(null);
  });
});

describe("verifySessionGrant on the context the grant must bind", () => {
  it.each<[string, Partial<typeof CONTEXT>]>([
    ["another App", { appId: "app_00000000000000000000000000000000" }],
    ["another App origin", { appOrigin: "https://other.example" }],
    ["another chain", { chainId: 20993 }],
    ["another account", { account: "0x2222222222222222222222222222222222222222" }],
    ["another session key", { pubkey: pubkeyOf(X, NEGATED_Y) }],
    ["a time before the grant starts", { now: VALID_AFTER - 1 }],
    ["the time the grant ends", { now: VALID_UNTIL }],
  ])("refuses the grant checked for %s", async (_name, context) => {
    await expect(verifySessionGrant(GRANT, { ...CONTEXT, ...context })).resolves.toBe(null);
  });

  it.each<[string, (grant: Grant) => void]>([
    [
      "a validity other than the policy's window",
      (grant) => {
        grant.validity.valid_until -= 1;
      },
    ],
    [
      "an action on a nonzero executor",
      (grant) => {
        grant.action.address = ONE;
      },
    ],
    [
      "an action other than execute",
      (grant) => {
        grant.action.selector = "0x12345678";
      },
    ],
    [
      "a revision that is not a positive integer",
      (grant) => {
        grant.revision = 0;
      },
    ],
    [
      "an Enable signature that is empty",
      (grant) => {
        grant.enable_signature = "0x";
      },
    ],
    [
      "an Enable signature that is not hex",
      (grant) => {
        grant.enable_signature = "0xzz";
      },
    ],
    [
      "an init code that is not hex",
      (grant) => {
        grant.init_code = "init";
      },
    ],
    [
      "a permission id that is not 4 bytes",
      (grant) => {
        grant.permission_id = "0xd41134";
      },
    ],
  ])("refuses %s", async (_name, change) => {
    await expect(verifySessionGrant(grantWith(change), CONTEXT)).resolves.toBe(null);
  });
});

describe("verifySessionGrant on a malformed grant", () => {
  it.each(Object.keys(GRANT))("refuses a grant without %s", async (field) => {
    const grant: Record<string, unknown> = structuredClone(GRANT);
    delete grant[field];
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
  });

  it.each([null, undefined, 42, "grant", [], {}])("refuses %j", async (value) => {
    await expect(verifySessionGrant(value, CONTEXT)).resolves.toBe(null);
  });
});

const CAP = { per_call: "0", per_period: "0" };
const TOKEN_CAP = { token: BLEND, symbol: "BLEND", ...CAP };
const MAX_UINT256 = (2n ** 256n - 1n).toString();

/** The canonical grant with one policy field set to `value`, whatever its type. */
const grantWithPolicy = (field: "native_value_cap" | "token_caps" | "period", value: unknown) => ({
  ...GRANT,
  policy: { ...GRANT.policy, [field]: value },
});

/** Values that are no canonical decimal within a uint256. */
const BAD_AMOUNTS: Array<[string, unknown]> = [
  ["null", null],
  ["a number", 0],
  ["a list", ["0"]],
  ["an empty string", ""],
  ["a negative", "-1"],
  ["a plus sign", "+1"],
  ["a fraction", "1.0"],
  ["a leading zero", "01"],
  ["an exponent", "1e3"],
  ["hex", "0x1"],
  ["a space", " 1"],
  ["one more than a uint256 holds", (2n ** 256n).toString()],
];

// The permission id covers none of these fields, so each grant here keeps a matching one.
describe("verifySessionGrant on the policy fields the permission id does not cover", () => {
  it.each<[string, unknown]>([
    ["null", null],
    ["a string", "0"],
    ["a list", [CAP]],
    ["no amounts", {}],
    ["no per_call", { per_period: "0" }],
    ["no per_period", { per_call: "0" }],
    ["an extra field", { ...CAP, per_year: "0" }],
    ...BAD_AMOUNTS.flatMap(
      ([name, amount]): Array<[string, unknown]> => [
        [`a per_call of ${name}`, { ...CAP, per_call: amount }],
        [`a per_period of ${name}`, { ...CAP, per_period: amount }],
      ],
    ),
  ])("refuses a native_value_cap with %s", async (_name, value) => {
    const grant = grantWithPolicy("native_value_cap", value);
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["a string", "BLEND"],
    ["one cap outside a list", TOKEN_CAP],
    ["a null cap", [null]],
    ["a hole in the list", new Array(1)],
    ["a list as a cap", [[TOKEN_CAP]]],
    ["a malformed cap after a valid one", [TOKEN_CAP, {}]],
    ["no token", [{ symbol: "BLEND", ...CAP }]],
    ["no symbol", [{ token: BLEND, ...CAP }]],
    ["no per_call", [{ token: BLEND, symbol: "BLEND", per_period: "0" }]],
    ["no per_period", [{ token: BLEND, symbol: "BLEND", per_call: "0" }]],
    ["an extra field", [{ ...TOKEN_CAP, decimals: 18 }]],
    ["a null token", [{ ...TOKEN_CAP, token: null }]],
    ["a token that is no address", [{ ...TOKEN_CAP, token: "BLEND" }]],
    ["a token one digit short", [{ ...TOKEN_CAP, token: BLEND.slice(0, -1) }]],
    ["the zero token", [{ ...TOKEN_CAP, token: ZERO }]],
    ["a null symbol", [{ ...TOKEN_CAP, symbol: null }]],
    ["a symbol that is a number", [{ ...TOKEN_CAP, symbol: 1 }]],
    ...BAD_AMOUNTS.flatMap(
      ([name, amount]): Array<[string, unknown]> => [
        [`a per_call of ${name}`, [{ ...TOKEN_CAP, per_call: amount }]],
        [`a per_period of ${name}`, [{ ...TOKEN_CAP, per_period: amount }]],
      ],
    ),
  ])("refuses token_caps with %s", async (_name, value) => {
    const grant = grantWithPolicy("token_caps", value);
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
  });

  it.each([null, 1, "", "UTC_DAY", "utc_day ", "utc_week", ["utc_day"], {}])(
    "refuses the period %j",
    async (value) => {
      const grant = grantWithPolicy("period", value);
      await expect(verifySessionGrant(grant, CONTEXT)).resolves.toBe(null);
    },
  );

  it.each<[string, "native_value_cap" | "token_caps", unknown]>([
    [
      "the largest uint256 as a native cap",
      "native_value_cap",
      { per_call: MAX_UINT256, per_period: MAX_UINT256 },
    ],
    [
      "a native cap per call above the one per period",
      "native_value_cap",
      { per_call: "2", per_period: "1" },
    ],
    ["no token caps", "token_caps", []],
    [
      "the largest uint256 as a token cap",
      "token_caps",
      [{ ...TOKEN_CAP, per_call: MAX_UINT256, per_period: MAX_UINT256 }],
    ],
    [
      "a token cap per call above the one per period",
      "token_caps",
      [{ ...TOKEN_CAP, per_call: "2", per_period: "1" }],
    ],
    ["an empty token symbol", "token_caps", [{ ...TOKEN_CAP, symbol: "" }]],
    ["a token address in lower case", "token_caps", [{ ...TOKEN_CAP, token: BLEND.toLowerCase() }]],
    ["two caps on one token", "token_caps", [TOKEN_CAP, TOKEN_CAP]],
  ])("accepts %s and answers the grant unchanged", async (_name, field, value) => {
    const grant = grantWithPolicy(field, value);
    await expect(verifySessionGrant(grant, CONTEXT)).resolves.toEqual(grant);
  });
});
