/**
 * Keeping the bridged token of an arrived Deposit as a User token: its metadata is read from
 * the contract on Fluent, the token is stored once, and a mounted token list reads the store
 * again.
 *
 * Fakes:
 * - Fluent's JSON-RPC endpoint, a `viem@2.52.0` `custom()` transport answering the token's
 *   ERC-20 metadata reads;
 * - browser storage, a `Map` behind the `StorageLike` the browser-backed store takes.
 */
import type { FluentTokenDefinition } from "@fluent.xyz/connect-sdk";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  type Hex,
} from "viem";
import { describe, expect, it } from "vitest";

import { getFluentChainForNetwork } from "../core/network";
import { createFluentUserTokenStore } from "../core/userTokens";
import { createUserTokenListLoader } from "../core/userTokensLoader";
import { keepArrivedToken } from "./arrivedToken";

const chain = getFluentChainForNetwork("mainnet");
const PEGGED = getAddress("0x272D16013823935eD0D32a77131014b26bd9d008");

/**
 * A client of Fluent whose token answers `symbol`, or nothing at all when it is `undefined`.
 * `deployedAfter` is how many reads of the symbol find no contract before one does.
 */
function fluentClient(symbol: string | undefined, deployedAfter = 0) {
  let symbolReads = 0;
  return createPublicClient({
    chain,
    transport: custom(
      {
        async request({ method, params }: { method: string; params?: unknown[] }) {
          if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
          if (symbol === undefined) throw new Error("execution reverted");
          const { data } = (params as [{ data: Hex }])[0];
          const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
          if (functionName === "symbol") {
            symbolReads += 1;
            if (symbolReads <= deployedAfter) throw new Error("execution reverted");
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: symbol });
          }
          if (functionName === "name") {
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: "Bridged Tether" });
          }
          if (functionName === "decimals") {
            return encodeFunctionResult({ abi: erc20Abi, functionName, result: 6 });
          }
          throw new Error(`${functionName} is not answered in this test`);
        },
      },
      // No retries: a reverted read is this fake's answer, and a retry would wait out its delay.
      { retryCount: 0 },
    ),
  });
}

function memoryStore() {
  const values = new Map<string, string>();
  return createFluentUserTokenStore({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
  });
}

const arrived = { chainId: chain.id, address: PEGGED };

describe("keepArrivedToken", () => {
  it("stores the token under what its contract on Fluent answers", async () => {
    const store = memoryStore();

    const result = await keepArrivedToken({
      store,
      client: fluentClient("USDT.e"),
      token: arrived,
    });

    expect(result).toEqual({ status: "added" });
    expect(await store.list(chain.id)).toEqual([
      { chainId: chain.id, address: PEGGED, symbol: "USDT.e", name: "Bridged Tether", decimals: 6 },
    ]);
  });

  it("has a mounted token list of the same store read it again", async () => {
    const store = memoryStore();
    const lists: FluentTokenDefinition[][] = [];
    const mounted = createUserTokenListLoader({
      store,
      chainId: chain.id,
      onTokens: (tokens) => lists.push(tokens),
    });
    await mounted.load();

    await keepArrivedToken({ store, client: fluentClient("USDT.e"), token: arrived });

    expect(lists.at(-1)?.map((token) => token.address)).toEqual([PEGGED]);
    mounted.dispose();
  });

  it("answers already-present for a token the person keeps, and stores it once", async () => {
    const store = memoryStore();
    const client = fluentClient("USDT.e");
    await keepArrivedToken({ store, client, token: arrived });

    const result = await keepArrivedToken({ store, client, token: arrived });

    expect(result).toEqual({ status: "already-present" });
    expect(await store.list(chain.id)).toHaveLength(1);
  });

  it("reads the contract again when the node has not seen it deployed yet", async () => {
    const store = memoryStore();

    const result = await keepArrivedToken({
      store,
      client: fluentClient("USDT.e", 2),
      token: arrived,
      retryDelayMs: 0,
    });

    expect(result).toEqual({ status: "added" });
    expect(await store.list(chain.id)).toHaveLength(1);
  });

  it("stores nothing when the contract on Fluent answers no metadata", async () => {
    const store = memoryStore();

    const result = await keepArrivedToken({
      store,
      client: fluentClient(undefined),
      token: arrived,
      retryDelayMs: 0,
    });

    expect(result.status).toBe("failed");
    expect(await store.list(chain.id)).toEqual([]);
  });
});
