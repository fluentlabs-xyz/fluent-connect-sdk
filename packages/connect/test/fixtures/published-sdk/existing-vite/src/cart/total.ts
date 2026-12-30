export type Line = { name: string; cents: number; quantity: number };

/** Returns the total of `lines` in cents. */
export function totalCents(lines: readonly Line[]): number {
  return lines.reduce((sum, line) => sum + line.cents * line.quantity, 0);
}

/** Formats `cents` as US dollars, for example `$12.50`. */
export function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
