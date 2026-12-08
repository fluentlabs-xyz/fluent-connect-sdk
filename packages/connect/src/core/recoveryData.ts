import { createRecoveryData, type RecoveryData } from "../recovery/profile";

/** The name the Recovery tool is saved under. */
export const FLUENT_RECOVERY_TOOL_FILE_NAME = "fluent-aa-recovery.html";

/**
 * Recovery data: what the Recovery tool needs, beside the Signer's key, to move a Fluent ID's
 * funds. Public details only. The field names are the Recovery tool's file format, version 1,
 * where `account` is the Fluent ID and `owner` its Signer.
 */
export type FluentRecoveryData = RecoveryData;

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
  const { chainId, fluentIdAddress, signerAddress } = params;
  if (!fluentIdAddress || !signerAddress) return undefined;
  try {
    return createRecoveryData(chainId, fluentIdAddress, signerAddress);
  } catch {
    // `createRecoveryData` throws for exactly the files the Recovery tool refuses to open.
    return undefined;
  }
}

/** Returns the name a Fluent ID's Recovery data is saved under. */
export function getFluentRecoveryDataFileName(data: FluentRecoveryData): string {
  return `fluent-aa-${data.account}.json`;
}
