import type { FluentTokenDefinition } from "@fluent.xyz/connect-sdk";

import { debugWarn } from "./debugLogger";
import type { FluentUserTokenAddResult, UserTokenStore } from "./userTokens";

type UserTokenListReader = { chainId: number; load: () => Promise<void> };

// The drawer and balance observer must follow writes to the same person's store.
const storeReaders = new WeakMap<UserTokenStore, Set<UserTokenListReader>>();

export type UserTokenListLoader = {
  /** Reads the list for this chain again. Never rejects. */
  load(): Promise<void>;
  add(token: FluentTokenDefinition): Promise<FluentUserTokenAddResult>;
  remove(token: Pick<FluentTokenDefinition, "chainId" | "address">): Promise<void>;
  /** Ignores everything still in flight; the caller is gone. */
  dispose(): void;
  /**
   * Takes the loader back into service, dropping whatever `dispose` left in
   * flight. React's StrictMode runs an effect as setup, cleanup, setup on the
   * same memoized loader, and a development-only replay must not leave the
   * mounted hook with a list it can never refresh.
   */
  resume(): void;
};

/**
 * Creates the asynchronous half of `useFluentUserTokens`, with no React in it.
 *
 * A store's `list()` may reject: the backend one reaches the network. When it
 * does, the last settled list stays on screen: a wallet menu that empties
 * itself because a request failed reads as "your tokens are gone". Stale
 * answers are dropped by generation: a slow read cannot overwrite a later one,
 * and no callback runs after `dispose`.
 */
export function createUserTokenListLoader(params: {
  store: UserTokenStore;
  chainId: number;
  onTokens: (tokens: FluentTokenDefinition[]) => void;
  /** Optional: a caller with nothing to render while a call is in flight may omit it. */
  onBusy?: (busy: boolean) => void;
}): UserTokenListLoader {
  const { store, chainId, onTokens } = params;
  const onBusy = params.onBusy ?? (() => {});
  let generation = 0;
  let disposed = false;

  const load = async () => {
    if (disposed) return;
    let readers = storeReaders.get(store);
    if (!readers) {
      readers = new Set();
      storeReaders.set(store, readers);
    }
    readers.add(reader);
    generation += 1;
    const mine = generation;
    onBusy(true);
    try {
      const tokens = await store.list(chainId);
      if (disposed || mine !== generation) return;
      onTokens(tokens);
    } catch (err) {
      // Keep the last settled list: an empty menu would misreport the failure.
      debugWarn("[fluent widget] could not load the user's token list", err);
    } finally {
      if (!disposed && mine === generation) onBusy(false);
    }
  };

  const reader: UserTokenListReader = { chainId, load };
  const refreshReaders = async () => {
    const peers = [...(storeReaders.get(store) ?? [])].filter(
      (other) => other.chainId === chainId && other !== reader,
    );
    await Promise.all([load(), ...peers.map((other) => other.load())]);
  };

  return {
    load,

    async add(token) {
      if (disposed) return { status: "failed", message: "The widget is no longer mounted." };
      onBusy(true);
      let result: FluentUserTokenAddResult;
      try {
        result = await store.add(token);
      } catch (err) {
        // A store is not supposed to throw out of `add`; an injected one might.
        result = {
          status: "failed",
          message: err instanceof Error ? err.message : "Could not add the token.",
        };
      } finally {
        if (!disposed) onBusy(false);
      }
      // Every resolved call refreshes: `already-present` can mean the store's
      // list holds a token this loader has never seen, and an `invalid` or
      // `failed` answer from a backend store is a good moment to find out what
      // the service really has.
      await refreshReaders();
      return result;
    },

    async remove(token) {
      if (disposed) return;
      try {
        await store.remove(token);
      } catch (err) {
        debugWarn("[fluent widget] could not remove the token", err);
      }
      await refreshReaders();
    },

    dispose() {
      disposed = true;
      generation += 1;
      storeReaders.get(store)?.delete(reader);
    },

    resume() {
      disposed = false;
      generation += 1;
    },
  };
}
