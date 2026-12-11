import { Check, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useId } from "react";
import { createPortal } from "react-dom";

import { formatAddress } from "../lib/formatAddress";
import { FluentTopLayerSlot, useFluentTopLayer } from "../provider/FluentUiProvider";
import { FluentButton } from "./FluentButton";

/** The props of `FluentReviewDialog`. */
export type FluentReviewDialogProps = {
  /** The short line above the title, such as "Signature". */
  eyebrow: ReactNode;
  /** The heading; it is the dialog's accessible name unless `ariaLabel` is given. */
  title: ReactNode;
  /** The dialog's accessible name in place of the heading, for a caller that keeps its own. */
  ariaLabel?: string;
  /** The signing account's address, shown shortened; "Fluent account" without one. */
  account?: string;
  /** The line under the body. */
  footnote: ReactNode;
  /** The confirm button's text; "Confirm and sign" by default. */
  confirmLabel?: ReactNode;
  /** Disables the confirm button natively: it takes no focus and delivers no click. */
  confirmDisabled?: boolean;
  /** Called by Close, Cancel and a click on the backdrop. */
  onCancel: () => void;
  /**
   * Called with the confirm button's click event. `event.nativeEvent.isTrusted` is false for a
   * click a script made, which the caller can refuse.
   */
  onConfirm: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The body of the Review, between the signing account and the footnote. */
  children?: ReactNode;
};

/**
 * Renders a modal Review: a blocking backdrop, the eyebrow and title, the signing account, the
 * body, a footnote and the Cancel and confirm pair. Inside a `FluentUiProvider` it renders into
 * the provider's top layer and holds it open while mounted; outside one it renders in place.
 * The component keeps no state: the caller mounts it to open it and unmounts it to close it.
 */
export function FluentReviewDialog({
  eyebrow,
  title,
  ariaLabel,
  account,
  footnote,
  confirmLabel = "Confirm and sign",
  confirmDisabled,
  onCancel,
  onConfirm,
  children,
}: FluentReviewDialogProps) {
  const topLayer = useFluentTopLayer();
  const titleId = useId();

  const overlay = (
    // biome-ignore lint/a11y/noStaticElementInteractions: a backdrop click is a pointer shortcut for Cancel; the Close and Cancel buttons are the keyboard path
    <div
      className="fixed inset-0 z-[80] grid place-items-center bg-[#030213]/70 p-6 backdrop-blur-md"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="w-full max-w-[520px] rounded-[18px] border border-[#49eded]/30 bg-[#030213] p-[18px] text-white shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
      >
        <div className="mb-3.5 flex items-start justify-between gap-3">
          <div>
            <span className="text-xs font-black uppercase text-[#49eded]">{eyebrow}</span>
            <h2 id={titleId} className="mt-1 text-2xl leading-[30px] font-medium">
              {title}
            </h2>
          </div>
          <FluentButton
            type="button"
            variant="secondary"
            size="icon"
            aria-label="Close"
            onClick={onCancel}
          >
            <X className="size-4" aria-hidden />
          </FluentButton>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#49eded]/20 bg-[#49eded]/10 p-3">
          <span className="text-xs text-white/65">Signing account</span>
          <strong className="text-sm">{account ? formatAddress(account) : "Fluent account"}</strong>
        </div>
        {children}
        <p className="text-xs leading-[18px] text-white/65">{footnote}</p>
        <div className="mt-3 grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] gap-2.5">
          <FluentButton type="button" variant="secondary" onClick={onCancel}>
            <X className="size-4 shrink-0" aria-hidden />
            Cancel
          </FluentButton>
          <FluentButton type="button" disabled={confirmDisabled} onClick={onConfirm}>
            <Check className="size-4 shrink-0" aria-hidden />
            {confirmLabel}
          </FluentButton>
        </div>
      </section>
    </div>
  );

  // A Review is modal: in the top layer an App's own `showModal()` dialog cannot cover it.
  if (!topLayer) return overlay;
  return createPortal(<FluentTopLayerSlot>{overlay}</FluentTopLayerSlot>, topLayer.element);
}
