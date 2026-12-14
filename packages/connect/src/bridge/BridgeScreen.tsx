import { useContext, useMemo, useState } from "react";
import { WagmiContext } from "wagmi";
import type { Address } from "viem";

import type { FluentAnalyticsTrack } from "../core/analytics";
import { resolveFluentWidgetConfig, type FluentWidgetConfig } from "../core/config";
import { buildFluentBridgeUrl } from "../utils";
import type { FluentDepositSwap } from "../widget/hooks/useFluentDepositSwap";
import type { FluentSwap } from "../widget/hooks/useFluentSwap";
import type { FluentWithdrawal } from "../widget/hooks/useFluentWithdrawal";
import { BridgeForm } from "./BridgeForm";
import { BridgeSwapForm } from "./BridgeSwapForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { BridgeWithdrawForm } from "./BridgeWithdrawForm";
import type { SentBridgeDeposit } from "./historyRows";
import { getFluentBridgeRoute } from "./route";

type BridgeDirection = "deposit" | "withdraw" | "swap";

const DIRECTION_LABELS: Record<BridgeDirection, string> = {
  deposit: "Deposit",
  withdraw: "Withdraw",
  swap: "Swap",
};

/**
 * The Bridge page's switch between the forms it offers, drawn above whichever is on screen: a
 * Deposit, a Withdrawal and a Fluent swap.
 */
function DirectionSwitch({
  value,
  directions,
  onChange,
}: {
  value: BridgeDirection;
  /** The forms offered, in the order they are drawn. */
  directions: readonly BridgeDirection[];
  onChange: (next: BridgeDirection) => void;
}) {
  return (
    <fieldset
      aria-label="Bridge direction"
      className={`m-0 grid min-w-auto gap-1 rounded-xl border-0 bg-foreground/5 p-1 ${
        directions.length === 3 ? "grid-cols-3" : "grid-cols-2"
      }`}
    >
      {directions.map((direction) => (
        <button
          key={direction}
          type="button"
          aria-pressed={direction === value}
          className={`h-8 rounded-lg text-sm font-medium transition-colors ${
            direction === value
              ? "bg-foreground/10 text-foreground"
              : "text-foreground/60 hover:text-foreground"
          }`}
          onClick={() => onChange(direction)}
        >
          {DIRECTION_LABELS[direction]}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * The whole Bridge page: its own wallet picker, the Deposit form, the Withdrawal form and the
 * Swap form where each is offered, and the way out to the Portal. Transfer history is not here — the wallet
 * menu's Activity panel lists it (`WalletMenuActivity`).
 *
 * Nothing here reaches into the wallet menu, and the wallet menu holds no bridge
 * state — the drawer picks between the two by tab, so the bridge can grow (or be
 * ripped out) without touching balances, tokens or reputation. The wallet
 * connection itself is the widget's, because a page cannot own an injected
 * wallet the rest of the page also sees; see `BridgeWalletPicker`.
 */
export function BridgeScreen({
  config,
  recipient,
  onSignIn,
  track,
  depositSwap,
  withdrawal,
  swap,
  onDepositSent,
  onTokenArrived,
  onGoHome,
}: {
  config: FluentWidgetConfig;
  /** The Fluent ID the Deposit is credited to; without one it goes to the wallet that signs it. */
  recipient?: Address;
  /** Starts a login to a Fluent ID, offered to a wallet whose own address is not credited. */
  onSignIn?: () => void;
  track: FluentAnalyticsTrack;
  /**
   * A Two-step deposit from its bridge signature on, held above the drawer
   * because every other page, and the Review its swap opens, replaces this one.
   * Without it the form offers the bridge alone.
   */
  depositSwap?: FluentDepositSwap;
  /**
   * A Withdrawal from its press on, held above the drawer because its Review replaces this
   * page. Without it the page offers the Deposit alone.
   */
  withdrawal?: FluentWithdrawal;
  /**
   * A Fluent swap from its press on, held above the drawer because its Review replaces this
   * page. Without it, or where it is not `available`, the page offers no Swap form.
   */
  swap?: FluentSwap;
  /** Told of every Deposit signed here that no Two-step deposit takes over. */
  onDepositSent?: (deposit: SentBridgeDeposit) => void;
  /** Told of the bridged token each Deposit of an Unverified token arrived as. */
  onTokenArrived?: (token: { chainId: number; address: Address }) => void;
  /** Leaves the Bridge page for the wallet menu's Home. */
  onGoHome?: () => void;
}) {
  const resolvedConfig = useMemo(() => resolveFluentWidgetConfig(config), [config]);
  const route = useMemo(
    () => getFluentBridgeRoute(resolvedConfig.network, resolvedConfig.orderDepositUrl),
    [resolvedConfig.network, resolvedConfig.orderDepositUrl],
  );
  // The form runs on the widget's wagmi config, so it mounts only where one exists:
  // `ReownProvider` renders its children bare without a Reown project id, and a harness may
  // mount this card alone. Neither crashes the page; both lose the form.
  const hasWagmi = useContext(WagmiContext) !== undefined;
  const withdrawalOffered = Boolean(withdrawal?.available);
  const swapOffered = Boolean(swap?.available);
  // A Review unmounts this page, so it comes back on the form it left: a Withdrawal or a Fluent
  // swap in flight, one that failed, or one whose Review was refused.
  const [picked, setDirection] = useState<BridgeDirection>(() =>
    swap && (swap.state.phase !== "idle" || swap.state.error || swap.draft)
      ? "swap"
      : withdrawal &&
          (withdrawal.state.phase !== "idle" || withdrawal.state.error || withdrawal.draft)
        ? "withdraw"
        : "deposit",
  );
  const directions: BridgeDirection[] = [
    "deposit",
    ...(withdrawalOffered ? (["withdraw"] as const) : []),
    ...(swapOffered ? (["swap"] as const) : []),
  ];
  // A form that stopped being offered, as the Swap form is when the Widget account changes,
  // gives way to the Deposit.
  const direction = directions.includes(picked) ? picked : "deposit";
  const directionSwitch =
    directions.length > 1 ? (
      <DirectionSwitch
        value={direction}
        directions={directions}
        onChange={(next) => {
          // Leaving a form drops what was typed in it, or the next visit would open on it.
          if (next !== "withdraw") withdrawal?.reset();
          if (next !== "swap") swap?.reset();
          setDirection(next);
        }}
      />
    ) : undefined;

  const openPortal = () => {
    const url = buildFluentBridgeUrl(resolvedConfig.bridgeUrl, recipient);
    track("outbound_link_clicked", {
      label: "bridge",
      destination_domain: new URL(url, location.href).hostname,
      surface: "bridge_page",
    });
    const popup = globalThis.window?.open(url, "_blank", "noopener,noreferrer");
    if (popup) popup.opener = null;
  };

  return (
    <div className="flex w-full flex-col gap-4 flex-1 *:flex-1 *:flex *:flex-col">
      {route && hasWagmi ? (
        <BridgeWalletPicker route={route}>
          {swap && direction === "swap" ? (
            <BridgeSwapForm
              fluent={route.destination}
              network={resolvedConfig.network}
              swap={swap}
              onGoHome={onGoHome}
              header={directionSwitch}
            />
          ) : withdrawal && direction === "withdraw" ? (
            <BridgeWithdrawForm
              route={route}
              network={resolvedConfig.network}
              withdrawal={withdrawal}
              onOpenPortal={openPortal}
              onGoHome={onGoHome}
              header={directionSwitch}
            />
          ) : (
            <BridgeForm
              route={route}
              network={resolvedConfig.network}
              recipient={recipient}
              onSignIn={onSignIn}
              onOpenPortal={openPortal}
              depositSwap={depositSwap}
              onDepositSent={onDepositSent}
              onTokenArrived={onTokenArrived}
              onGoHome={onGoHome}
              header={directionSwitch}
            />
          )}
        </BridgeWalletPicker>
      ) : (
        <div className="flex flex-col items-center gap-1 rounded-xl bg-foreground/5 px-4 py-8 text-center">
          <span className="text-sm font-medium">Bridging is not available here</span>
          <span className="text-xs opacity-50">
            This network has no Ethereum pairing configured. Use the Portal instead.
          </span>
        </div>
      )}
    </div>
  );
}
