/**
 * An Unverified token: what an address looked up on Ethereum resolves to, where it arrives on
 * Fluent, and what a browser keeps of the ones picked.
 *
 * Fakes:
 * - Ethereum's JSON-RPC endpoint, a `viem@2.52.0` `custom()` transport answering `eth_call` for
 *   the token's `symbol`, `decimals` and `name` and for the gateway's two mapping reads;
 * - browser storage, a `Map` behind `getItem` and `setItem`.
 */
import {
  HttpRequestError,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { describe, expect, it } from "vitest";

import { erc20GatewayAbi } from "./abi";
import { getFluentBridgeRoute } from "./route";
import { getBridgeToken } from "./tokens";
import {
  lookUpUnverifiedToken,
  readStoredUnverifiedTokens,
  forgetUnverifiedToken,
  sameUnverifiedToken,
  storeUnverifiedToken,
  type UnverifiedBridgeToken,
} from "./unverifiedToken";

const mainnetRoute = getFluentBridgeRoute("mainnet");
if (!mainnetRoute?.erc20Gateway) throw new Error("mainnet has no ERC-20 gateway");
const route = mainnetRoute;
const gateway = mainnetRoute.erc20Gateway;

const TOKEN = getAddress("0xdAC17F958D2ee523a2206206994597C13D831ec7");
const PEGGED = getAddress("0x272D16013823935eD0D32a77131014b26bd9d008");
const ORIGIN = getAddress("0x00000000000000000000000000000000000000Aa");

type Erc20 = { symbol?: string; decimals?: number; name?: string };

/** A client of Ethereum where `token` answers as an ERC-20 and the gateway maps it to `origin`. */
function ethereum(token: Erc20, origin: Address = zeroAddress, pegged: Address = PEGGED) {
  const transport = custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
      const [{ to, data }] = params as [{ to: Address; data: Hex }];
      if (to.toLowerCase() === gateway.toLowerCase()) {
        const call = decodeFunctionData({ abi: erc20GatewayAbi, data });
        if (call.functionName === "sendTokens") throw new Error("a lookup sends nothing");
        return encodeFunctionResult({
          abi: erc20GatewayAbi,
          functionName: call.functionName,
          result: call.functionName === "getTokenMapping" ? origin : pegged,
        });
      }
      const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
      if (functionName !== "symbol" && functionName !== "decimals" && functionName !== "name") {
        throw new Error(`${functionName} is not answered in this test`);
      }
      const result = token[functionName];
      // A contract without the function reverts.
      if (result === undefined) throw new Error("execution reverted");
      return encodeFunctionResult({ abi: erc20Abi, functionName, result } as never);
    },
  });
  // No retries: a reverted read is this fake's answer, and a retry would wait out its delay.
  const once = (options: Parameters<typeof transport>[0]) =>
    transport({ ...options, retryCount: 0 });
  return createPublicClient({ chain: route.source, transport: once }) as PublicClient;
}

/** A client of an Ethereum endpoint that cannot be reached. */
function unreachableEthereum() {
  const transport = custom({
    async request() {
      throw new HttpRequestError({ url: "https://ethereum.invalid", status: 503 });
    },
  });
  const once = (options: Parameters<typeof transport>[0]) =>
    transport({ ...options, retryCount: 0 });
  return createPublicClient({ chain: route.source, transport: once }) as PublicClient;
}

const lookUp = (client: PublicClient, address: Address = TOKEN) =>
  lookUpUnverifiedToken({ client, route, network: "mainnet", address });

/** Browser storage that keeps what it is given. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

const KEY = "fluent-connect:bridge-unverified-tokens:v1:mainnet";

const usdt: UnverifiedBridgeToken = {
  symbol: "USDT",
  name: "Tether USD",
  decimals: 6,
  route: "canonical",
  l1Address: TOKEN,
  l2Address: PEGGED,
  unverified: true,
};

describe("lookUpUnverifiedToken", () => {
  it("reads the token from Ethereum and arrives at the pegged token the gateway computes", async () => {
    const found = await lookUp(ethereum({ symbol: "USDT", decimals: 6, name: "Tether USD" }));

    expect(found).toEqual({ kind: "unverified", token: usdt });
  });

  it("arrives at the token the gateway maps it to when it was bridged from Fluent", async () => {
    const found = await lookUp(
      ethereum({ symbol: "FLT", decimals: 18, name: "Fluent native" }, ORIGIN),
    );

    expect(found).toMatchObject({ kind: "unverified", token: { l2Address: ORIGIN } });
  });

  it("answers with the listed token for an address the page lists, and reads nothing", async () => {
    const blend = getBridgeToken("mainnet", "BLEND");
    const client = ethereum({});

    expect(await lookUp(client, blend.l1Address)).toEqual({ kind: "listed", symbol: "BLEND" });
  });

  it("finds no token at an address without a symbol or decimals", async () => {
    expect(await lookUp(ethereum({ decimals: 18 }))).toEqual({ kind: "none" });
    expect(await lookUp(ethereum({ symbol: "NODEC" }))).toEqual({ kind: "none" });
  });

  it("finds no token where the amount field cannot parse its decimals", async () => {
    expect(await lookUp(ethereum({ symbol: "BIG", decimals: 24 }))).toEqual({ kind: "none" });
  });

  it("finds no token the gateway has no address for on Fluent", async () => {
    const client = ethereum({ symbol: "USDT", decimals: 6 }, zeroAddress, zeroAddress);

    expect(await lookUp(client)).toEqual({ kind: "none" });
  });

  it("shows the symbol as its name when the contract has none, and cuts both to a row's width", async () => {
    const found = await lookUp(ethereum({ symbol: `  US\nDT${"X".repeat(40)}`, decimals: 6 }));

    expect(found).toMatchObject({
      kind: "unverified",
      token: { symbol: "USDTXXXXXXXXXXXX", name: "USDTXXXXXXXXXXXX" },
    });
  });

  it("throws where Ethereum cannot be reached, and does not call the address no token", async () => {
    await expect(lookUp(unreachableEthereum())).rejects.toThrow();
  });

  it("answers none on a route without an ERC-20 gateway", async () => {
    const found = await lookUpUnverifiedToken({
      client: ethereum({ symbol: "USDT", decimals: 6 }),
      route: { ...route, erc20Gateway: undefined },
      network: "mainnet",
      address: TOKEN,
    });

    expect(found).toEqual({ kind: "none" });
  });
});

describe("the Unverified tokens a browser keeps", () => {
  it("returns the latest pick first and keeps one entry per address", () => {
    const storage = memoryStorage();
    const other = { ...usdt, symbol: "DAI", l1Address: ORIGIN };

    storeUnverifiedToken("mainnet", usdt, storage);
    storeUnverifiedToken("mainnet", other, storage);
    const stored = storeUnverifiedToken("mainnet", usdt, storage);

    expect(stored.map((token) => token.symbol)).toEqual(["USDT", "DAI"]);
    expect(readStoredUnverifiedTokens("mainnet", storage)).toEqual(stored);
  });

  it("keeps each Network's picks apart", () => {
    const storage = memoryStorage();
    storeUnverifiedToken("mainnet", usdt, storage);

    expect(readStoredUnverifiedTokens("testnet", storage)).toEqual([]);
  });

  it("drops an entry that is not a token, and one the page lists by now", () => {
    const blend = getBridgeToken("mainnet", "BLEND");
    const storage = memoryStorage({
      [KEY]: JSON.stringify([
        { symbol: "USDT", name: "Tether USD", decimals: 6, l1Address: TOKEN, l2Address: PEGGED },
        { symbol: "NOADDR", decimals: 6, l1Address: "0x12", l2Address: PEGGED },
        { symbol: "BADDEC", decimals: 6.5, l1Address: ORIGIN, l2Address: PEGGED },
        { symbol: "BLEND", decimals: 18, l1Address: blend.l1Address, l2Address: PEGGED },
        "not a token",
      ]),
    });

    expect(readStoredUnverifiedTokens("mainnet", storage)).toEqual([usdt]);
  });

  it("reads a store that is not a list, or not JSON, as empty", () => {
    expect(readStoredUnverifiedTokens("mainnet", memoryStorage({ [KEY]: "{}" }))).toEqual([]);
    expect(readStoredUnverifiedTokens("mainnet", memoryStorage({ [KEY]: "[" }))).toEqual([]);
  });

  it("answers with the list when the browser refuses storage", () => {
    expect(storeUnverifiedToken("mainnet", usdt, null)).toEqual([usdt]);
    expect(readStoredUnverifiedTokens("mainnet", null)).toEqual([]);
  });

  it("forgets one token and keeps the others", () => {
    const storage = memoryStorage();
    const second = { ...usdt, symbol: "SECOND", l1Address: ORIGIN };
    storeUnverifiedToken("mainnet", usdt, storage);
    storeUnverifiedToken("mainnet", second, storage);

    expect(forgetUnverifiedToken("mainnet", usdt.l1Address, storage)).toEqual([second]);
    expect(readStoredUnverifiedTokens("mainnet", storage)).toEqual([second]);
  });

  it("tells a token from one that differs in any field the form shows", () => {
    expect(sameUnverifiedToken(usdt, { ...usdt })).toBe(true);
    expect(sameUnverifiedToken(usdt, { ...usdt, decimals: 18 })).toBe(false);
    expect(sameUnverifiedToken(usdt, { ...usdt, symbol: "USDnr" })).toBe(false);
    expect(sameUnverifiedToken(usdt, { ...usdt, l2Address: ORIGIN })).toBe(false);
  });
});
