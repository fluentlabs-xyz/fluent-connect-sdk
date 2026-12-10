/** Shortens a `0x` address to its first six and last four characters. */
export function formatAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}
