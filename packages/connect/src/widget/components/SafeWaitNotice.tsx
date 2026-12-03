import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { useFluentOpenSurface, useFluentToastLayer } from "../portalContainer";
import { safeWaitState } from "../safeWait";

// Strings, not JSX text: there `{Wallet}` would be read as an expression.
const WAIT_TITLE = "Transaction sent to your Safe";
const WAIT_TEXT =
  "Your transaction is queued in Safe{Wallet}. Once it's approved, it will go through automatically.";

/**
 * The notice shown during a Safe wait. It sits where toasts do, inside the open drawer or dialog
 * when there is one, and `Stop tracking` ends the wait, not the transaction in the Safe.
 */
export function SafeWaitNotice() {
  const waits = useSyncExternalStore(
    safeWaitState.subscribe,
    safeWaitState.getSnapshot,
    safeWaitState.getSnapshot,
  );
  const openSurface = useFluentOpenSurface();
  const toastLayer = useFluentToastLayer();
  const container = openSurface ?? toastLayer;
  if (waits.length === 0 || !container) return null;

  return createPortal(
    <div
      role="status"
      data-slot="safe-wait-notice"
      className={cn(
        // The toast layer lets clicks through to the page, so the notice takes its own.
        "dark pointer-events-auto fixed inset-x-4 bottom-4 z-[99] mx-auto flex max-w-[368px] items-start gap-3 rounded-2xl border border-white/20 bg-popover p-4 text-popover-foreground shadow-lg",
        !openSurface && "sm:right-4 sm:left-auto sm:mx-0",
      )}
    >
      <Spinner aria-hidden="true" className="mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-col items-start gap-3">
        <div className="flex flex-col gap-1">
          <div className="text-sm font-medium">{WAIT_TITLE}</div>
          <div className="text-sm text-muted-foreground">{WAIT_TEXT}</div>
        </div>
        <Button variant="outline" size="sm" onClick={() => safeWaitState.stop()}>
          Stop tracking
        </Button>
      </div>
    </div>,
    container,
  );
}
