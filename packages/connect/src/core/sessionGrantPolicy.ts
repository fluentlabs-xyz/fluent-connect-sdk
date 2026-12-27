import {
  PolicyFlags,
  toPermissionValidator,
  WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
} from "@zerodev/permissions";
import {
  CallPolicyVersion,
  ParamCondition,
  toCallPolicy,
  toGasPolicy,
  toTimestampPolicy,
} from "@zerodev/permissions/policies";
import { KERNEL_V3_3 } from "@zerodev/sdk/constants";
import {
  type AbiFunction,
  type AbiParameter,
  type EncodeFunctionDataParameters,
  type Address,
  createPublicClient,
  custom,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  isAddress,
  keccak256,
  maxUint128,
  maxUint256,
  parseAbiItem,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { entryPoint07Address } from "viem/account-abstraction";

/**
 * One argument of a rule's function, with exactly one condition: the one value it `equals`, `any`
 * value, or a value that is `lte` a bound. `type` is the argument's JSON-ABI type.
 */
export type SessionGrantArgument = { name: string; type: string } & (
  | { equals: string }
  | { any: true }
  | { lte: string }
);

/** One call a Session grant allows: a contract, a function and a condition on each argument. */
export type SessionGrantRule = {
  /** What the call does, in plain language; absent on a revision written without one. */
  label?: string;
  /** The permission group of the App's revision the rule belongs to; absent on one without groups. */
  group?: string;
  target: Address;
  signature: string;
  selector: Hex;
  arguments: SessionGrantArgument[];
  native_value_per_call: string;
  registry_entry_id?: string;
};

/** The policy a Session grant carries, as the wallet compiled it from the App's revision. */
export type SessionGrantPolicy = {
  rules: SessionGrantRule[];
  native_value_cap: { per_call: string; per_period: string };
  token_caps: Array<{ token: Address; symbol: string; per_call: string; per_period: string }>;
  period: string;
  paymaster: Address;
  permission_flag: Hex;
  valid_after: number;
  valid_until: number;
};

/**
 * A Session grant: the twelve fields the wallet sends in its `granted` message and the service
 * keeps (fluent-connect-service, `docs/session-grants.md`, `wire: grant-request`).
 */
export type SessionGrant = {
  app_id: string;
  app_origin: string;
  chain_id: number;
  account: Address;
  session_pubkey: { x: Hex; y: Hex };
  revision: number;
  policy: SessionGrantPolicy;
  permission_id: Hex;
  enable_signature: Hex;
  init_code: Hex;
  action: { address: Address; selector: Hex };
  validity: { valid_after: number; valid_until: number };
};

/** What a Session grant must name to be kept: this App, page, chain, App account and session key. */
export type SessionGrantContext = {
  appId: string;
  /** The App page's origin, `window.location.origin`. */
  appOrigin: string;
  chainId: number;
  account: string;
  /** The session public key, `0x04 || x || y`. */
  pubkey: string;
  /** The current time, in Unix seconds. */
  now: number;
};

const GRANT_FIELDS = [
  "app_id",
  "app_origin",
  "chain_id",
  "account",
  "session_pubkey",
  "revision",
  "policy",
  "permission_id",
  "enable_signature",
  "init_code",
  "action",
  "validity",
];
const POLICY_FIELDS = [
  "rules",
  "native_value_cap",
  "token_caps",
  "period",
  "paymaster",
  "permission_flag",
  "valid_after",
  "valid_until",
];
/** Kernel's `execute(bytes32,bytes)`, the one action a session key is installed for. */
const EXECUTE_SELECTOR = "0xe9ae5c53";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(value).length === fields.length && fields.every((field) => field in value);
const isHexOf = (value: unknown, bytes?: number): value is Hex =>
  typeof value === "string" &&
  (bytes === undefined
    ? /^0x([0-9a-fA-F]{2})*$/.test(value)
    : new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value));
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isDecimal = (value: unknown): value is string =>
  typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
const isAmount = (value: unknown) => isDecimal(value) && BigInt(value) <= maxUint256;
const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Returns the function a rule's `signature` names, or `null` when it does not parse. */
function ruleFunction(rule: SessionGrantRule): AbiFunction | null {
  try {
    const item = parseAbiItem(`function ${rule.signature}`);
    return item.type === "function" ? item : null;
  } catch {
    return null;
  }
}

/**
 * One check a rule makes on its call: the 32-byte head word `offset` bytes after the selector
 * equals `word`, or, when `lte` is set, is at most `word` read as an unsigned integer. These are
 * the EQUAL and LESS_THAN_OR_EQUAL conditions the Call policy enforces on chain.
 */
type Condition = { lte: boolean; offset: number; word: Hex };

const FIXED_ARRAY = /^(.+)\[(\d+)\]$/;

/** Reports whether ABI encodes `param` out of line, behind an offset word in the head. */
function isDynamic(param: AbiParameter): boolean {
  if (param.type === "string" || param.type === "bytes" || param.type.endsWith("[]")) return true;
  const [, element] = FIXED_ARRAY.exec(param.type) ?? [];
  if (element) return isDynamic({ ...param, type: element });
  return param.type === "tuple" && "components" in param && param.components.some(isDynamic);
}

/**
 * Returns the bytes `param` takes in the head: one offset word when it is dynamic, its whole
 * encoding when it is a static tuple or fixed array, which ABI inlines, and one word otherwise.
 */
function headSize(param: AbiParameter): number {
  if (isDynamic(param)) return 32;
  const [, element, length] = FIXED_ARRAY.exec(param.type) ?? [];
  if (element) return Number(length) * headSize({ ...param, type: element });
  if (param.type === "tuple" && "components" in param) {
    return param.components.reduce((size, component) => size + headSize(component), 0);
  }
  return 32;
}

/**
 * Returns the value an `equals` condition names for a static argument of `type`, or `null` for a
 * type that takes `any` only or a value that is not canonical: `"account"` or a non-zero address,
 * a decimal integer, `true` or `false`, or 0x hex of exactly N bytes for a bytesN.
 */
function equalsValue(type: string, value: string, account: Address): unknown {
  if (type === "address") {
    if (value === "account") return account;
    return isAddress(value, { strict: false }) && !sameHex(value, zeroAddress)
      ? getAddress(value)
      : null;
  }
  if (type === "bool") return value === "true" ? true : value === "false" ? false : null;
  if (/^u?int\d+$/.test(type)) {
    return /^-?(0|[1-9][0-9]*)$/.test(value) && value !== "-0" ? BigInt(value) : null;
  }
  if (/^bytes\d+$/.test(type)) return isHexOf(value, Number(type.slice(5))) ? value : null;
  return null;
}

/**
 * Returns the conditions of `rule` for `account` at each argument's true head offset, each value
 * as the word ABI encodes it, or `null` when the signature does not parse, an argument's type is
 * not the signature's, or a condition does not fit its argument's type.
 */
function ruleConditions(rule: SessionGrantRule, account: Address): Condition[] | null {
  const fn = ruleFunction(rule);
  if (!fn || fn.inputs.length !== rule.arguments.length) return null;
  const conditions: Condition[] = [];
  let offset = 0;
  for (const [index, input] of fn.inputs.entries()) {
    const argument = rule.arguments[index];
    if (argument?.type !== input.type) return null;
    if (!("any" in argument)) {
      const value =
        "equals" in argument
          ? equalsValue(input.type, argument.equals, account)
          : /^uint\d+$/.test(input.type) && isDecimal(argument.lte)
            ? BigInt(argument.lte)
            : null;
      if (value === null) return null;
      try {
        // viem refuses an integer outside its width and a bytesN of another length.
        const word = encodeAbiParameters([{ type: input.type }], [value]);
        conditions.push({ lte: "lte" in argument, offset, word });
      } catch {
        return null;
      }
    }
    offset += headSize(input);
  }
  return conditions;
}

/** Reports whether `value` is one argument of a rule: a name, a type and exactly one condition. */
const isArgument = (value: unknown) =>
  isRecord(value) &&
  Object.keys(value).length === 3 &&
  typeof value.name === "string" &&
  typeof value.type === "string" &&
  (typeof value.equals === "string" || value.any === true || typeof value.lte === "string");

/** Reports whether `value` is a rule's optional label: plain text of 1 to 80 characters. */
const isLabel = (value: unknown) =>
  value === undefined ||
  (typeof value === "string" &&
    value.trim() !== "" &&
    [...value].length <= 80 &&
    !/\p{Cc}/u.test(value));

/** Narrows one rule, or answers `null` for one the SDK cannot rebuild exactly. */
function readRule(value: unknown): SessionGrantRule | null {
  if (!isRecord(value)) return null;
  const { label, target, signature, selector, arguments: args, native_value_per_call } = value;
  if (
    !isLabel(label) ||
    typeof target !== "string" ||
    !isAddress(target, { strict: false }) ||
    typeof signature !== "string" ||
    !isHexOf(selector, 4) ||
    !Array.isArray(args) ||
    !isDecimal(native_value_per_call) ||
    ![...args].every(isArgument)
  ) {
    return null;
  }
  // Narrowed field by field above.
  const rule = value as SessionGrantRule;
  const fn = ruleFunction(rule);
  if (!fn || !sameHex(toFunctionSelector(fn), selector)) return null;
  // Any account will do: only the word of an `equals: "account"` depends on it.
  return ruleConditions(rule, zeroAddress) ? rule : null;
}

/** Reports whether `value` is one entry of a policy's `token_caps`. */
const isTokenCap = (value: unknown) =>
  isRecord(value) &&
  hasExactly(value, ["token", "symbol", "per_call", "per_period"]) &&
  typeof value.token === "string" &&
  isAddress(value.token, { strict: false }) &&
  !sameHex(value.token, zeroAddress) &&
  typeof value.symbol === "string" &&
  isAmount(value.per_call) &&
  isAmount(value.per_period);

/** Narrows a policy, or answers `null` when any field is missing, extra or malformed. */
function readPolicy(value: unknown): SessionGrantPolicy | null {
  if (!isRecord(value) || !hasExactly(value, POLICY_FIELDS)) return null;
  const {
    rules,
    native_value_cap: nativeCap,
    token_caps: tokenCaps,
    period,
    paymaster,
    permission_flag,
    valid_after,
    valid_until,
  } = value;
  if (!Array.isArray(rules) || rules.length === 0 || rules.some((rule) => !readRule(rule))) {
    return null;
  }
  // The permission id covers neither the caps nor the period, so only this check refuses a bad one.
  // The list is spread because `every` skips a hole.
  if (
    !isRecord(nativeCap) ||
    !hasExactly(nativeCap, ["per_call", "per_period"]) ||
    !isAmount(nativeCap.per_call) ||
    !isAmount(nativeCap.per_period) ||
    !Array.isArray(tokenCaps) ||
    ![...tokenCaps].every(isTokenCap) ||
    period !== "utc_day"
  ) {
    return null;
  }
  if (
    typeof paymaster !== "string" ||
    !isAddress(paymaster, { strict: false }) ||
    sameHex(paymaster, zeroAddress) ||
    permission_flag !== PolicyFlags.NOT_FOR_VALIDATE_SIG ||
    !isTime(valid_after) ||
    !isTime(valid_until) ||
    valid_after >= valid_until
  ) {
    return null;
  }
  // Every field is checked above.
  return value as SessionGrantPolicy;
}

/** Narrows the twelve fields of a Session grant, or answers `null` for anything else. */
function readGrant(value: unknown): SessionGrant | null {
  if (!isRecord(value) || !hasExactly(value, GRANT_FIELDS)) return null;
  const { session_pubkey: key, action, validity } = value;
  const policy = readPolicy(value.policy);
  if (
    !policy ||
    typeof value.app_id !== "string" ||
    typeof value.app_origin !== "string" ||
    typeof value.chain_id !== "number" ||
    typeof value.account !== "string" ||
    !isAddress(value.account, { strict: false }) ||
    !isRecord(key) ||
    !hasExactly(key, ["x", "y"]) ||
    !isHexOf(key.x, 32) ||
    !isHexOf(key.y, 32) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !isHexOf(value.permission_id, 4) ||
    !isHexOf(value.enable_signature) ||
    value.enable_signature === "0x" ||
    !isHexOf(value.init_code) ||
    !isRecord(action) ||
    !hasExactly(action, ["address", "selector"]) ||
    action.address !== zeroAddress ||
    action.selector !== EXECUTE_SELECTOR ||
    !isRecord(validity) ||
    !hasExactly(validity, ["valid_after", "valid_until"]) ||
    validity.valid_after !== policy.valid_after ||
    validity.valid_until !== policy.valid_until
  ) {
    return null;
  }
  // Every field is checked above.
  return value as SessionGrant;
}

/**
 * Rebuilds the permission of `grant`'s policy for its account and session key with the installed
 * `@zerodev/permissions`: the WebAuthn signer V0.0.4 of the key, Call policy v0.0.4, Timestamp and
 * Gas policies with the pinned paymaster, and `NOT_FOR_VALIDATE_SIG`. No `permissionId` is passed,
 * since one passed in is returned as given. Returns `null` for a rule that cannot be encoded.
 *
 * Verification reads its 4-byte id and execution its enable data. It reaches no node and signs
 * nothing: the session key signs an operation in `signSessionUserOperation`.
 */
export async function buildSessionPermission(grant: SessionGrant) {
  const account = getAddress(grant.account);
  const permissions: NonNullable<Parameters<typeof toCallPolicy>[0]["permissions"]>[number][] = [];
  for (const rule of grant.policy.rules) {
    const conditions = ruleConditions(rule, account);
    if (!conditions) return null;
    // Explicit rules: the package's ABI-argument path puts argument i at 32 × i and left-pads every
    // value, which misplaces an argument after a static tuple and misencodes a bytesN or an intN.
    permissions.push({
      target: getAddress(rule.target),
      valueLimit: BigInt(rule.native_value_per_call),
      selector: rule.selector,
      rules: conditions.map(({ lte, offset, word }) => ({
        condition: lte ? ParamCondition.LESS_THAN_OR_EQUAL : ParamCondition.EQUAL,
        offset,
        params: [word],
      })),
    });
  }
  const x = BigInt(grant.session_pubkey.x);
  const y = BigInt(grant.session_pubkey.y);
  const point = [{ type: "uint256" }, { type: "uint256" }] as const;
  return toPermissionValidator(
    createPublicClient({
      chain: {
        id: grant.chain_id,
        name: "Fluent",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [] } },
      },
      // The permission is rebuilt offline; nothing here may reach a node.
      transport: custom({
        request: () => Promise.reject(new Error("a permission is rebuilt offline")),
      }),
    }),
    {
      // The signer data `toWebAuthnSigner` encodes for a WebAuthn key, with the key hash the
      // wallet uses, and no signing: rebuilding the permission never asks the key to sign.
      signer: {
        signerContractAddress: WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
        getSignerData: () =>
          encodeAbiParameters(
            [...point, { type: "bytes32" }],
            [x, y, keccak256(encodeAbiParameters(point, [x, y]))],
          ),
        getDummySignature: () => "0x",
        // `toPermissionValidator` spreads the account only into the validator it returns.
        account: undefined as never,
      },
      policies: [
        toCallPolicy({
          policyVersion: CallPolicyVersion.V0_0_4,
          permissions,
        }),
        toTimestampPolicy({
          validAfter: grant.policy.valid_after,
          validUntil: grant.policy.valid_until,
        }),
        toGasPolicy({
          allowed: maxUint128,
          enforcePaymaster: true,
          allowedPaymaster: getAddress(grant.policy.paymaster),
        }),
      ],
      entryPoint: { address: entryPoint07Address, version: "0.7" },
      kernelVersion: KERNEL_V3_3,
      flag: PolicyFlags.NOT_FOR_VALIDATE_SIG,
    },
  );
}

/**
 * Returns `raw` as a Session grant when it is one this page may keep for `context`, or `null`.
 * It may when it has exactly the twelve fields, names this App, page origin, chain, App account
 * and session key, is valid at `context.now`, sets `NOT_FOR_VALIDATE_SIG`, pins a paymaster,
 * acts only through Kernel's `execute`, and the permission id rebuilt from its own policy and the
 * App's own key is its `permission_id`. A serialized permission account is never a grant. Never
 * rejects: whatever cannot be rebuilt is `null`.
 */
export async function verifySessionGrant(
  raw: unknown,
  context: SessionGrantContext,
): Promise<SessionGrant | null> {
  const grant = readGrant(raw);
  if (!grant) return null;
  const pubkey = `0x04${grant.session_pubkey.x.slice(2)}${grant.session_pubkey.y.slice(2)}`;
  if (
    grant.app_id !== context.appId ||
    grant.app_origin !== context.appOrigin ||
    grant.chain_id !== context.chainId ||
    !sameHex(grant.account, context.account) ||
    !sameHex(pubkey, context.pubkey) ||
    context.now < grant.validity.valid_after ||
    context.now >= grant.validity.valid_until
  ) {
    return null;
  }
  try {
    const id = (await buildSessionPermission(grant))?.getIdentifier();
    return id && sameHex(id, grant.permission_id) ? grant : null;
  } catch {
    return null;
  }
}

/**
 * Reports whether `rule` covers a call to its target with its selector, as the service's `Match`
 * does: exactly the rule's native value, calldata that is the canonical encoding of arguments of
 * the rule's signature (no trailing bytes, dirty padding, unusual offsets or integer outside its
 * width), and head words that meet every condition at its offset.
 */
function ruleCovers(rule: SessionGrantRule, account: Address, value: bigint, data: Hex): boolean {
  const fn = ruleFunction(rule);
  const conditions = ruleConditions(rule, account);
  if (!fn || !conditions || value !== BigInt(rule.native_value_per_call)) return false;
  const encoded: Hex = `0x${data.slice(10)}`;
  try {
    const canonical = encodeAbiParameters(fn.inputs, decodeAbiParameters(fn.inputs, encoded));
    if (!sameHex(canonical, encoded)) return false;
  } catch {
    return false;
  }
  return conditions.every(({ lte, offset, word }) => {
    const actual = BigInt(`0x${encoded.slice(2 + 2 * offset, 66 + 2 * offset)}`);
    return lte ? actual <= BigInt(word) : actual === BigInt(word);
  });
}

/**
 * Reports whether every call is one of `rules` for `account`: the first rule with the call's
 * target and selector decides, as in the service's `Match`, and covers the call only with exactly
 * its native value and arguments that meet its conditions. A call given as `abi`, `method` and
 * `args` is encoded first; one that does not encode is not covered, nor is any call for the zero
 * account.
 */
export function sessionRulesCover(
  rules: readonly SessionGrantRule[],
  account: string,
  calls: ReadonlyArray<{
    to: string;
    value?: bigint;
    data?: Hex;
    abi?: readonly unknown[];
    method?: string;
    args?: readonly unknown[];
  }>,
): boolean {
  if (
    calls.length === 0 ||
    !isAddress(account, { strict: false }) ||
    sameHex(account, zeroAddress)
  ) {
    return false;
  }
  const owner = getAddress(account);
  return calls.every((call) => {
    let data = call.data;
    if (data === undefined && call.abi && call.method) {
      try {
        // Checked by `encodeFunctionData`, which throws for an ABI or method it cannot use.
        data = encodeFunctionData({
          abi: call.abi,
          functionName: call.method,
          args: call.args ?? [],
        } as EncodeFunctionDataParameters);
      } catch {
        return false;
      }
    }
    if (!data || data.length < 10) return false;
    const selector = data.slice(0, 10);
    const rule = rules.find((r) => sameHex(r.target, call.to) && sameHex(r.selector, selector));
    return rule !== undefined && ruleCovers(rule, owner, call.value ?? 0n, data);
  });
}

/** Narrows a list of rules from outside, keeping it only when every rule reads. */
export function readSessionRules(value: unknown): SessionGrantRule[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rules = value.map(readRule);
  return rules.every((rule) => rule !== null) ? (rules as SessionGrantRule[]) : null;
}
