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

/**
 * Reports whether the five limits together pass the service's ceiling for the operation: 2,500,000
 * when it deploys the account and enables the permission, 2,000,000 when it only enables the
 * permission, 600,000 once the permission is installed. The 2,500,000 is provisional, projected
 * from a deployed account, and is to be replaced by a value measured on a real new account.
 */
export function exceedsSessionGasCeiling(
  limits: SessionGasLimits,
  operation: { deploys: boolean; enables: boolean },
): boolean {
  const ceiling = operation.deploys ? 2_500_000n : operation.enables ? 2_000_000n : 600_000n;
  return SESSION_GAS_FIELDS.reduce((sum, field) => sum + limits[field], 0n) > ceiling;
}
