import type { Chain, Hash, PublicClient, TransactionReceipt } from "viem";

import type { FluentExternalWalletState } from "../core/types";
import type { FluentEncodedBatchCall, FluentExecuteResult } from "./batchOperation";

/**
 * Sends a Batch operation's calls from an External wallet: with no smart account, each call is
 * its own native-gas transaction, sent in order once the previous one's receipt is in. Not
 * atomic: `approve` then `deposit` are separate signatures, and a revert stops the rest.
 */
export async function sendCallsViaExternalWallet(
  calls: FluentEncodedBatchCall[],
  wallet: FluentExternalWalletState,
  chain: Chain,
  publicClient: PublicClient,
  onFinalBroadcast?: (hash: Hash) => void,
): Promise<FluentExecuteResult> {
  const walletClient = wallet.walletClient;
  if (!walletClient) throw new Error("External wallet client is not available");
  // Best-effort: ensure the wallet is on the widget chain (Reown's single-network
  // config can report the configured chain even when the wallet's real one differs).
  try {
    await wallet.switchChain(chain.id);
  } catch {
    // already on chain, or the wallet added/rejected it itself
  }
  const account = walletClient.account ?? (wallet.address as `0x${string}` | undefined);
  if (!account) throw new Error("External wallet has no active account");

  const hashes: Hash[] = [];
  let receipt: TransactionReceipt | undefined;
  for (const call of calls) {
    const hash = await walletClient.sendTransaction({
      to: call.to,
      data: call.data,
      value: call.value,
      account,
      chain,
    });
    // Approvals and fee swaps can mine without the Withdrawal ever being sent.
    if (hashes.length === calls.length - 1) onFinalBroadcast?.(hash);
    receipt = await publicClient.waitForTransactionReceipt({
      hash,
      pollingInterval: 200,
      timeout: 120_000,
    });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`);
    hashes.push(hash);
  }
  const hash = hashes[hashes.length - 1];
  if (!hash) throw new Error("A Fluent batch operation requires at least one call");
  // An External wallet pays its own native gas: there is no paymaster in the path.
  return { hash, receipt, hashes, atomic: false, sponsored: false };
}
