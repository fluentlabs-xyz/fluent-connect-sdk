import type { Hex } from "viem";

/**
 * An EIP-7702 delegation designator: `0xef0100` and the 20-byte address the account delegates
 * to. An account holding one is still controlled by its key.
 */
const DELEGATION_DESIGNATOR = /^0xef0100[0-9a-f]{40}$/i;

/**
 * Why a Deposit is not credited to the connected wallet's own address: its address or its code
 * on the source chain is not known yet, it is a contract there, or the read of its code failed.
 */
export type BridgeWalletRecipientProblem = "checking" | "contract" | "unchecked";

/**
 * Reports whether `code`, read at a wallet's address on the source chain, is that of an account
 * a key controls: none at all, or an EIP-7702 delegation. Such an account has the same address
 * on Fluent. A contract's address there may belong to nobody, so it is not one to deposit to.
 */
export function isKeyControlledAccount(code: Hex | null | undefined): boolean {
  return !code || code === "0x" || DELEGATION_DESIGNATOR.test(code);
}
