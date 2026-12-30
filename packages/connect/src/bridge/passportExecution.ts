import { encodeCallDataEpV07 } from "@zerodev/sdk";
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddress,
  isAddressEqual,
  isHex,
  maxUint256,
  padHex,
  parseAbi,
  verifyMessage,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { entryPoint07Address, getUserOperationHash } from "viem/account-abstraction";
import { z } from "zod";

import { simulationSafe, verifyPassportSafe } from "../core/passportSafe";
import { kernelAbi, predictedAccount, PROFILE, rootValidator } from "../recovery/profile";
import { encodeBatchCall } from "../widget/batchOperation";
import { readFluentSignerChainCheck, type FluentZeroDevKernel } from "../widget/zerodevSession";
import { RequoteRequired } from "./passportSubsidy";
import { getFluentBridgeRoute } from "./route";
import { getBridgeToken } from "./tokens";
import { buildFluentWithdrawalCalls, readCanonicalWithdrawalFee } from "./withdrawal";

const weth = getAddress("0x927c469e58daab257ea60b2d8c37bedd2a203a54");
const route = getFluentBridgeRoute("testnet");
const token = getBridgeToken("testnet", "ETH");

const id = z.string().regex(/\S/);
const count = z.number().int().safe().nonnegative();
const future = z
  .string()
  .datetime()
  .refine((value) => Date.parse(value) > Date.now());
const address = z
  .string()
  .refine((value) => isAddress(value, { strict: false }))
  .transform((value) => getAddress(value));
export const hash = z.string().refine((value): value is Hash => /^0x[0-9a-fA-F]{64}$/.test(value));
export const atomic = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,77})$/)
  .transform((value) => BigInt(value))
  .pipe(z.bigint().max(maxUint256));
const terms = z.object({
  mode: z.literal("execution"),
  eligible: z.literal(true),
  quote_id: id,
  policy_version: count,
  config_version: count,
  expires_at: future,
  remaining: count,
  resets_at: future,
  fee_atomic: atomic,
  covered_atomic: atomic,
  user_fee_atomic: atomic,
  expected_output_atomic: atomic,
  // The outer caller pays gas. No user gas debit is authorized.
  user_gas_atomic: atomic.default("0").pipe(z.literal(0n)),
});

export type ExecutionQuote = z.infer<typeof terms>;
export type WithdrawalIntent = { sender: Address; recipient: Address; amount: bigint; fee: bigint };

export function executionBody({ sender, recipient, amount, fee }: WithdrawalIntent) {
  return {
    direction: "withdrawal",
    route: "canonical",
    source_chain_id: 20994,
    destination_chain_id: 11155111,
    asset: "native",
    fee_asset: "native",
    sender,
    recipient,
    amount_atomic: amount.toString(),
    fee_atomic: fee.toString(),
  };
}

export function readExecutionQuote(response: unknown, intent: WithdrawalIntent) {
  const quote = terms.parse(response);
  if (
    !quote.remaining ||
    !quote.covered_atomic ||
    quote.fee_atomic !== intent.fee ||
    quote.covered_atomic + quote.user_fee_atomic !== intent.fee ||
    quote.expected_output_atomic !== intent.amount ||
    intent.amount + intent.fee > maxUint256
  )
    throw new RequoteRequired();
  return quote;
}

const quantity = z
  .string()
  .regex(/^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/)
  .transform((value) => BigInt(value));
const gas = (ceiling: bigint) => quantity.pipe(z.bigint().positive().max(ceiling));
const prepared = terms.extend({
  authorization_id: id,
  operation_id: id,
  entry_point: address,
  sponsor_address: address,
  weth_address: address,
  gateway_address: address,
  user_op_hash: hash,
  chain_id: z.literal(20994).optional(),
  source_chain_id: z.literal(20994).optional(),
  destination_chain_id: z.literal(11155111).optional(),
  recipient: address.optional(),
  sender: address.optional(),
  amount_atomic: atomic.optional(),
  // Reject extensions, including factory, paymaster, authorization and signature fields.
  user_operation: z
    .object({
      sender: address,
      nonce: quantity,
      callData: z.string().refine((value): value is Hex => /^0x[0-9a-fA-F]+$/.test(value)),
      callGasLimit: gas(2500000n),
      verificationGasLimit: gas(900000n),
      preVerificationGas: gas(65000n),
      maxFeePerGas: z.literal("0x0").transform(() => 0n),
      maxPriorityFeePerGas: z.literal("0x0").transform(() => 0n),
    })
    .strict(),
});

const accountAbi = parseAbi([
  "function ecdsaValidatorStorage(address account) view returns (address owner)",
  "function validationConfig(bytes21 vId) view returns (uint32 nonce, address hook)",
]);

async function verifyAccount(
  { account, publicClient: client }: FluentZeroDevKernel,
  sender: Address,
  nonce: bigint,
) {
  // Only the two-byte custom key varies between the service's sudo nonce lanes.
  const key = (nonce >> 64n) & 0xffffn;
  const plugins = account.kernelPluginManager;
  if (
    nonce >> 80n !== BigInt(PROFILE.validator) ||
    account.kernelVersion !== PROFILE.kernelVersion ||
    account.entryPoint.version !== "0.7" ||
    !isAddressEqual(account.entryPoint.address, entryPoint07Address) ||
    plugins.activeValidatorMode !== "sudo" ||
    plugins.hook ||
    !plugins.sudoValidator ||
    plugins.getIdentifier().toLowerCase() !== rootValidator.toLowerCase()
  ) {
    throw new Error("Unsupported Fluent ID");
  }
  const [chain, implementation, root, entryPoint, owner, signer, [, hook], currentNonce] =
    await Promise.all([
      client.getChainId(),
      client.getStorageAt({
        address: sender,
        slot: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
      }),
      client.readContract({ address: sender, abi: kernelAbi, functionName: "rootValidator" }),
      client.readContract({ address: sender, abi: kernelAbi, functionName: "entrypoint" }),
      client.readContract({
        address: PROFILE.validator,
        abi: accountAbi,
        functionName: "ecdsaValidatorStorage",
        args: [sender],
      }),
      plugins.sudoValidator.getEnableData(),
      client.readContract({
        address: sender,
        abi: accountAbi,
        functionName: "validationConfig",
        args: [rootValidator],
      }),
      account.getNonce({ key }),
    ]);
  if (
    chain !== 20994 ||
    implementation?.toLowerCase() !== padHex(PROFILE.implementation).toLowerCase() ||
    root.toLowerCase() !== rootValidator.toLowerCase() ||
    !isAddressEqual(entryPoint, entryPoint07Address) ||
    !isAddressEqual(owner, signer) ||
    !isAddressEqual(predictedAccount(owner), sender) ||
    (hook !== zeroAddress && BigInt(hook) !== 1n) ||
    nonce !== currentNonce
  )
    throw new Error("Unsupported Fluent ID");
  return owner;
}

export class InsufficientBalance extends Error {}

export function passportWithdrawalSigner(
  kernel: FluentZeroDevKernel,
  sender: Address,
  testnetSafe?: Address,
) {
  if (
    !route?.withdrawal ||
    kernel.chain.id !== 20994 ||
    kernel.signerMode !== "prompt" ||
    kernel.signerSource !== "privy" ||
    !isAddressEqual(kernel.smartAccountAddress, sender) ||
    !isAddressEqual(kernel.account.address, sender)
  )
    return;
  const sponsor = testnetSafe ?? simulationSafe;
  const trustedRoute = route;
  const { nativeGateway: gateway, bridge } = route.withdrawal;
  const readFee = () => readCanonicalWithdrawalFee(kernel.publicClient, bridge);
  return {
    readFee,
    async sign(
      intent: WithdrawalIntent,
      quote: ExecutionQuote,
      operationId: string,
      response: unknown,
      current: () => boolean,
    ) {
      const confirmed = prepared.parse(response);
      const op = confirmed.user_operation;
      if (
        confirmed.operation_id !== operationId ||
        !isAddressEqual(sender, intent.sender) ||
        !isAddressEqual(op.sender, sender) ||
        (confirmed.sender && !isAddressEqual(confirmed.sender, sender)) ||
        (confirmed.recipient && !isAddressEqual(confirmed.recipient, intent.recipient)) ||
        (confirmed.amount_atomic !== undefined && confirmed.amount_atomic !== intent.amount) ||
        !isAddressEqual(confirmed.entry_point, entryPoint07Address) ||
        !isAddressEqual(confirmed.gateway_address, gateway) ||
        !isAddressEqual(confirmed.weth_address, weth) ||
        !isAddressEqual(confirmed.sponsor_address, sponsor) ||
        terms.keyof().options.some((key) => confirmed[key] !== quote[key])
      )
        throw new RequoteRequired();

      const contribution = quote.covered_atomic;
      // Compare the entire canonical reverting batch, including mode and padding. Decoding just
      // the gateway call would also accept extra calls or approval of a different spender.
      const callData = await encodeCallDataEpV07([
        {
          to: weth,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "transferFrom",
            args: [sponsor, sender, contribution],
          }),
        },
        {
          to: weth,
          data: encodeFunctionData({
            abi: parseAbi(["function withdraw(uint256)"]),
            functionName: "withdraw",
            args: [contribution],
          }),
        },
        ...buildFluentWithdrawalCalls({ route: trustedRoute, token, ...intent }).map(
          encodeBatchCall,
        ),
      ]);
      const userOperation = { ...op, signature: "0x" as const };
      const user_op_hash = getUserOperationHash({
        chainId: 20994,
        entryPointAddress: entryPoint07Address,
        entryPointVersion: "0.7",
        userOperation,
      });
      if (
        op.callData.toLowerCase() !== callData.toLowerCase() ||
        user_op_hash !== confirmed.user_op_hash.toLowerCase()
      )
        throw new Error("Invalid operation");
      const [owner] = await Promise.all([
        verifyAccount(kernel, sender, op.nonce),
        testnetSafe && verifyPassportSafe(kernel.publicClient, testnetSafe),
      ]);
      if (!current()) throw new RequoteRequired();
      await readFluentSignerChainCheck(kernel.account)?.();
      const [fee, balance] = await Promise.all([
        readFee(),
        kernel.publicClient.getBalance({ address: sender }),
      ]);
      if (balance < intent.amount + quote.user_fee_atomic + quote.user_gas_atomic)
        throw new InsufficientBalance();
      if (
        !current() ||
        !isAddressEqual(kernel.account.address, sender) ||
        fee !== intent.fee ||
        Date.parse(quote.expires_at) <= Date.now()
      )
        throw new RequoteRequired();
      const signature: unknown = await kernel.account.signUserOperation(userOperation);
      if (
        !isHex(signature) ||
        !/^0x[\da-fA-F]{130}$/.test(signature) ||
        (testnetSafe &&
          !(await verifyMessage({ address: owner, message: { raw: user_op_hash }, signature })))
      )
        throw new Error("Invalid signature");
      return {
        authorization_id: confirmed.authorization_id,
        operation_id: operationId,
        user_op_hash,
        signature,
      };
    },
  };
}

export type PassportWithdrawalSigner = ReturnType<typeof passportWithdrawalSigner>;
