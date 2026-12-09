import { keccak256, pad, parseTransaction, toFunctionSelector, toHex } from "viem";
import type { Address, Hex } from "viem";

import { PROFILE, rootValidator } from "../../src/recovery/profile";

type RpcRequest = { id: number; method: string; params?: unknown[] };

const PRIORITY_FEE = 1_000_000n;
/** The most a signed transaction can pay per gas. */
export function maxPrice(raw: Hex) {
  const { maxFeePerGas, gasPrice } = parseTransaction(raw);
  return maxFeePerGas ?? gasPrice ?? 0n;
}
// viem leaves a zero nonce out.
export const nonceOf = (raw: Hex) => parseTransaction(raw).nonce ?? 0;

const selector = (name: string) => toFunctionSelector(`function ${name}`);

/**
 * A chain with the recovery contracts and one Fluent ID, answering JSON-RPC
 * requests from memory. Tests change its state and read what was sent to it.
 */
export function createRecoveryRpc(options: {
  chainId: number;
  owner: Address;
  deployed: boolean;
  balance: bigint;
  ownerBalance: bigint;
}) {
  /** Accepted and not mined yet, by nonce. */
  const pool = new Map<number, Hex>();
  const rpc = {
    ...options,
    baseFee: 10_000_000_000n,
    /** The Signer's confirmed transactions, mined here or before the test. */
    nonce: 0,
    /** Off, accepted transactions stay unconfirmed until `mine` is called. */
    mining: true,
    /** On, transactions are accepted but the caller never gets the answer. */
    loseSendResponse: false,
    /** Fields `eth_fillTransaction` answers with; null: the method is missing. */
    fill: null as Record<string, Hex> | null,
    requests: [] as RpcRequest[],
    /** Accepted transactions, in the order they were sent. */
    sent: [] as Hex[],
    /** Transactions with a receipt, one per block. */
    mined: [] as Hex[],
    /** Mines the given transaction, or everything that can be executed. */
    mine(raw?: Hex) {
      for (
        let next = raw ?? pool.get(rpc.nonce);
        next;
        next = raw ? undefined : pool.get(rpc.nonce)
      ) {
        if (nonceOf(next) !== rpc.nonce) throw new Error("Not executable");
        pool.delete(rpc.nonce);
        rpc.nonce += 1;
        rpc.mined.push(next);
        if (parseTransaction(next).to?.toLowerCase() === PROFILE.factory.toLowerCase())
          rpc.deployed = true;
      }
    },
    /** Serves a request. Returns null when its answer is lost on the way. */
    respond(request: RpcRequest) {
      rpc.requests.push(request);
      const reply = { jsonrpc: "2.0", id: request.id };
      try {
        const result = answer(request.method, request.params ?? []);
        if (rpc.loseSendResponse && request.method === "eth_sendRawTransaction") return null;
        return result === undefined
          ? { ...reply, error: { code: -32601, message: "Method not found" } }
          : { ...reply, result };
      } catch (error) {
        return {
          ...reply,
          error: { code: -32000, message: (error as Error).message },
        };
      }
    },
  };

  /** A node's rules: one transaction per nonce, replaced only for 10% more. */
  function accept(raw: Hex) {
    const nonce = nonceOf(raw);
    if (nonce < rpc.nonce) throw new Error("nonce too low");
    const pending = pool.get(nonce);
    if (pending && maxPrice(raw) * 10n < maxPrice(pending) * 11n)
      throw new Error("replacement transaction underpriced");
    pool.set(nonce, raw);
    rpc.sent.push(raw);
    if (rpc.mining) rpc.mine();
    return keccak256(raw);
  }

  // Block 1 is the chain before the test; every mined transaction adds one.
  const latestBlock = () => rpc.mined.length + 1;
  const blockHash = (block: number) => toHex(block, { size: 32 });
  function transaction(raw: Hex) {
    const { to, data, value, gas } = parseTransaction(raw);
    const index = rpc.mined.indexOf(raw);
    const block = index < 0 ? null : index + 2;
    return {
      hash: keccak256(raw),
      from: rpc.owner,
      to,
      input: data,
      nonce: toHex(nonceOf(raw)),
      value: toHex(value ?? 0n),
      gas: toHex(gas ?? 0n),
      blockNumber: block && toHex(block),
      blockHash: block && blockHash(block),
      transactionIndex: block && "0x0",
    };
  }

  function call({ to, data }: { to: Address; data?: Hex }) {
    switch (data?.slice(0, 10)) {
      case selector("implementation()"):
        return pad(PROFILE.implementation);
      case selector("ecdsaValidatorStorage(address)"):
        return to.toLowerCase() === PROFILE.validator.toLowerCase() ? pad(rpc.owner) : "0x";
      case selector("rootValidator()"):
        return pad(rootValidator, { dir: "right" });
      case selector("entrypoint()"):
        return pad(PROFILE.entryPoint);
      default:
        return "0x";
    }
  }

  function answer(method: string, params: unknown[]): unknown {
    switch (method) {
      case "eth_chainId":
        return toHex(rpc.chainId);
      case "eth_getCode":
        return rpc.deployed ? "0x01" : "0x";
      case "eth_getStorageAt":
        return pad(PROFILE.implementation);
      case "eth_call":
        return call(params[0] as { to: Address; data?: Hex });
      case "eth_getBalance":
        return toHex(
          (params[0] as string).toLowerCase() === rpc.owner.toLowerCase()
            ? rpc.ownerBalance
            : rpc.balance,
        );
      case "eth_estimateGas":
        return toHex(100_000);
      case "eth_gasPrice":
        return toHex(rpc.baseFee + PRIORITY_FEE);
      case "eth_maxPriorityFeePerGas":
        return toHex(PRIORITY_FEE);
      case "eth_blockNumber":
        return toHex(latestBlock());
      case "eth_getBlockByNumber": {
        const block = params[0] === "latest" ? latestBlock() : Number(params[0] as Hex);
        return {
          number: toHex(block),
          hash: blockHash(block),
          timestamp: "0x1",
          gasLimit: toHex(30_000_000),
          gasUsed: "0x0",
          baseFeePerGas: toHex(rpc.baseFee),
          transactions: rpc.mined
            .filter((_, index) => index + 2 === block)
            .map((raw) => (params[1] ? transaction(raw) : keccak256(raw))),
        };
      }
      case "eth_getTransactionCount": {
        let count = rpc.nonce;
        if (params[1] === "pending") while (pool.has(count)) count += 1;
        return toHex(count);
      }
      case "eth_fillTransaction":
        if (!rpc.fill) return undefined;
        return {
          raw: "0x",
          tx: {
            ...(params[0] as object),
            hash: toHex(0n, { size: 32 }),
            nonce: toHex(rpc.nonce),
            ...rpc.fill,
          },
        };
      case "eth_sendRawTransaction":
        return accept(params[0] as Hex);
      case "eth_getTransactionByHash": {
        const raw = rpc.sent.find((sent) => keccak256(sent) === params[0]);
        return raw ? transaction(raw) : null;
      }
      case "eth_getTransactionReceipt": {
        const raw = rpc.mined.find((mined) => keccak256(mined) === params[0]);
        if (!raw) return null;
        const { hash, ...mined } = transaction(raw);
        return { ...mined, transactionHash: hash, status: "0x1", logs: [] };
      }
      default:
        return undefined;
    }
  }

  return rpc;
}
