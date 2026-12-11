import {
  CALL_POLICY_CONTRACT_V0_0_4,
  GAS_POLICY_CONTRACT,
  TIMESTAMP_POLICY_CONTRACT,
  WEBAUTHN_SIGNER_CONTRACT_V0_0_4,
} from "@zerodev/permissions";
import { isAddress, zeroAddress } from "viem";
import { entryPoint07Address } from "viem/account-abstraction";

import { requestJson } from "../utils/postJson";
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
 * The module deployments the SDK trusts, by chain and role. Empty until the owner supplies
 * reviewed code hashes and source commits, so no Session grant is ready for use on any chain.
 */
const TRUSTED_MODULES: TrustedModules = {};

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
 * Reports whether a verified Session grant is ready for use on the chain under the App's
 * metadata: a complete Module manifest whose rebuilt modules and EntryPoint are the ones the
 * installed ZeroDev packages use, whose paymaster is the grant's, and whose every address, code
 * hash and source commit is the one `trusted` holds for that chain and role; an active revision
 * the grant repeats exactly within its maximum lifetime; the grant's page origin registered; and
 * an init code that is empty or calls the manifest's Kernel factory. Missing or mismatched data
 * answers `false`, and so does every grant while the SDK's own trust table is empty.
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
    !sameJson(revision.rules, policy.rules) ||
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
