import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { parseEther, parseTransaction, recoverTransactionAddress, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { connectRecovery } from "./core";
import { createRecoveryData, parseRecoveryData, predictedAccount, PROFILE } from "./profile";

import { createRecoveryRpc, maxPrice, nonceOf } from "../../test/fakes/recoveryRpc";

afterEach(() => {
  vi.unstubAllGlobals();
});

const key = generatePrivateKey();
const owner = privateKeyToAccount(key).address;
const recovery = createRecoveryData(20994, predictedAccount(owner), owner);

test("Recovery data round trips and contains no private key", () => {
  const text = JSON.stringify(recovery);
  assert.deepEqual(parseRecoveryData(text), recovery);
  assert.ok(!text.includes(key));
  assert.equal(recovery.kernelVersion, "0.3.3");
  assert.equal(recovery.validator, PROFILE.validator);
});

for (const [field, value] of [
  ["chainId", 1],
  ["kernelVersion", "0.3.1"],
  ["index", "1"],
  ["factory", owner],
  ["implementation", owner],
  ["validator", owner],
  ["entryPoint", owner],
  ["version", 2],
  ["privateKey", key],
  ["owner", "invalid"],
]) {
  test(`reject unsupported or unexpected Recovery data field: ${field}`, () => {
    assert.throws(() => parseRecoveryData(JSON.stringify({ ...recovery, [String(field)]: value })));
  });
}

test("reject malformed files and Signer's own address instead of a Fluent ID", () => {
  for (const text of ["", "null", "[]", "{}", "{bad JSON}"])
    assert.throws(() => parseRecoveryData(text));
  assert.throws(() => createRecoveryData(20994, owner, owner));
});

test("wrong or malformed key is refused before making any RPC call", () => {
  for (const value of ["", "0x00", `0x${"0".repeat(64)}`, generatePrivateKey()])
    assert.throws(() => connectRecovery(recovery, "http://127.0.0.1:1", value));
});

test("a key that is not 64 hex digits is refused with the expected format", () => {
  const digits = key.slice(2);
  for (const value of [
    digits.slice(1),
    `${digits}0`,
    `0x${digits.slice(1)}`,
    `0x${digits}0`,
    `g${digits.slice(1)}`,
    `0x${digits.slice(1)}g`,
  ])
    assert.throws(() => connectRecovery(recovery, "http://127.0.0.1:1", value), {
      message: "Enter the exported private key (64 hex digits, with or without 0x).",
    });
});

test("a valid key without 0x that is not the Signer's is refused", () => {
  assert.throws(
    () => connectRecovery(recovery, "http://127.0.0.1:1", generatePrivateKey().slice(2)),
    { message: "This key does not match the Signer in the Recovery data." },
  );
});

test("reject non-RPC URLs", () => {
  for (const url of ["invalid", "file:///tmp/rpc", "javascript:alert(1)"])
    assert.throws(() => connectRecovery(recovery, url, key));
});

test("the exported Fluent Mainnet JSON is unchanged", () => {
  assert.equal(
    JSON.stringify(
      createRecoveryData(
        25363,
        "0x1493b41fd1b42f2f248d25e783c80e884161cca6",
        "0x1111111111111111111111111111111111111111",
      ),
    ),
    '{"format":"fluent-aa-recovery","version":1,"chainId":25363,"account":"0x1493B41fD1B42f2f248d25E783c80E884161cca6","owner":"0x1111111111111111111111111111111111111111","kernelVersion":"0.3.3","entryPoint":"0x0000000071727De22E5E9d8BAf0edAc6f37da032","implementation":"0xd6CEDDe84be40893d153Be9d467CD6aD37875b28","factory":"0x2577507b78c2008Ff367261CB6285d44ba5eF2E9","validator":"0x845ADb2C711129d4f3966735eD98a9F09fC4cE57","index":"0"}',
  );
});

const fluentRecovery = createRecoveryData(25363, predictedAccount(owner), owner);
const recipient = privateKeyToAccount(generatePrivateKey()).address;

/** Serves every request of the session from memory and records it whole. */
function mockRpc(chainId: number, deployed: boolean) {
  const rpc = createRecoveryRpc({
    chainId,
    owner,
    deployed,
    balance: parseEther("1"),
    ownerBalance: parseEther("2"),
  });
  const recorded: string[] = [];
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    const body = await request.text();
    recorded.push(JSON.stringify([request.url, [...request.headers], body]).toLowerCase());
    const response = rpc.respond(JSON.parse(body));
    if (!response) throw new TypeError("Failed to fetch");
    return Response.json(response);
  });
  return { rpc, recorded };
}
/** The first raw transaction the RPC accepted. */
function firstSent(rpc: { sent: Hex[] }): Hex {
  const [raw] = rpc.sent;
  assert.ok(raw);
  return raw;
}
async function openOnEthereum() {
  const session = connectRecovery(fluentRecovery, "https://rpc.example", key, 1);
  await assert.doesNotReject(session.inspect());
  return session;
}

test("a Fluent JSON opens its account on Ethereum mainnet", async () => {
  mockRpc(1, false);
  const session = await openOnEthereum();
  assert.deepEqual(await session.inspect(), {
    deployed: false,
    balance: parseEther("1"),
    ownerBalance: parseEther("2"),
  });
});

test("a Fluent RPC is refused when Ethereum mainnet is chosen", async () => {
  mockRpc(25363, false);
  await assert.rejects(
    async () => connectRecovery(fluentRecovery, "https://rpc.example", key, 1).inspect(),
    { message: "RPC is connected to the wrong network." },
  );
});

test("no request on Ethereum mainnet carries the private key", async () => {
  const { rpc, recorded } = mockRpc(1, false);
  const session = await openOnEthereum();
  const activation = await session.prepareActivation();
  await session.wait(await activation.send());
  const transfer = await session.prepareTransfer("", recipient, "0.5");
  await session.wait(await transfer.send());
  assert.equal(rpc.sent.length, 2);
  assert.equal(recorded.length, rpc.requests.length);
  const secret = key.slice(2).toLowerCase();
  assert.deepEqual(
    recorded.filter((request) => request.includes(secret)),
    [],
  );
});

test("a confirmed transfer on Ethereum mainnet is sent exactly once", async () => {
  const { rpc } = mockRpc(1, true);
  const session = await openOnEthereum();
  const transfer = await session.prepareTransfer("", recipient, "0.5");
  const sends = () => rpc.requests.filter(({ method }) => method === "eth_sendRawTransaction");
  assert.equal(sends().length, 0);
  await session.wait(await transfer.send());
  assert.equal(sends().length, 1);
  const raw = rpc.sent[0] as Parameters<
    typeof recoverTransactionAddress
  >[0]["serializedTransaction"];
  assert.equal(parseTransaction(raw).chainId, 1);
  assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), owner);
});

for (const [form, exported] of [
  ["with 0x", key],
  ["without 0x", key.slice(2)],
] as const)
  test(`the Signer's key ${form} signs as the Signer`, async () => {
    const { rpc } = mockRpc(1, true);
    const session = connectRecovery(fluentRecovery, "https://rpc.example", exported, 1);
    const transfer = await session.prepareTransfer("", recipient, "0.5");
    await session.wait(await transfer.send());
    assert.equal(
      await recoverTransactionAddress({
        serializedTransaction: rpc.sent[0] as Parameters<
          typeof recoverTransactionAddress
        >[0]["serializedTransaction"],
      }),
      owner,
    );
  });

test("the Ethereum mainnet gas price covers twice the base fee at review", async () => {
  const { rpc } = mockRpc(1, true);
  const session = await openOnEthereum();
  const reviewedBaseFee = rpc.baseFee;
  const transfer = await session.prepareTransfer("", recipient, "0.5");
  // The price is fixed at review, so a later base fee must not lower it.
  rpc.baseFee = 1n;
  await session.wait(await transfer.send());
  const { gas, gasPrice, maxFeePerGas } = parseTransaction(firstSent(rpc));
  const maxPrice = maxFeePerGas ?? gasPrice ?? 0n;
  assert.ok(maxPrice >= reviewedBaseFee * 2n, `signed at ${maxPrice} wei`);
  assert.equal(transfer.fee, (gas ?? 0n) * maxPrice);
});

test("the Fluent gas price stays the one the RPC reports", async () => {
  const { rpc } = mockRpc(25363, true);
  const session = connectRecovery(fluentRecovery, "https://rpc.example", key);
  const transfer = await session.prepareTransfer("", recipient, "0.5");
  await session.wait(await transfer.send());
  const { type, gasPrice } = parseTransaction(firstSent(rpc));
  assert.equal(type, "legacy");
  assert.equal(gasPrice, rpc.baseFee + 1_000_000n);
});

const GWEI = 1_000_000_000n;
const overcharge = toHex(5_000n * GWEI);
const otherChain = { 1: 25363, 25363: 1 } as const;

for (const chainId of [1, 25363] as const)
  for (const [field, fill] of [
    ["chain id", { chainId: toHex(otherChain[chainId]) }],
    ["type", { type: chainId === 1 ? "0x0" : "0x2", gasPrice: toHex(GWEI) }],
    [
      "fee",
      {
        type: "0x2",
        maxFeePerGas: overcharge,
        maxPriorityFeePerGas: overcharge,
      },
    ],
    ["gas price", { type: "0x0", gasPrice: overcharge }],
    ["gas limit", { gas: toHex(9_000_000) }],
  ] as [string, Record<string, Hex>][])
    test(`the RPC cannot fill in another ${field} than reviewed on chain ${chainId}`, async () => {
      const { rpc } = mockRpc(chainId, false);
      rpc.fill = { chainId: toHex(chainId), ...fill };
      const session = connectRecovery(fluentRecovery, "https://rpc.example", key, chainId);
      // The activation and the withdrawal are both paid by the owner.
      for (const prepare of [
        () => session.prepareActivation(),
        () => session.prepareTransfer("", recipient, "0.5"),
      ]) {
        const reviewed = await prepare();
        await assert.doesNotReject(reviewed.send());
        const raw = rpc.sent.at(-1);
        assert.ok(raw);
        const signed = parseTransaction(raw);
        assert.equal(signed.chainId, chainId);
        assert.equal(signed.type, chainId === 1 ? "eip1559" : "legacy");
        assert.equal((signed.gas ?? 0n) * maxPrice(raw), reviewed.fee);
        assert.equal(signed.value ?? 0n, 0n);
      }
      assert.equal(rpc.sent.length, 2);
    });

test("withdrawals reviewed while one is unconfirmed share its nonce", async () => {
  const { rpc } = mockRpc(1, true);
  rpc.nonce = 7;
  rpc.mining = false;
  rpc.loseSendResponse = true;
  const session = await openOnEthereum();
  const first = await session.prepareTransfer("", recipient, "0.5");
  await first.send().catch(() => undefined);
  // A higher price, or the node would refuse to replace the first one.
  rpc.baseFee *= 2n;
  const second = await session.prepareTransfer("", recipient, "0.4");
  await second.send().catch(() => undefined);
  // The page opened again knows nothing of the first two.
  rpc.baseFee *= 2n;
  const third = await (await openOnEthereum()).prepareTransfer("", recipient, "0.3");
  await third.send().catch(() => undefined);
  assert.deepEqual(rpc.sent.map(nonceOf), [7, 7, 7]);
  rpc.mine();
  assert.equal(rpc.mined.length, 1);
});

test("a withdrawal keeps its nonce when the earlier one confirms after review", async () => {
  const { rpc } = mockRpc(1, true);
  rpc.nonce = 7;
  rpc.mining = false;
  const session = await openOnEthereum();
  const first = await session.prepareTransfer("", recipient, "0.5");
  await first.send();
  const second = await session.prepareTransfer("", recipient, "0.4");
  rpc.mine();
  await assert.rejects(second.send());
  rpc.mine();
  assert.equal(rpc.mined.length, 1);
});

test("Ethereum mainnet withdrawals are sent up to the reviewed price, not above", async () => {
  const { rpc } = mockRpc(1, true);
  const session = await openOnEthereum();
  const reviewedBaseFee = rpc.baseFee;
  const refused = await session.prepareTransfer("", recipient, "0.5");
  // The RPC estimates 100,000 gas and the review adds a fifth.
  const cap = refused.fee / 120_000n;
  assert.ok(cap >= reviewedBaseFee * 2n);
  rpc.baseFee = cap + 1n;
  await assert.rejects(refused.send(), /review the transaction again/i);
  assert.deepEqual(
    rpc.requests.filter(({ method }) => method === "eth_sendRawTransaction"),
    [],
  );
  rpc.baseFee = reviewedBaseFee;
  const accepted = await session.prepareTransfer("", recipient, "0.5");
  rpc.baseFee = cap;
  await accepted.send();
  assert.equal(maxPrice(firstSent(rpc)), cap);
});
