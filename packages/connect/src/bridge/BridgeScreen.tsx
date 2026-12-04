import { useContext, useMemo, useState } from "react";
import { WagmiContext } from "wagmi";
import type { Address } from "viem";

import type { FluentAnalyticsTrack } from "../core/analytics";
import { resolveFluentWidgetConfig, type FluentWidgetConfig } from "../core/config";
import { buildFluentBridgeUrl } from "../utils";
import type { FluentDepositSwap } from "../widget/hooks/useFluentDepositSwap";
import type { FluentWithdrawal } from "../widget/hooks/useFluentWithdrawal";
import { BridgeForm } from "./BridgeForm";
import { BridgeWalletPicker } from "./BridgeWalletPicker";
import { BridgeWithdrawForm } from "./BridgeWithdrawForm";
import type { SentBridgeDeposit } from "./historyRows";
import { getFluentBridgeRoute } from "./route";

type BridgeDirection = "deposit" | "withdraw";

const DIRECTION_LABELS: Record<BridgeDirection, string> = {
  deposit: "Deposit",
  withdraw: "Withdraw",
};

/** The Bridge page's switch between a Deposit and a Withdrawal, drawn above either form. */
function DirectionSwitch({
  value,
  onChange,
}: {
  value: BridgeDirection;
  onChange: (next: BridgeDirection) => void;
}) {
  return (
    <fieldset
      aria-label="Bridge direction"
      className="m-0 grid min-w-auto grid-cols-2 gap-1 rounded-xl border-0 bg-foreground/5 p-1"
    >
      {(Object.keys(DIRECTION_LABELS) as BridgeDirection[]).map((direction) => (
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
 * The whole Bridge page: its own wallet picker, the Deposit form, the Withdrawal form where
 * one is offered, and the way out to the Portal. Transfer history is not here — the wallet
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
  onDepositSent,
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
  /** Told of every Deposit signed here that no Two-step deposit takes over. */
  onDepositSent?: (deposit: SentBridgeDeposit) => void;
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
  // A Withdrawal's Review unmounts this page, so it comes back on the Withdrawal it left: one
  // in flight, one that failed, or one whose Review was refused.
  const [direction, setDirection] = useState<BridgeDirection>(() =>
    withdrawal && (withdrawal.state.phase !== "idle" || withdrawal.state.error || withdrawal.draft)
      ? "withdraw"
      : "deposit",
  );
  const directionSwitch = withdrawalOffered ? (
    <DirectionSwitch
      value={direction}
      onChange={(next) => {
        // Leaving for a Deposit drops what was typed, or the next visit would open on it.
        if (next === "deposit") withdrawal?.reset();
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
          {withdrawal && withdrawalOffered && direction === "withdraw" ? (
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
