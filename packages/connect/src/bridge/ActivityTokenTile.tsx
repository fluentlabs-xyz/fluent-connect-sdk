import { Icon, type IconName } from "../components/Icon";
import { VISUAL_BY_DEFAULT_SYMBOL } from "../components/tokenVisuals";
import type { BridgeHistoryRow } from "./historyRows";

/** The chain a transfer left from, as a glyph on a tile; callers size the glyph. */
export const CHAIN_BADGE: Record<
  BridgeHistoryRow["direction"],
  { icon: IconName; iconClassName: string; bgClassName: string }
> = {
  l1_to_l2: { icon: "eth", iconClassName: "text-white", bgClassName: "bg-[#627EEA]" },
  l2_to_l1: { icon: "fluent", iconClassName: "text-foreground", bgClassName: "bg-muted" },
};

/**
 * The badge's ring cuts it out of whatever the tile sits on. A list is `bg-white/5` over the
 * widget background and a hovered row `bg-white/10`, so the ring mixes the same tint into the
 * background instead of guessing a grey.
 */
const RING_BY_SURFACE = {
  page: "ring-background",
  row: "ring-[color-mix(in_oklab,var(--color-white)_5%,var(--background))] group-hover:ring-[color-mix(in_oklab,var(--color-white)_10%,var(--background))]",
} as const;

/**
 * A token on a round tile, badged with the chain the row happened on. The
 * glyphs are the token list's, so ETH here is ETH there, and they are found by
 * symbol. A bridge row knows whether its symbol is a listed token's or a stranger
 * contract's own claim (`BridgeHistoryRow.unverified`) and passes `unverified`
 * for the second, which draws the symbol's first letter in place of a glyph. A
 * row of the account's history on Fluent passes its symbol alone.
 *
 * `badge` is keyed like a transfer direction: `l1_to_l2` is Ethereum,
 * `l2_to_l1` is Fluent — the chain a row left from, or simply lives on.
 *
 * `surface` is what the tile sits on: a `row` in a list (inside a `group`
 * button, so the ring tracks its hover) or the plain `page` of a detail view.
 */
export function ActivityTokenTile({
  tokenSymbol,
  unverified = false,
  badge: badgeKey,
  surface = "page",
  className = "size-10",
}: {
  tokenSymbol?: string;
  unverified?: boolean;
  badge: BridgeHistoryRow["direction"];
  surface?: keyof typeof RING_BY_SURFACE;
  className?: string;
}) {
  const visual = tokenSymbol && !unverified ? VISUAL_BY_DEFAULT_SYMBOL[tokenSymbol] : undefined;

  return (
    <span
      className={`relative flex shrink-0 items-center justify-center rounded-full ${visual?.bgClassName ?? "bg-foreground/10"} ${className}`}
    >
      {visual ? (
        <Icon name={visual.icon} className={visual.iconClassName} />
      ) : (
        <span className="text-lg font-medium">{tokenSymbol?.slice(0, 1) ?? "?"}</span>
      )}
      <ChainBadge chain={badgeKey} surface={surface} />
    </span>
  );
}

/**
 * The chain glyph in the bottom-right corner of a round token tile, ringed out of what the
 * tile sits on. The tile must be `relative` and must not clip it: a badge inside an
 * `overflow-hidden` tile loses the half that hangs over the edge.
 */
export function ChainBadge({
  chain,
  surface = "page",
}: {
  chain: BridgeHistoryRow["direction"];
  surface?: keyof typeof RING_BY_SURFACE;
}) {
  const badge = CHAIN_BADGE[chain];
  return (
    <span
      className={`absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full ring-4 ${RING_BY_SURFACE[surface]} ${badge.bgClassName}`}
    >
      <Icon name={badge.icon} className={`size-2.5 ${badge.iconClassName}`} />
    </span>
  );
}
