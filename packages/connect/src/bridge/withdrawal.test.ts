/**
 * The calls a Withdrawal sends on Fluent for each token route, the fee it reads, and which
 * tokens it carries.
 *
 * Fakes:
 * - Fluent's JSON-RPC endpoint, a `viem@2.52.0` `custom()` transport answering `eth_call`: the
 *   bridge's fee reads, and FluxFlow's quoter through Multicall3's `aggregate3`.
 */
import {
  BaseError,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  getAddress,
  multicall3Abi,
  padHex,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { describe, expect, it } from "vitest";

import { fluentSwapQuoterAbi, fluentSwapRouterAbi } from "../swap/abi";
import { getFluentSwapContracts } from "../swap/contracts";
import { FluentSwapError } from "../swap/quote";
import { createFluentBatchOp } from "../widget/batchOperation";
import { erc20GatewayAbi, fastPathPortalAbi, fluentBridgeFeeAbi, nativeGatewayAbi } from "./abi";
import { getFluentBridgeRoute } from "./route";
import { getBridgeToken, getOrderWithdrawalToken, getWithdrawalTokens } from "./tokens";
import {
  buildFluentWithdrawalCalls,
  canWithdrawBridgeToken,
  FLUENT_WITHDRAWAL_OP_ID,
  isWithdrawalFeeChanged,
  quoteWithdrawalFeeSwap,
  readFluentWithdrawalFee,
} from "./withdrawal";

const SENDER = getAddress("0x092AE7564C6611a114C20C6df766B5B35A52334A");
const RECIPIENT = getAddress("0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df");
const FEE = 123_069_233_100_000n;

function getRoute(network: "mainnet" | "testnet" = "mainnet") {
  const route = getFluentBridgeRoute(network);
  if (!route?.withdrawal) throw new Error(`${network} has no withdrawal contracts`);
  return { route, contracts: route.withdrawal };
}

/** The calls of a Withdrawal of `symbol`, encoded as the Batch operation sends them. */
function encodedCalls(symbol: "ETH" | "BLEND" | "USDnr", amount: bigint) {
  const { route } = getRoute();
  const calls = buildFluentWithdrawalCalls({
    route,
    token: getBridgeToken("mainnet", symbol),
    amount,
    fee: FEE,
    sender: SENDER,
    recipient: RECIPIENT,
  });
  return createFluentBatchOp({ id: FLUENT_WITHDRAWAL_OP_ID, calls }).encodedCalls;
}

describe("buildFluentWithdrawalCalls", () => {
  it("sends ETH through Fluent's native gateway with the fee on top of the amount", () => {
    const { contracts } = getRoute();
    const [call, ...rest] = encodedCalls("ETH", parseEther("0.5"));

    expect(rest).toEqual([]);
    expect(call?.to).toBe(contracts.nativeGateway);
    expect(call?.value).toBe(parseEther("0.5") + FEE);
    expect(decodeFunctionData({ abi: nativeGatewayAbi, data: call?.data as Hex })).toMatchObject({
      functionName: "sendNativeTokens",
      args: [RECIPIENT],
    });
  });

  it("sends BLEND through Fluent's ERC-20 gateway with exactly the fee and no approval", () => {
    const { contracts } = getRoute();
    const blend = getBridgeToken("mainnet", "BLEND");
    const [call, ...rest] = encodedCalls("BLEND", parseEther("25"));

    expect(rest).toEqual([]);
    expect(call?.to).toBe(contracts.erc20Gateway);
    expect(call?.value).toBe(FEE);
    expect(decodeFunctionData({ abi: erc20GatewayAbi, data: call?.data as Hex })).toMatchObject({
      functionName: "sendTokens",
      args: [blend.l2Address, RECIPIENT, parseEther("25")],
    });
  });

  it("approves exactly the amount of USDnr, then sends it over the fast path to Ethereum", () => {
    const { route, contracts } = getRoute();
    const usdnr = getBridgeToken("mainnet", "USDnr");
    const [approval, send, ...rest] = encodedCalls("USDnr", 40_000_000n);

    expect(rest).toEqual([]);
    expect(approval?.to).toBe(usdnr.l2Address);
    expect(approval?.value).toBe(0n);
    expect(approval?.data).toBe(
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [contracts.fastPathPortal as Address, 40_000_000n],
      }),
    );
    expect(send?.to).toBe(contracts.fastPathPortal);
    expect(send?.value).toBe(FEE);
    expect(decodeFunctionData({ abi: fastPathPortalAbi, data: send?.data as Hex })).toMatchObject({
      functionName: "sendToken",
      args: [
        40_000_000n,
        usdnr.l2Address,
        route.source.id,
        padHex(usdnr.l1Address as Address, { size: 32 }).toLowerCase(),
        padHex(RECIPIENT, { size: 32 }).toLowerCase(),
        padHex(SENDER, { size: 32 }).toLowerCase(),
        "0x",
      ],
    });
  });

  it("names the amount and the recipient in the label the Review shows", () => {
    const { route } = getRoute();
    const [call] = buildFluentWithdrawalCalls({
      route,
      token: getBridgeToken("mainnet", "ETH"),
      amount: parseEther("0.5"),
      fee: FEE,
      sender: SENDER,
      recipient: RECIPIENT,
    });

    expect(call?.label).toBe(
      "Withdraw 0.5 ETH to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum",
    );
  });

  it("refuses USDC, which is held on Ethereum only", () => {
    const { route } = getRoute();

    expect(() =>
      buildFluentWithdrawalCalls({
        route,
        token: getBridgeToken("mainnet", "USDC"),
        amount: 1_000_000n,
        fee: FEE,
        sender: SENDER,
        recipient: RECIPIENT,
      }),
    ).toThrow("USDC cannot be withdrawn on this network");
  });
});

describe("the tokens a Withdrawal carries", () => {
  it("are ETH, BLEND and USDnr on mainnet, and never USDC", () => {
    const { route } = getRoute();

    expect(getWithdrawalTokens("mainnet").map((token) => token.symbol)).toEqual([
      "ETH",
      "BLEND",
      "USDnr",
    ]);
    expect(
      getWithdrawalTokens("mainnet").every((token) => canWithdrawBridgeToken(route, token)),
    ).toBe(true);
    expect(canWithdrawBridgeToken(route, getBridgeToken("mainnet", "USDC"))).toBe(false);
  });

  it("pays USDnr out as USDC on an Order withdrawal, on mainnet alone", () => {
    expect(getOrderWithdrawalToken("mainnet", getBridgeToken("mainnet", "USDnr"))?.symbol).toBe(
      "USDC",
    );
    expect(getOrderWithdrawalToken("mainnet", getBridgeToken("mainnet", "BLEND"))).toBeUndefined();
    expect(getOrderWithdrawalToken("testnet", getBridgeToken("testnet", "USDnr"))).toBeUndefined();
  });

  it("is ETH alone on testnet, where the other tokens have nothing to cross to", () => {
    const { route } = getRoute("testnet");

    expect(
      getWithdrawalTokens("testnet")
        .filter((token) => canWithdrawBridgeToken(route, token))
        .map((token) => token.symbol),
    ).toEqual(["ETH"]);
  });
});

describe("readFluentWithdrawalFee", () => {
  /** A Fluent client whose `eth_call` answers `quote` from the portal and `fee` from the bridge. */
  function fluentClient(answers: { fee: bigint; quote: bigint }) {
    const { route, contracts } = getRoute();
    const called: Address[] = [];
    const client = createPublicClient({
      chain: route.destination,
      transport: custom({
        async request({ method, params }: { method: string; params: [{ to: Address }] }) {
          if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
          const to = getAddress(params[0].to);
          called.push(to);
          return to === getAddress(contracts.bridge)
            ? encodeFunctionResult({
                abi: fluentBridgeFeeAbi,
                functionName: "getSentMessageFee",
                result: answers.fee,
              })
            : padHex(`0x${answers.quote.toString(16)}`, { size: 32 });
        },
      }),
    }) as PublicClient;
    return { client, called, route, contracts };
  }

  it("is the bridge's message fee on Fluent for ETH", async () => {
    const { client, called, route, contracts } = fluentClient({ fee: FEE, quote: 1n });

    await expect(
      readFluentWithdrawalFee(client, route, getBridgeToken("mainnet", "ETH")),
    ).resolves.toBe(FEE);
    expect(called).toEqual([getAddress(contracts.bridge)]);
  });

  it("is the fast-path portal's quote for USDnr", async () => {
    const quote = 574_888_500_000_000n;
    const { client, called, route, contracts } = fluentClient({ fee: FEE, quote });

    await expect(
      readFluentWithdrawalFee(client, route, getBridgeToken("mainnet", "USDnr")),
    ).resolves.toBe(quote);
    expect(called).toEqual([getAddress(contracts.fastPathPortal as Address)]);
  });

  it("is never below the fast path's floor for Ethereum", async () => {
    const { client, route } = fluentClient({ fee: FEE, quote: 1n });

    await expect(
      readFluentWithdrawalFee(client, route, getBridgeToken("mainnet", "USDnr")),
    ).resolves.toBe(183_344_787_958_644n);
  });
});

describe("a bridge fee paid out of the withdrawn token", () => {
  /** What the 0.3% USDnr pool pays for one smallest unit of USDnr, in wei: 0.0006 ETH a USDnr. */
  const WEI_PER_USDNR_UNIT = 600_000_000n;

  /**
   * A Fluent client whose Multicall3 answers FluxFlow's quoter: the direct 0.3% route prices at
   * a flat rate while `pool` is true, and every other route reverts, as a route through pools
   * that do not exist does.
   */
  function swapClient(pool = true) {
    const { route } = getRoute();
    const quoted: bigint[] = [];
    const client = createPublicClient({
      chain: route.destination,
      transport: custom({
        async request({ method, params }: { method: string; params: [{ data: Hex }] }) {
          if (method !== "eth_call") throw new Error(`${method} is not answered in this test`);
          const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
          const [calls] = args as unknown as [readonly { callData: Hex }[]];
          const results = calls.map(({ callData }) => {
            const call = decodeFunctionData({ abi: fluentSwapQuoterAbi, data: callData });
            if (!pool || call.functionName !== "quoteExactInputSingle") {
              return { success: false, returnData: "0x" as Hex };
            }
            const { amountIn, fee } = call.args[0];
            if (fee !== 3_000) return { success: false, returnData: "0x" as Hex };
            quoted.push(amountIn);
            return {
              success: true,
              returnData: encodeFunctionResult({
                abi: fluentSwapQuoterAbi,
                functionName: "quoteExactInputSingle",
                result: [amountIn * WEI_PER_USDNR_UNIT, 0n, 0, 0n],
              }),
            };
          });
          return encodeFunctionResult({
            abi: multicall3Abi,
            functionName: "aggregate3",
            result: results,
          });
        },
      }),
    }) as PublicClient;
    return { client, quoted };
  }

  const usdnr = getBridgeToken("mainnet", "USDnr");

  it("costs the least USDnr whose swap delivers the fee at the router's slippage", async () => {
    const { client, quoted } = swapClient();

    const swap = await quoteWithdrawalFeeSwap({
      client,
      network: "mainnet",
      token: usdnr,
      fee: FEE,
    });

    // 0.205116 USDnr buys the fee at this price; the half a percent of slippage and the one
    // percent of headroom make it 0.208208.
    expect(swap?.quote.amountIn).toBe(208_208n);
    expect(swap?.quote.amountOut).toBe(124_924_800_000_000n);
    expect(swap?.quote.tokenOut.symbol).toBe("ETH");
    // One whole USDnr prices the pair, and the scaled input is quoted once more.
    expect(quoted).toEqual([1_000_000n, 208_208n]);
  });

  it("is not offered for ETH, nor on testnet, where FluxFlow has no pools", async () => {
    const { client, quoted } = swapClient();

    await expect(
      quoteWithdrawalFeeSwap({
        client,
        network: "mainnet",
        token: getBridgeToken("mainnet", "ETH"),
        fee: FEE,
      }),
    ).resolves.toBeUndefined();
    await expect(
      quoteWithdrawalFeeSwap({
        client,
        network: "testnet",
        token: getBridgeToken("testnet", "ETH"),
        fee: FEE,
      }),
    ).resolves.toBeUndefined();
    expect(quoted).toEqual([]);
  });

  it("fails with no_route when no pool sells the token for ETH", async () => {
    const { client } = swapClient(false);

    await expect(
      quoteWithdrawalFeeSwap({ client, network: "mainnet", token: usdnr, fee: FEE }),
    ).rejects.toEqual(
      new FluentSwapError("no_route", "There is no USDnr to ETH liquidity on Fluent right now"),
    );
  });

  it("swaps for the fee before the Withdrawal, and pays the swap's ETH to the sender", async () => {
    const { route, contracts } = getRoute();
    const router = getFluentSwapContracts("mainnet")?.router as Address;
    const { client } = swapClient();
    const feeSwap = await quoteWithdrawalFeeSwap({
      client,
      network: "mainnet",
      token: usdnr,
      fee: FEE,
    });

    const calls = buildFluentWithdrawalCalls({
      route,
      token: usdnr,
      amount: 40_000_000n,
      fee: FEE,
      sender: SENDER,
      recipient: RECIPIENT,
      feeSwap,
    });
    const encoded = createFluentBatchOp({ id: FLUENT_WITHDRAWAL_OP_ID, calls }).encodedCalls;

    expect(calls.map((call) => call.label)).toEqual([
      "Approve 0.208208 USDnr",
      "Swap 0.208208 USDnr for ETH to pay the bridge fee",
      "Approve 40 USDnr",
      "Withdraw 40 USDnr to 0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df on Ethereum",
    ]);
    expect(encoded.map((call) => call.to)).toEqual([
      usdnr.l2Address,
      router,
      usdnr.l2Address,
      contracts.fastPathPortal,
    ]);
    expect(encoded[0]?.data).toBe(
      encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [router, 208_208n] }),
    );
    // The pool pays in WETH9, which the router unwraps to the sender: at least the fee, since
    // the least the swap may deliver is the quote less half a percent.
    const { args } = decodeFunctionData({
      abi: fluentSwapRouterAbi,
      data: encoded[1]?.data as Hex,
    });
    const [steps] = args as unknown as [readonly Hex[]];
    expect(decodeFunctionData({ abi: fluentSwapRouterAbi, data: steps[1] as Hex })).toMatchObject({
      functionName: "unwrapWETH9",
      args: [124_300_176_000_000n, SENDER],
    });
    expect(encoded[3]?.value).toBe(FEE);
  });
});

describe("isWithdrawalFeeChanged", () => {
  it("recognizes the gateway's revert by name and by selector", () => {
    expect(isWithdrawalFeeChanged(new Error("reverted: ExactFeeRequired()"))).toBe(true);
    expect(
      isWithdrawalFeeChanged(
        new BaseError("UserOperation reverted during simulation", {
          details: "execution reverted, data: 0x629e9f8b",
        }),
      ),
    ).toBe(true);
  });

  it("leaves any other failure alone", () => {
    expect(isWithdrawalFeeChanged(new Error("insufficient funds for gas"))).toBe(false);
    expect(isWithdrawalFeeChanged("nothing")).toBe(false);
  });
});
