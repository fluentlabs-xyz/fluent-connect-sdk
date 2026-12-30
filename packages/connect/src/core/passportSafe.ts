import {
  isAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type createPublicClient,
} from "viem";

export const simulationSafe = "0x3333333333333333333333333333333333333333";
const singleton = "0x41675C099F32341bf84BFc5382aF534df5C7461a";
const excluded = [
  zeroAddress,
  simulationSafe,
  singleton,
  "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762", // SafeL2
  "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67", // SafeProxyFactory
] as const;

export function isPassportTestnetSafe(value: unknown): value is Address {
  return (
    typeof value === "string" &&
    isAddress(value) &&
    !excluded.some((address) => isAddressEqual(value, address))
  );
}

// Runtime hashes of SafeProxy and Safe from @safe-global/safe-contracts 1.4.1.
// A contract that merely answers masterCopy() can still execute arbitrary code.
const proxyHash = "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c";
const singletonHash = "0x1fe2df852ba3299d6534ef416eefa406e56ced995bca886ab7a553e6d0c5e1c4";
const abi = parseAbi([
  "function masterCopy() view returns (address)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
]);

export async function verifyPassportSafe(
  client: ReturnType<typeof createPublicClient>,
  address: Address,
) {
  const [proxyCode, singletonCode, implementation, threshold, owners] = await Promise.all([
    client.getCode({ address }),
    client.getCode({ address: singleton }),
    client.readContract({ address, abi, functionName: "masterCopy" }),
    client.readContract({ address, abi, functionName: "getThreshold" }),
    client.readContract({ address, abi, functionName: "getOwners" }),
  ]);
  if (
    !proxyCode ||
    keccak256(proxyCode) !== proxyHash ||
    !singletonCode ||
    keccak256(singletonCode) !== singletonHash ||
    !isAddressEqual(implementation, singleton) ||
    threshold < 1n ||
    threshold > BigInt(owners.length) ||
    new Set(owners).size !== owners.length ||
    owners.some((owner) => BigInt(owner) <= 1n || isAddressEqual(owner, address))
  )
    throw new Error("Unsupported Passport Safe");
}
