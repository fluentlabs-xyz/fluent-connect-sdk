/**
 * Session rules with the `equals`, `any` and `lte` conditions: the SDK builds the same Call policy
 * as the service's compiler and covers exactly the calls the service's `Match` allows, so a
 * revision using them grants and executes without a permission mismatch.
 *
 * The vectors in `testdata/compiler-vectors.json` are the keys `conditionRuleSets`,
 * `conditionCallPolicy` and `conditionMatch` of fluent-connect-service at 718862a,
 * `internal/sessiongrant/testdata/compiler-vectors.json`, copied unchanged. The service's compiler
 * and `Match` reproduce them; their Call policy data is `@zerodev/permissions` 5.6.3 with explicit
 * rules at each argument's true head offset.
 *
 * Nothing is faked.
 */
import { encodeFunctionData, getAddress, type Hex, isHex, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import {
  buildSessionPermission,
  readSessionRules,
  type SessionGrant,
  type SessionGrantRule,
  sessionRulesCover,
} from "./sessionGrantPolicy";
import vectors from "./testdata/compiler-vectors.json";

const ACCOUNT = getAddress(vectors.conditionRuleSets.account);
type RuleSetName = "draftB" | "everyCondition";
const RULE_SET_NAMES: RuleSetName[] = ["draftB", "everyCondition"];
// Safe: these are the service's rules unchanged; the JSON import only types their fields as string.
const RULE_SETS: Record<RuleSetName, SessionGrantRule[]> = {
  draftB: vectors.conditionRuleSets.draftB.rules as SessionGrantRule[],
  everyCondition: vectors.conditionRuleSets.everyCondition.rules as SessionGrantRule[],
};

/** The rule set a Match vector names. */
function ruleSet(name: string): SessionGrantRule[] {
  if (name !== "draftB" && name !== "everyCondition") throw new Error(`no rule set ${name}`);
  return RULE_SETS[name];
}

/** The rule at `index` of the synthetic set. */
function everyConditionRule(index: number): SessionGrantRule {
  const rule = RULE_SETS.everyCondition[index];
  if (!rule) throw new Error(`no rule ${index} in everyCondition`);
  return rule;
}

/** `value` as hex, so a vector's calldata reaches `sessionRulesCover` as the `Hex` it takes. */
function hexOf(value: string): Hex {
  if (!isHex(value)) throw new Error(`${value} is not hex`);
  return value;
}

/** A grant of `rules` for the vectors' account; only the rules reach the Call policy. */
const grantOf = (rules: SessionGrantRule[]): SessionGrant => ({
  app_id: "app_8908941315934a06b738c6804ce26132",
  app_origin: "http://localhost:5173",
  chain_id: 20994,
  account: ACCOUNT,
  session_pubkey: {
    x: "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
    y: "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
  },
  revision: 2,
  policy: {
    rules,
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [],
    period: "utc_day",
    paymaster: "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
    permission_flag: "0x0002",
    valid_after: 1_800_000_000,
    valid_until: 1_800_003_600,
  },
  permission_id: "0x00000000",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: "0x0000000000000000000000000000000000000000", selector: "0xe9ae5c53" },
  validity: { valid_after: 1_800_000_000, valid_until: 1_800_003_600 },
});

/** The first rule of the synthetic set: every static condition on `setAll`. */
const SET_ALL = everyConditionRule(0);

describe("buildSessionPermission on rules with conditions", () => {
  it.each(RULE_SET_NAMES)("builds the service's Call policy for the %s rules", async (name) => {
    const permission = await buildSessionPermission(grantOf(RULE_SETS[name]));
    const [callPolicy] = permission?.getPluginSerializationParams().policies ?? [];
    expect(callPolicy?.getPolicyInfoInBytes().toLowerCase()).toBe(
      vectors.conditionCallPolicy.info.toLowerCase(),
    );
    expect(callPolicy?.getPolicyData().toLowerCase()).toBe(
      vectors.conditionCallPolicy[name].toLowerCase(),
    );
  });
});

describe("sessionRulesCover on the service's Match vectors", () => {
  it.each(vectors.conditionMatch)("answers $name as $outcome", (vector) => {
    const call = {
      to: vector.target,
      value: BigInt(vector.value),
      data: hexOf(vector.data),
    };
    expect(sessionRulesCover(ruleSet(vector.ruleSet), vector.account, [call])).toBe(
      vector.outcome === "allowed",
    );
  });
});

describe("sessionRulesCover on a rule's native value per call", () => {
  // `equals` conditions only, so the native value alone decides whether the call is covered.
  const rules: SessionGrantRule[] = [
    {
      target: "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E",
      signature: "transfer(address,uint256)",
      selector: "0xa9059cbb",
      arguments: [
        { name: "to", type: "address", equals: "account" },
        { name: "amount", type: "uint256", equals: "0" },
      ],
      native_value_per_call: "1",
    },
  ];
  const call = {
    to: "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E",
    data: encodeFunctionData({
      abi: parseAbi(["function transfer(address to, uint256 amount)"]),
      args: [ACCOUNT, 0n],
    }),
  };

  it("covers a call that carries exactly the rule's native value", () => {
    expect(sessionRulesCover(rules, ACCOUNT, [{ ...call, value: 1n }])).toBe(true);
  });

  it.each([0n, 2n])("refuses a call that carries %s wei instead", (value) => {
    expect(sessionRulesCover(rules, ACCOUNT, [{ ...call, value }])).toBe(false);
  });

  it("refuses a call without a value when the rule's value is not zero", () => {
    expect(sessionRulesCover(rules, ACCOUNT, [call])).toBe(false);
  });
});

/** `rule` with the argument at `index` replaced by `argument`. */
const withArgument = (rule: SessionGrantRule, index: number, argument: unknown) => ({
  ...rule,
  arguments: rule.arguments.map((current, i) => (i === index ? argument : current)),
});

/** `rules` read as the SDK reads a revision's rules; a fixture that does not read fails here. */
function readRules(rules: unknown[]): SessionGrantRule[] {
  const read = readSessionRules(rules);
  if (!read) throw new Error("the rules do not read");
  return read;
}

describe("sessionRulesCover on two rules with the same target and selector", () => {
  // `SET_ALL` with `amount` unchecked or bound at 0: the vector's call, with an amount of 1000000,
  // meets the first and not the second.
  const allowing = withArgument(SET_ALL, 9, { name: "amount", type: "uint256", any: true });
  const refusing = withArgument(SET_ALL, 9, { name: "amount", type: "uint256", lte: "0" });
  const vector = vectors.conditionMatch.find(({ name }) => name === "every static condition holds");
  if (!vector) throw new Error("no vector every static condition holds");
  const call = { to: vector.target, value: 0n, data: hexOf(vector.data) };

  it("covers the call when the first rule allows it", () => {
    expect(sessionRulesCover(readRules([allowing, refusing]), ACCOUNT, [call])).toBe(true);
  });

  it("refuses the call when the first rule refuses it, though a later one allows it", () => {
    // The service's `Match` lets the first rule with the call's target and selector decide.
    expect(sessionRulesCover(readRules([refusing, allowing]), ACCOUNT, [call])).toBe(false);
  });
});

/** pick(int256 score, uint8 slot, bytes8 code) */
const PICK = everyConditionRule(2);
/** afterTuple((uint64,address) pair, uint256 amount, bytes data, uint32[2] window, address owner) */
const AFTER_TUPLE = everyConditionRule(1);

describe("readSessionRules on rules with conditions", () => {
  it.each(RULE_SET_NAMES)(
    "reads the %s rules with their labels and conditions unchanged",
    (name) => {
      expect(readSessionRules(RULE_SETS[name])).toEqual(RULE_SETS[name]);
    },
  );

  it("reads a rule without a label", () => {
    const { label: _, ...rule } = SET_ALL;
    expect(readSessionRules([rule])).toEqual([rule]);
  });

  it("reads a label of 80 characters", () => {
    const rule = { ...SET_ALL, label: "a".repeat(80) };
    expect(readSessionRules([rule])).toEqual([rule]);
  });

  it.each<[string, unknown]>([
    ["an empty string", ""],
    ["only spaces", "   "],
    ["81 characters", "a".repeat(81)],
    ["a control character", "Buy\na chest"],
    ["a number", 1],
    ["null", null],
  ])("refuses a label of %s", (_name, label) => {
    expect(readSessionRules([{ ...SET_ALL, label }])).toBe(null);
  });

  // setAll(uint8 level, int16 delta, bool flag, bytes4 tag, address partner, address owner,
  // uint64 nonce, bytes32 commit, bytes proof, uint256 amount)
  it.each<[string, SessionGrantRule, number, unknown]>([
    ["an unknown condition", SET_ALL, 0, { name: "level", type: "uint8", gte: "7" }],
    ["no condition", SET_ALL, 0, { name: "level", type: "uint8" }],
    ["two conditions", SET_ALL, 0, { name: "level", type: "uint8", equals: "7", any: true }],
    ["any set to false", SET_ALL, 7, { name: "commit", type: "bytes32", any: false }],
    ["an equals that is not a string", SET_ALL, 0, { name: "level", type: "uint8", equals: 7 }],
    [
      "a type other than the signature's",
      SET_ALL,
      0,
      { name: "level", type: "uint16", equals: "7" },
    ],
    ["a uint over its width", SET_ALL, 0, { name: "level", type: "uint8", equals: "256" }],
    ["a negative uint", SET_ALL, 0, { name: "level", type: "uint8", equals: "-1" }],
    ["a decimal with a leading zero", SET_ALL, 0, { name: "level", type: "uint8", equals: "07" }],
    ["an int under its width", SET_ALL, 1, { name: "delta", type: "int16", equals: "-32769" }],
    ["minus zero", SET_ALL, 1, { name: "delta", type: "int16", equals: "-0" }],
    ["a bool spelled 1", SET_ALL, 2, { name: "flag", type: "bool", equals: "1" }],
    ["a bytes4 of three bytes", SET_ALL, 3, { name: "tag", type: "bytes4", equals: "0xdeadbe" }],
    [
      "the zero address",
      SET_ALL,
      4,
      { name: "partner", type: "address", equals: `0x${"0".repeat(40)}` },
    ],
    [
      "an address that is no address",
      SET_ALL,
      4,
      { name: "partner", type: "address", equals: "me" },
    ],
    ["lte on an address", SET_ALL, 5, { name: "owner", type: "address", lte: "1" }],
    [
      "lte over its uint width",
      SET_ALL,
      6,
      { name: "nonce", type: "uint64", lte: (2n ** 64n).toString() },
    ],
    ["lte on bytes32", SET_ALL, 7, { name: "commit", type: "bytes32", lte: "1" }],
    ["equals on dynamic bytes", SET_ALL, 8, { name: "proof", type: "bytes", equals: "0x01" }],
    ["lte on a signed integer", PICK, 0, { name: "score", type: "int256", lte: "1" }],
    ["equals on a tuple", AFTER_TUPLE, 0, { name: "pair", type: "tuple", equals: "0x01" }],
    ["equals on a fixed array", AFTER_TUPLE, 3, { name: "window", type: "uint32[2]", equals: "1" }],
  ])("refuses an argument with %s", (_name, rule, index, argument) => {
    expect(readSessionRules([withArgument(rule, index, argument)])).toBe(null);
  });
});
