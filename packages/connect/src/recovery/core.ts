import {
  concatHex,
  createPublicClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  isAddress,
  keccak256,
  parseAbi,
  parseUnits,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  initialization,
  kernelAbi,
  NETWORKS,
  parseRecoveryData,
  predictedAccount,
  PROFILE,
  RecoveryError,
  rootValidator,
  type RecoveryData,
  type RecoveryChainId,
} from "./profile";

const implementationSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const factoryAbi = parseAbi([
  "function implementation() view returns (address)",
  "function createAccount(bytes data, bytes32 salt) payable returns (address)",
]);
const validatorAbi = parseAbi([
  "function ecdsaValidatorStorage(address account) view returns (address owner)",
]);
const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type RecoveryAsset = {
  address: Address | null;
  symbol: string;
  decimals: number;
  balance: bigint;
};

export function connectRecovery(
  recoveryData: RecoveryData,
  rpcUrl: string,
  privateKey: string,
  chainId: RecoveryChainId = recoveryData.chainId,
) {
  const recovery = parseRecoveryData(JSON.stringify(recoveryData));
  let url: URL;
  try {
    url = new URL(rpcUrl);
  } catch {
    throw new RecoveryError("Enter a valid RPC URL.", "rpc");
  }
  if (!["https:", "http:"].includes(url.protocol))
    throw new RecoveryError("RPC must use HTTPS or HTTP.", "rpc");
  // The export shows the key without 0x.
  const digits = privateKey.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(digits))
    throw new RecoveryError(
      "Enter the exported private key (64 hex digits, with or without 0x).",
      "key",
    );
  let signer: ReturnType<typeof privateKeyToAccount>;
  try {
    signer = privateKeyToAccount(`0x${digits}`);
  } catch {
    throw new RecoveryError("Invalid private key.", "key");
  }
  if (!sameAddress(signer.address, recovery.owner))
    throw new RecoveryError("This key does not match the Signer in the Recovery data.", "key");

  const chain = defineChain({
    id: chainId,
    name: NETWORKS[chainId].name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [url.href] } },
    // Used on Ethereum only, see prepare().
    fees: { baseFeeMultiplier: 2 },
  });
  const client = createPublicClient({
    chain,
    transport: http(url.href, { retryCount: 0, timeout: 20_000 }),
  });

  async function inspect() {
    if ((await client.getChainId()) !== chainId)
      throw new RecoveryError("RPC is connected to the wrong network.", "rpc");
    const code = await client.getCode({ address: recovery.account });
    const deployed = !!code && code !== "0x";
    if (!deployed) {
      if (!sameAddress(predictedAccount(recovery.owner), recovery.account))
        throw new RecoveryError(
          "The undeployed Fluent ID's address does not match this Signer and configuration.",
        );
      const implementation = await client.readContract({
        address: PROFILE.factory,
        abi: factoryAbi,
        functionName: "implementation",
      });
      if (!sameAddress(implementation, PROFILE.implementation))
        throw new RecoveryError("Unsupported factory implementation.");
    } else {
      const [implementation, root, owner, entryPoint] = await Promise.all([
        client.getStorageAt({
          address: recovery.account,
          slot: implementationSlot,
        }),
        client.readContract({
          address: recovery.account,
          abi: kernelAbi,
          functionName: "rootValidator",
        }),
        client.readContract({
          address: PROFILE.validator,
          abi: validatorAbi,
          functionName: "ecdsaValidatorStorage",
          args: [recovery.account],
        }),
        client.readContract({
          address: recovery.account,
          abi: kernelAbi,
          functionName: "entrypoint",
        }),
      ]);
      if (!implementation || !sameAddress(`0x${implementation.slice(-40)}`, PROFILE.implementation))
        throw new RecoveryError(
          "This account uses a different Kernel implementation. Recovery is stopped.",
        );
      if (!sameAddress(root, rootValidator) || !sameAddress(owner, signer.address))
        throw new RecoveryError("This key is no longer the Fluent ID's Signer.", "key");
      if (!sameAddress(entryPoint, PROFILE.entryPoint))
        throw new RecoveryError("Unsupported EntryPoint.");
    }
    const [balance, ownerBalance] = await Promise.all([
      client.getBalance({ address: recovery.account }),
      client.getBalance({ address: signer.address }),
    ]);
    return { deployed, balance, ownerBalance };
  }

  async function readAsset(token: string): Promise<RecoveryAsset> {
    if (!token.trim()) {
      return {
        address: null,
        symbol: "ETH",
        decimals: 18,
        balance: await client.getBalance({ address: recovery.account }),
      };
    }
    if (
      !isAddress(token) ||
      sameAddress(token, zeroAddress) ||
      sameAddress(token, recovery.account)
    )
      throw new RecoveryError("Enter an ERC-20 contract address.", "token");
    const address = getAddress(token);
    const [balance, decimals, symbol] = await Promise.all([
      client.readContract({
        address,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [recovery.account],
      }),
      client.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
      client.readContract({ address, abi: erc20Abi, functionName: "symbol" }).catch(() => "ERC-20"),
    ]);
    return { address, balance, decimals, symbol };
  }

  async function prepare(
    request: { to: Address; data: Hex },
    summary: string,
    validate: () => Promise<void>,
  ) {
    // The confirmed count, so this transaction takes the place of an unconfirmed
    // one instead of following it. Read before the state it is reviewed against.
    const nonce = await client.getTransactionCount({
      address: signer.address,
      blockTag: "latest",
    });
    await validate();
    const gas = ((await client.estimateGas({ ...request, account: signer.address })) * 120n) / 100n;
    // Ethereum's base fee changes every block, so the maximum leaves room for it
    // to double before the transaction is confirmed. Fluent's gas price is steady.
    const price =
      chainId === 1
        ? { type: "eip1559" as const, ...(await client.estimateFeesPerGas()) }
        : { type: "legacy" as const, gasPrice: await client.getGasPrice() };
    const fee = gas * (price.type === "eip1559" ? price.maxFeePerGas : price.gasPrice);
    if ((await client.getBalance({ address: signer.address })) < fee)
      throw new RecoveryError(
        `Send ETH to the Signer's address ${signer.address} for gas. This operation needs up to ${formatUnits(fee, 18)} ETH.`,
      );
    let submitted = false;
    return {
      summary,
      fee,
      /** `onSigned` gets the hash before the RPC, whose answer can be lost. */
      async send(onSigned?: (hash: Hex) => void) {
        if (submitted)
          throw new RecoveryError(
            "This transaction has already been submitted. Refresh before trying again.",
          );
        submitted = true;
        await validate();
        await client.call({ ...request, account: signer.address });
        if ((await client.getBalance({ address: signer.address })) < fee)
          throw new RecoveryError("The Signer's address no longer has enough ETH for gas.");
        if (price.type === "eip1559") {
          const { baseFeePerGas } = await client.getBlock();
          if ((baseFeePerGas ?? 0n) > price.maxFeePerGas)
            throw new RecoveryError(
              "The network fee is now above the reviewed maximum. Review the transaction again.",
            );
        }
        // Signed locally and in full: a wallet client would let the RPC fill in
        // the chain, the type and the fees.
        const serializedTransaction = await signer.signTransaction({
          ...request,
          ...price,
          chainId,
          nonce,
          gas,
          value: 0n,
        });
        const hash = keccak256(serializedTransaction);
        onSigned?.(hash);
        await client.sendRawTransaction({ serializedTransaction });
        return hash;
      },
    };
  }

  async function prepareActivation() {
    const state = await inspect();
    if (state.deployed) throw new RecoveryError("The Fluent ID is already active.");
    return prepare(
      {
        to: PROFILE.factory,
        data: encodeFunctionData({
          abi: factoryAbi,
          functionName: "createAccount",
          args: [initialization(recovery.owner), toHex(0n, { size: 32 })],
        }),
      },
      `Activate existing Fluent ID ${recovery.account}. No assets will be transferred.`,
      async () => {
        await inspect();
      },
    );
  }

  async function prepareTransfer(token: string, recipient: string, amount: string) {
    const state = await inspect();
    if (!state.deployed) throw new RecoveryError("Activate the Fluent ID first.");
    if (
      !isAddress(recipient) ||
      sameAddress(recipient, zeroAddress) ||
      sameAddress(recipient, recovery.account)
    )
      throw new RecoveryError(
        "Enter a recipient different from the Fluent ID and the zero address.",
        "recipient",
      );
    const to = getAddress(recipient);
    const asset = await readAsset(token);
    if (asset.address && sameAddress(asset.address, to))
      throw new RecoveryError("The recipient cannot be the token contract.", "recipient");
    if (
      !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount) ||
      (amount.split(".")[1]?.length ?? 0) > asset.decimals
    )
      throw new RecoveryError(
        "Enter an exact positive amount within the token's decimal precision.",
        "amount",
      );
    const value = parseUnits(amount, asset.decimals);
    if (value <= 0n || value > asset.balance)
      throw new RecoveryError("The amount exceeds the Fluent ID's balance or is zero.", "amount");
    const tokenCall = asset.address
      ? encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [to, value],
        })
      : "0x";
    const validate = async () => {
      await inspect();
      if (value > (await readAsset(token)).balance)
        throw new RecoveryError("The Fluent ID's balance changed. Review the transfer again.");
      if (asset.address) {
        const result = await client.call({
          account: recovery.account,
          to: asset.address,
          data: tokenCall,
        });
        if (result.data && result.data !== "0x" && BigInt(result.data) !== 1n)
          throw new RecoveryError("The token refuses this transfer.");
      }
    };
    const execution = concatHex([
      asset.address ?? to,
      toHex(asset.address ? 0n : value, { size: 32 }),
      tokenCall,
    ]);
    return prepare(
      {
        to: recovery.account,
        data: encodeFunctionData({
          abi: kernelAbi,
          functionName: "execute",
          args: [toHex(0n, { size: 32 }), execution],
        }),
      },
      `Transfer ${formatUnits(value, asset.decimals)} ${asset.symbol} from Fluent ID ${recovery.account} to ${to}.${asset.address ? `\nToken contract: ${asset.address}` : ""}`,
      validate,
    );
  }

  /** Returns the confirmed hash: another one if that took this one's nonce. */
  async function wait(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 120_000,
    });
    if (receipt.status !== "success")
      throw new RecoveryError("The transaction reverted. Check its receipt before retrying.");
    return receipt.transactionHash;
  }

  return { inspect, readAsset, prepareActivation, prepareTransfer, wait };
}

export type RecoverySession = ReturnType<typeof connectRecovery>;
