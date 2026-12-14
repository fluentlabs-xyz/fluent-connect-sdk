import { useCallback, useEffect, useRef, useState } from "react";
import { erc20Abi, type Address, type Chain, type PublicClient, type Transport } from "viem";

import { debugWarn } from "../../core/debugLogger";
import type { UserTokenStore } from "../../core/userTokens";
import { keepArrivedToken } from "../arrivedToken";

/** The token a Deposit of an Unverified token arrives as, and the address it is credited to. */
export type AwaitedArrival = { chainId: number; address: Address; holder: Address };

/** How often an awaited token's balance is read, in milliseconds. */
export const ARRIVED_TOKEN_POLL_MS = 10_000;
/**
 * How long a token is waited for, in milliseconds. The canonical bridge lands a Deposit within
 * minutes; one that has not landed in two hours is not read for any longer.
 */
export const ARRIVED_TOKEN_WAIT_MS = 2 * 60 * 60_000;

/**
 * How many times keeping one arrived token may fail before it is given up on. A failure is the
 * store's: the service did not answer, or the person has no Auth token to write with. Asked
 * again without end, it would ask a wallet for a signature every few seconds.
 */
export const ARRIVED_TOKEN_KEEP_ATTEMPTS = 2;

type Awaited = AwaitedArrival & { since: number };

const arrivalKey = (arrival: AwaitedArrival) =>
  `${arrival.chainId}:${arrival.address.toLowerCase()}:${arrival.holder.toLowerCase()}`;

const sameArrival = (a: AwaitedArrival, b: AwaitedArrival) =>
  a.chainId === b.chainId &&
  a.address.toLowerCase() === b.address.toLowerCase() &&
  a.holder.toLowerCase() === b.holder.toLowerCase();

/**
 * Waits for the bridged tokens of Deposits of Unverified tokens and keeps each as a User token
 * once the address it is credited to holds some of it, so the token list shows its balance
 * without the person adding the token by its address.
 *
 * Held above the drawer rather than inside the Bridge page, which every other tab unmounts
 * while the bridge is still carrying the Deposit. Kept in memory: a reload drops what is
 * awaited, and the person then adds the token themselves.
 *
 * A token is kept only for the Widget account it was credited to, while that account is the
 * one rendered and its User token store is settled: another account's wait stays as it is
 * until that account is back or the wait runs out.
 *
 * @returns `await`, which starts waiting for one token; waiting for it twice is waiting once.
 */
export function useArrivedTokens({
  client,
  store,
  holder,
  ready,
  refreshBalances,
}: {
  /** A client of Fluent, the chain the tokens arrive on. */
  client: PublicClient<Transport, Chain>;
  store: UserTokenStore;
  /** The address of the Widget account rendered, or nothing while there is none. */
  holder: string | undefined;
  /** False while the User token store is not the person's settled one yet. */
  ready: boolean;
  /** Called once a token is kept, so the token list reads its balance. */
  refreshBalances: () => void;
}): (arrival: AwaitedArrival) => void {
  const [awaited, setAwaited] = useState<readonly Awaited[]>([]);
  // How many times keeping each token has failed. A ref and not state: a failure must not start
  // the wait over, which would ask the store again at once instead of at the next read.
  const failures = useRef(new Map<string, number>());

  const awaitArrival = useCallback((arrival: AwaitedArrival) => {
    setAwaited((list) =>
      list.some((other) => sameArrival(other, arrival))
        ? list
        : [...list, { ...arrival, since: Date.now() }],
    );
  }, []);

  useEffect(() => {
    const chainId = client.chain.id;
    const mine = awaited.filter(
      (arrival) =>
        arrival.chainId === chainId && arrival.holder.toLowerCase() === holder?.toLowerCase(),
    );
    if (!ready || mine.length === 0) return;

    // Cleared when the account, the store or the list changes: a read that answers after that
    // is another account's, or an older list's, and is not applied.
    let active = true;
    let reading = false;
    const drop = (arrival: Awaited) => {
      failures.current.delete(arrivalKey(arrival));
      setAwaited((list) => list.filter((other) => !sameArrival(other, arrival)));
    };
    /** Counts one more failure to keep `arrival` and returns how many there have been. */
    const failed = (arrival: Awaited) => {
      const count = (failures.current.get(arrivalKey(arrival)) ?? 0) + 1;
      failures.current.set(arrivalKey(arrival), count);
      return count;
    };

    const poll = async () => {
      if (reading) return;
      reading = true;
      try {
        for (const arrival of mine) {
          if (Date.now() - arrival.since > ARRIVED_TOKEN_WAIT_MS) {
            drop(arrival);
            continue;
          }
          // No contract answers at the address before the first Deposit of the token lands,
          // and a missed read is not an arrival either way: the next tick asks again.
          const balance = await client
            .readContract({
              address: arrival.address,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [arrival.holder],
            })
            .catch(() => 0n);
          if (!active) return;
          if (balance === 0n) continue;

          const result = await keepArrivedToken({ store, client, token: arrival });
          if (!active) return;
          if (result.status === "added" || result.status === "already-present") {
            refreshBalances();
            drop(arrival);
          } else if (result.status !== "failed" || failed(arrival) >= ARRIVED_TOKEN_KEEP_ATTEMPTS) {
            // The list is full, the contract is no token, or the store failed again: asking
            // once more changes nothing. The Deposit itself arrived, and the person can still
            // add the token by its address.
            debugWarn("[fluent widget] could not keep the arrived token as a User token", result);
            drop(arrival);
          }
        }
      } finally {
        reading = false;
      }
    };

    void poll();
    const timer = setInterval(() => void poll(), ARRIVED_TOKEN_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [awaited, client, holder, ready, refreshBalances, store]);

  return awaitArrival;
}
