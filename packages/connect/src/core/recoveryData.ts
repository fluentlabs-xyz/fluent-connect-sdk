import { getAddress, isAddress, type Address } from "viem";

/**
 * The Recovery tool: one self-contained page the Fluent Connect app publishes, saved by the
 * person and opened from disk. It signs with the Signer's exported key and needs no Fluent
 * service.
 */
export const FLUENT_RECOVERY_TOOL_URL = "https://connect.fluent.xyz/aa-recovery.html";

/** The name the Recovery tool is saved under. */
export const FLUENT_RECOVERY_TOOL_FILE_NAME = "fluent-aa-recovery.html";

/**
 * How the widget builds a Fluent ID's smart account: Kernel 0.3.3 behind EntryPoint 0.7, the
 * ECDSA validator as its root, index 0. The Recovery tool refuses Recovery data whose
 * configuration differs from its own by one value, so these stay literals and a test holds them
 * to what `@zerodev/sdk` and `@zerodev/ecdsa-validator` build.
 */
export const FLUENT_RECOVERY_ACCOUNT_PROFILE = {
  kernelVersion: "0.3.3",
  entryPoint: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  implementation: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
  factory: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
  validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
  index: "0",
} as const;

/** The Fluent chains the Recovery tool opens Recovery data of: testnet and mainnet. */
const RECOVERY_CHAIN_IDS = [20994, 25363] as const;

/**
 * Recovery data: what the Recovery tool needs, beside the Signer's key, to move a Fluent ID's
 * funds. Public details only. The field names are the Recovery tool's file format, version 1,
 * where `account` is the Fluent ID and `owner` its Signer.
 */
export type FluentRecoveryData = {
  format: "fluent-aa-recovery";
  version: 1;
  chainId: (typeof RECOVERY_CHAIN_IDS)[number];
  account: Address;
  owner: Address;
} & typeof FLUENT_RECOVERY_ACCOUNT_PROFILE;

/**
 * Returns the Recovery data of a Fluent ID on a Fluent chain, or `undefined` where the Recovery
 * tool would refuse it: another chain, an address that is not one, or a Signer that is the
 * account itself.
 */
export function createFluentRecoveryData(params: {
  chainId: number;
  fluentIdAddress: string | undefined;
  signerAddress: string | undefined;
}): FluentRecoveryData | undefined {
  const { fluentIdAddress, signerAddress } = params;
  const chainId = RECOVERY_CHAIN_IDS.find((id) => id === params.chainId);
  if (!chainId || !fluentIdAddress || !signerAddress) return undefined;
  if (!isAddress(fluentIdAddress) || !isAddress(signerAddress)) return undefined;
  if (fluentIdAddress.toLowerCase() === signerAddress.toLowerCase()) return undefined;
  return {
    format: "fluent-aa-recovery",
    version: 1,
    chainId,
    account: getAddress(fluentIdAddress),
    owner: getAddress(signerAddress),
    ...FLUENT_RECOVERY_ACCOUNT_PROFILE,
  };
}

/** Returns the name a Fluent ID's Recovery data is saved under. */
export function getFluentRecoveryDataFileName(data: FluentRecoveryData): string {
  return `fluent-aa-${data.account}.json`;
}
