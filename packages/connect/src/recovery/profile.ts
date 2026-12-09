import {
  concatHex,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  isAddress,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
} from "viem";

// Matches @fluent.xyz/connect 0.6.4: Kernel 3.3, ECDSA sudo, index 0.
export const PROFILE = {
  kernelVersion: "0.3.3",
  entryPoint: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  implementation: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
  factory: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
  validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
  initCodeHash: "0xc452397f1e7518f8cea0566ac057e243bb1643f6298aba8eec8cdee78ee3b3dd",
  index: "0",
} as const;

export const NETWORKS = {
  1: {
    name: "Ethereum Mainnet",
    rpc: "https://ethereum-rpc.publicnode.com",
    explorer: "https://etherscan.io",
  },
  20994: {
    name: "Fluent Testnet",
    rpc: "https://rpc.testnet.fluent.xyz",
    explorer: "https://testnet.fluentscan.xyz",
  },
  25363: {
    name: "Fluent Mainnet",
    rpc: "https://rpc.fluent.xyz",
    explorer: "https://fluentscan.xyz",
  },
} as const;

/** A network the account can be opened on: its address is the same on each. */
export type RecoveryChainId = keyof typeof NETWORKS;

export type RecoveryData = {
  format: "fluent-aa-recovery";
  version: 1;
  /** The Fluent network the file was exported from. */
  chainId: Exclude<RecoveryChainId, 1>;
  account: Address;
  owner: Address;
  kernelVersion: typeof PROFILE.kernelVersion;
  entryPoint: Address;
  implementation: Address;
  factory: Address;
  validator: Address;
  index: "0";
};

/** The input an error is about, for showing it under that input. */
export type RecoveryField = "data" | "rpc" | "key" | "token" | "recipient" | "amount";

export class RecoveryError extends Error {
  field?: RecoveryField;

  constructor(message: string, field?: RecoveryField) {
    super(message);
    this.field = field;
  }
}

export const kernelAbi = parseAbi([
  "function initialize(bytes21 root, address hook, bytes validatorData, bytes hookData, bytes[] initConfig)",
  "function execute(bytes32 mode, bytes executionCalldata) payable",
  "function rootValidator() view returns (bytes21)",
  "function entrypoint() view returns (address)",
]);

export const rootValidator = concatHex(["0x01", PROFILE.validator]);

export function initialization(owner: Address) {
  return encodeFunctionData({
    abi: kernelAbi,
    functionName: "initialize",
    args: [rootValidator, zeroAddress, owner, "0x", []],
  });
}

export function predictedAccount(owner: Address) {
  return getContractAddress({
    opcode: "CREATE2",
    from: PROFILE.factory,
    bytecodeHash: PROFILE.initCodeHash,
    salt: keccak256(concatHex([initialization(owner), toHex(0n, { size: 32 })])),
  });
}

export function createRecoveryData(chainId: number, account: string, owner: string): RecoveryData {
  if (chainId !== 20994 && chainId !== 25363) throw new RecoveryError("Unsupported network.");
  if (!isAddress(account) || !isAddress(owner))
    throw new RecoveryError("Invalid Fluent ID or Signer address.");
  if (account.toLowerCase() === owner.toLowerCase())
    throw new RecoveryError("The Fluent ID and its Signer must be different.");
  return {
    format: "fluent-aa-recovery",
    version: 1,
    chainId,
    account: getAddress(account),
    owner: getAddress(owner),
    kernelVersion: PROFILE.kernelVersion,
    entryPoint: PROFILE.entryPoint,
    implementation: PROFILE.implementation,
    factory: PROFILE.factory,
    validator: PROFILE.validator,
    index: PROFILE.index,
  };
}

export function parseRecoveryData(text: string): RecoveryData {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new RecoveryError("The Recovery data is not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RecoveryError("Invalid Recovery data.");
  const record = value as Record<string, unknown>;
  if (
    record.format !== "fluent-aa-recovery" ||
    record.version !== 1 ||
    typeof record.chainId !== "number" ||
    typeof record.account !== "string" ||
    typeof record.owner !== "string"
  )
    throw new RecoveryError("Unsupported Recovery data.");
  const recovery = createRecoveryData(record.chainId, record.account, record.owner);
  if (
    Object.keys(record).length !== Object.keys(recovery).length ||
    Object.entries(recovery).some(([key, expected]) => {
      const actual = record[key];
      return typeof expected === "string" && expected.startsWith("0x")
        ? typeof actual !== "string" || actual.toLowerCase() !== expected.toLowerCase()
        : actual !== expected;
    })
  )
    throw new RecoveryError("Unsupported account configuration in the Recovery data.");
  return recovery;
}
