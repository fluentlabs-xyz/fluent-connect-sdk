import { readFluentTokenMetadata } from "@fluent.xyz/connect-sdk";
import type { Address, Chain, PublicClient, Transport } from "viem";

import type { FluentUserTokenAddResult, UserTokenStore } from "../core/userTokens";
import { createUserTokenListLoader } from "../core/userTokensLoader";

/** How many times the arrived token's contract is read before the widget gives up on it. */
export const ARRIVED_TOKEN_READ_ATTEMPTS = 3;
/** How long the widget waits between two of those reads, in milliseconds. */
export const ARRIVED_TOKEN_RETRY_DELAY_MS = 3_000;

/**
 * Keeps the bridged token a Deposit of an Unverified token arrived as among the person's User
 * tokens, so the token list shows its balance without the person adding it by its address.
 *
 * Only the address comes from the Deposit. The symbol, name and decimals are read from the
 * token's contract on Fluent, as they are for a User token the person adds, and not taken from
 * the token on Ethereum, which is another contract. The write goes through a loader of its own,
 * which has every mounted token list of the same store read it again. Never rejects: the
 * outcome is the result.
 *
 * The read is tried again when the contract answers nothing: the gateway deploys the token with
 * the first Deposit of it to land, and the node asked may be a block behind the one that told
 * the widget of the arrival.
 */
export async function keepArrivedToken({
  store,
  client,
  token,
  retryDelayMs = ARRIVED_TOKEN_RETRY_DELAY_MS,
}: {
  store: UserTokenStore;
  /** A client of the chain the token arrived on. */
  client: PublicClient<Transport, Chain>;
  /** The Token identity the Deposit arrived as. */
  token: { chainId: number; address: Address };
  /** How long to wait before the contract is read again. */
  retryDelayMs?: number;
}): Promise<FluentUserTokenAddResult> {
  const read = () =>
    readFluentTokenMetadata({ client, address: token.address, chainId: token.chainId });
  let metadata = await read();
  for (let attempt = 1; metadata.status === "unreadable"; attempt += 1) {
    if (attempt >= ARRIVED_TOKEN_READ_ATTEMPTS) break;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    metadata = await read();
  }
  if (metadata.status === "invalid-address") return { status: "invalid" };
  if (metadata.status === "unreadable") return { status: "failed", message: metadata.reason };

  const loader = createUserTokenListLoader({
    store,
    chainId: token.chainId,
    onTokens: () => {},
  });
  try {
    return await loader.add(metadata.token);
  } finally {
    loader.dispose();
  }
}
