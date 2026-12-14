import { readFluentTokenMetadata } from "@fluent.xyz/connect-sdk";
import type { Address, Chain, PublicClient, Transport } from "viem";

import type { FluentUserTokenAddResult, UserTokenStore } from "../core/userTokens";
import { createUserTokenListLoader } from "../core/userTokensLoader";

/**
 * Keeps the bridged token a Deposit of an Unverified token arrived as among the person's User
 * tokens, so the token list shows its balance without the person adding it by its address.
 *
 * Only the address comes from the Deposit. The symbol, name and decimals are read from the
 * token's contract on Fluent, as they are for a User token the person adds, and not taken from
 * the token on Ethereum, which is another contract. The write goes through a loader of its own,
 * which has every mounted token list of the same store read it again. Never rejects: the
 * outcome is the result.
 */
export async function keepArrivedToken({
  store,
  client,
  token,
}: {
  store: UserTokenStore;
  /** A client of the chain the token arrived on. */
  client: PublicClient<Transport, Chain>;
  /** The Token identity the Deposit arrived as. */
  token: { chainId: number; address: Address };
}): Promise<FluentUserTokenAddResult> {
  const metadata = await readFluentTokenMetadata({
    client,
    address: token.address,
    chainId: token.chainId,
  });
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
