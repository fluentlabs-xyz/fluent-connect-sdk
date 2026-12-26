import {
  CALL_POLICY_CONTRACT_V0_0_4,
  GAS_POLICY_CONTRACT,
  TIMESTAMP_POLICY_CONTRACT,
  WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
} from "@zerodev/permissions";
import { isAddress, zeroAddress } from "viem";
import { entryPoint07Address } from "viem/account-abstraction";

import { requestJson } from "../utils/postJson";
import { DEFAULT_OPERATION_GAS_CEILING } from "./sessionExecutionGas";
import { readSessionRules, type SessionGrant, type SessionGrantRule } from "./sessionGrantPolicy";

/**
 * The roles a Module manifest names, each exactly once. The four rebuilt into a permission and
 * the EntryPoint must be the addresses the installed ZeroDev packages use; the paymaster must be
 * the one the Session grant pins.
 */
const PINNED_MODULES: Readonly<Record<string, string | null>> = {
  root_validator: null,
  call_policy: CALL_POLICY_CONTRACT_V0_0_4,
  paymaster: null,
  gas_policy: GAS_POLICY_CONTRACT,
  entry_point: entryPoint07Address,
  webauthn_signer: WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
  kernel_implementation: null,
  timestamp_policy: TIMESTAMP_POLICY_CONTRACT,
  kernel_factory: null,
};

/** What the SDK trusts of one deployed module: where it is, its runtime code and its source. */
type TrustedModule = { address: string; code_hash: string; source_commit: string };
/** The trusted modules of each chain, by role. */
export type TrustedModules = Readonly<
  Record<number, Readonly<Record<string, TrustedModule>> | undefined>
>;

/**
 * The module deployments the SDK trusts, by chain and role: the nine reviewed modules of Fluent
 * testnet. A chain with no entry here has no trusted module, so no Session grant is ready on it.
 */
const TRUSTED_MODULES: TrustedModules = {
  20994: {
    root_validator: {
      address: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
      code_hash: "0x2f8b585e669feb673b21af5666d38b5a9ef3c361cf29a48299240fa97c890708",
      source_commit: "e18c700262224cc6853e58ae53f0609d68eed773",
    },
    call_policy: {
      address: "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
      code_hash: "0x99fc4b02bdbb9a5133728a2bfffb458bf8530b1b068d6d4334f69dcb454ace78",
      source_commit: "d4855f547176dbaa453c1768f527cbda67b17abc",
    },
    timestamp_policy: {
      address: "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
      code_hash: "0x1e7146c888fec3f757e9ed5473b766cdb8a782e1e10c39f65cbc68f4ab83c4d2",
      source_commit: "6e4db072c03817846bc3f4a78176722f2428f705",
    },
    gas_policy: {
      address: "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
      code_hash: "0x906572ca775c1eebe7f038c0ca621fb6e53232916733659dbbe60ab8630550be",
      source_commit: "60e8429f7df510aaf87fb0ecf99f6dd87a2faa20",
    },
    webauthn_signer: {
      address: "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3",
      code_hash: "0x62b28fd017f103166adc173fd9c173ff3f74238bcf1646fcca69bed4630f7380",
      source_commit: "00e1309cf9643469b863b52d56759c8a861f1931",
    },
    paymaster: {
      address: "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
      code_hash: "0x20d941487e2a4337ee575ca973db269161cad885a8b735618f5f510e6ea75a95",
      source_commit: "1e2305d1102242379b582142f62bd17add12b8c2",
    },
    entry_point: {
      address: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
      code_hash: "0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58",
      source_commit: "7af70c8993a6f42973f520ae0752386a5032abe7",
    },
    kernel_implementation: {
      address: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
      code_hash: "0x8695a0f01916aa07d756f171089455798caa91e5a7d6a35dc2863675420a31a7",
      source_commit: "cd697c7e21715d015e0643af22310a99aa17433b",
    },
    kernel_factory: {
      address: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
      code_hash: "0xcc4b1b98f5716bf61042d87bfedd4709a5c9a597c41f3bb0e6fb6fe1a4ebd37a",
      source_commit: "cd697c7e21715d015e0643af22310a99aa17433b",
    },
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const sameHex = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** Reports whether two JSON values are equal, whatever the order of their object keys. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && sameJson(a[key], b[key]))
    );
  }
  return a === b;
}

/**
 * Returns the modules of a complete Module manifest for `chainId`, by role, or `null`
 * when a role is missing or repeated, or a module's address, code hash, source repository or
 * source commit is not well formed.
 */
function readManifest(value: unknown, chainId: number): Map<string, TrustedModule> | null {
  if (
    !isRecord(value) ||
    value.chain_id !== chainId ||
    value.kernel_version !== "0.3.3" ||
    value.entry_point_version !== "0.7" ||
    !Array.isArray(value.modules)
  ) {
    return null;
  }
  const modules = new Map<string, TrustedModule>();
  for (const module of value.modules) {
    if (
      !isRecord(module) ||
      typeof module.role !== "string" ||
      !Object.hasOwn(PINNED_MODULES, module.role) ||
      modules.has(module.role) ||
      typeof module.address !== "string" ||
      !isAddress(module.address, { strict: false }) ||
      sameHex(module.address, zeroAddress) ||
      typeof module.code_hash !== "string" ||
      !/^0x[0-9a-fA-F]{64}$/.test(module.code_hash) ||
      /^0x0{64}$/.test(module.code_hash) ||
      typeof module.source_repo !== "string" ||
      !module.source_repo.startsWith("https://") ||
      typeof module.source_commit !== "string" ||
      !/^[0-9a-f]{40}$/.test(module.source_commit)
    ) {
      return null;
    }
    modules.set(module.role, {
      address: module.address,
      code_hash: module.code_hash,
      source_commit: module.source_commit,
    });
  }
  return modules.size === Object.keys(PINNED_MODULES).length ? modules : null;
}

/** Returns the active policy revision of App metadata for `appId` on `chainId`, or `null`. */
function activeRevision(
  metadata: unknown,
  appId: string,
  chainId: number,
): Record<string, unknown> | null {
  if (
    !isRecord(metadata) ||
    metadata.app_id !== appId ||
    metadata.chain_id !== chainId ||
    metadata.session_keys !== true ||
    !isRecord(metadata.policy_revision) ||
    metadata.policy_revision.status !== "active"
  ) {
    return null;
  }
  return metadata.policy_revision;
}

/**
 * Returns the rules of the App's active policy revision, from its metadata
 * (`GET /wallet/apps/{app_id}?chain_id=`), or `null` when the metadata is for another App or
 * chain, has session keys off, has no active revision or a rule that does not read.
 */
export function readActiveSessionRules(
  metadata: unknown,
  appId: string,
  chainId: number,
): SessionGrantRule[] | null {
  return readSessionRules(activeRevision(metadata, appId, chainId)?.rules);
}

/**
 * Returns the number of the App's active policy revision, from its metadata, or `null` when the
 * metadata is for another App or chain, has session keys off or has no active revision.
 */
export function readActiveRevision(
  metadata: unknown,
  appId: string,
  chainId: number,
): number | null {
  const revision = activeRevision(metadata, appId, chainId)?.revision;
  return typeof revision === "number" ? revision : null;
}

/**
 * Returns the gas ceiling of an operation that uses an installed permission under the App's
 * active policy revision: its `max_operation_gas`, or `DEFAULT_OPERATION_GAS_CEILING` when the
 * revision sets none, sets one that is not a positive integer, or does not read.
 */
export function readActiveOperationGasCeiling(
  metadata: unknown,
  appId: string,
  chainId: number,
): bigint {
  const ceiling = activeRevision(metadata, appId, chainId)?.max_operation_gas;
  return typeof ceiling === "number" && Number.isSafeInteger(ceiling) && ceiling > 0
    ? BigInt(ceiling)
    : DEFAULT_OPERATION_GAS_CEILING;
}

/**
 * Returns the revision's rules of every permission group a grant's rules name, in the revision's
 * order, as the service accepts a grant: the person chooses whole groups at consent. A rule
 * without a `group` is of the one group a revision without groups has.
 */
function chosenGroupRules(revisionRules: unknown, grantRules: readonly SessionGrantRule[]) {
  if (!Array.isArray(revisionRules) || grantRules.length === 0) return null;
  const chosen = new Set<unknown>(grantRules.map((rule) => rule.group));
  return revisionRules.filter((rule) => isRecord(rule) && chosen.has(rule.group));
}

/**
 * Reports whether a verified Session grant is ready for use on the chain under the App's
 * metadata: a complete Module manifest whose rebuilt modules and EntryPoint are the ones the
 * installed ZeroDev packages use, whose paymaster is the grant's, and whose every address, code
 * hash and source commit is the one `trusted` holds for that chain and role; an active revision
 * whose caps, period and paymaster the grant repeats exactly within its maximum lifetime, and whose
 * rules it holds as one or more whole permission groups, in the revision's order and each rule
 * unchanged (a revision without groups is one group); the grant's page origin registered; and
 * an init code that is empty or calls the manifest's Kernel factory. Missing or mismatched data
 * answers `false`, and so does every grant on a chain `trusted` has no entry for.
 */
export function isSessionGrantReadyForChain(
  grant: SessionGrant,
  metadata: unknown,
  trusted: TrustedModules = TRUSTED_MODULES,
): boolean {
  const revision = activeRevision(metadata, grant.app_id, grant.chain_id);
  if (!revision || !isRecord(metadata)) return false;
  const origins = metadata.origins;
  if (!Array.isArray(origins) || !origins.includes(grant.app_origin)) return false;
  const { policy } = grant;
  const lifetime = revision.max_grant_lifetime_seconds;
  if (
    revision.revision !== grant.revision ||
    typeof lifetime !== "number" ||
    lifetime < policy.valid_until - policy.valid_after ||
    !sameHex(revision.paymaster, policy.paymaster) ||
    !sameJson(chosenGroupRules(revision.rules, policy.rules), policy.rules) ||
    !sameJson(revision.native_value_cap, policy.native_value_cap) ||
    !sameJson(revision.token_caps, policy.token_caps) ||
    revision.period !== policy.period
  ) {
    return false;
  }
  const modules = readManifest(metadata.module_manifest, grant.chain_id);
  if (!modules) return false;
  for (const [role, pinned] of Object.entries(PINNED_MODULES)) {
    const module = modules.get(role);
    const reviewed = trusted[grant.chain_id]?.[role];
    if (
      !module ||
      !reviewed ||
      !sameHex(module.address, reviewed.address) ||
      !sameHex(module.code_hash, reviewed.code_hash) ||
      module.source_commit !== reviewed.source_commit
    ) {
      return false;
    }
    const expected = role === "paymaster" ? policy.paymaster : pinned;
    if (expected !== null && !sameHex(module.address, expected)) return false;
  }
  const factory = modules.get("kernel_factory")?.address ?? "";
  return (
    grant.init_code === "0x" || grant.init_code.toLowerCase().startsWith(factory.toLowerCase())
  );
}

/**
 * Reads the App's metadata from `GET /wallet/apps/{app_id}?chain_id=`, or answers `null` when the
 * request fails or the service refuses it: without it, no call counts as covered.
 */
export async function fetchAppSessionMetadata(params: {
  publicApiUrl: string;
  appId: string;
  chainId: number;
}): Promise<unknown> {
  const query = new URLSearchParams({ chain_id: String(params.chainId) });
  try {
    return await requestJson<unknown>(
      `${params.publicApiUrl}/wallet/apps/${encodeURIComponent(params.appId)}?${query}`,
      { method: "GET" },
    );
  } catch {
    return null;
  }
}
