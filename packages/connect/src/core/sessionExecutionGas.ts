/** The five limits of a user operation, each counted once against the session gas ceiling. */
export const SESSION_GAS_FIELDS = [
  "callGasLimit",
  "verificationGasLimit",
  "preVerificationGas",
  "paymasterVerificationGasLimit",
  "paymasterPostOpGasLimit",
] as const;

type SessionGasField = (typeof SESSION_GAS_FIELDS)[number];

/** The five gas limits of a session key operation. */
export type SessionGasLimits = Record<SessionGasField, bigint>;

/**
 * Returns the gas limits of `fields` that an estimate or a sponsorship approval answers, or `null`
 * when one is missing, is no `0x` quantity or is wider than its field of the operation: the
 * EntryPoint packs every limit but `preVerificationGas` into 128 bits. A missing limit is unknown,
 * not zero.
 */
export function readSessionGasLimits<Field extends SessionGasField>(
  answer: unknown,
  fields: readonly Field[],
): Record<Field, bigint> | null {
  if (typeof answer !== "object" || answer === null) return null;
  const limits: Partial<Record<Field, bigint>> = {};
  for (const field of fields) {
    const value = (answer as Record<string, unknown>)[field];
    const digits = field === "preVerificationGas" ? 64 : 32;
    if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
    // Measured without its leading zeros, which some bundlers send.
    if (value.replace(/^0x0*/i, "").length > digits) return null;
    limits[field] = BigInt(value);
  }
  return limits as Record<Field, bigint>;
}

/** The ceiling of an operation that uses an installed permission when its revision sets none. */
export const DEFAULT_OPERATION_GAS_CEILING = 600_000n;

/**
 * Returns the service's ceiling of the five limits of an operation: 2,500,000 when it deploys the
 * account and enables the permission, 2,000,000 when it only enables the permission, and
 * `operationGasCeiling`, the ceiling of the grant's revision, once the permission is installed.
 * The 2,500,000 is provisional, projected from a deployed account, and is to be replaced by a
 * value measured on a real new account.
 */
export function sessionGasCeiling(
  operation: { deploys: boolean; enables: boolean },
  operationGasCeiling: bigint,
): bigint {
  return operation.deploys ? 2_500_000n : operation.enables ? 2_000_000n : operationGasCeiling;
}

/** Reports whether the five limits together pass `ceiling`. */
export function exceedsSessionGasCeiling(limits: SessionGasLimits, ceiling: bigint): boolean {
  return SESSION_GAS_FIELDS.reduce((sum, field) => sum + limits[field], 0n) > ceiling;
}
