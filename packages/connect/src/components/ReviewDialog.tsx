import { FluentReviewDialog } from "@fluent.xyz/connect-ui";
import type { MouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { FluentTopLayerSlot, useFluentTopLayer } from "../widget/portalContainer";

/**
 * The frame of the signature Review: the Presentation package's `FluentReviewDialog`, named by
 * `ariaLabel` and showing `address` as the signing account. Dismissing the backdrop counts as
 * cancel; `onConfirm` receives the confirm click event, which is available for the caller to
 * inspect. This frame reads nothing from it.
 *
 * The frame renders in the widget's own top-layer host, not in the package's provider: the
 * widget's portal container, nested overlays and toast layer keep routing every overlay.
 */
export function ReviewDialog({
  eyebrow,
  title,
  ariaLabel,
  address,
  footnote,
  onConfirm,
  onCancel,
  children,
}: {
  eyebrow: string;
  title: string;
  ariaLabel: string;
  address?: string;
  footnote: string;
  onConfirm: (event: MouseEvent<HTMLButtonElement>) => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const topLayer = useFluentTopLayer();

  const frame = (
    <FluentReviewDialog
      eyebrow={eyebrow}
      title={title}
      ariaLabel={ariaLabel}
      account={address}
      footnote={footnote}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {children}
    </FluentReviewDialog>
  );

  // A Review is modal: it belongs in the widget's top-layer host, or an App's own `showModal()`
  // dialog covers it and makes it inert. Rendered inline only outside `<FluentWidget>`, where
  // there is no top-layer host; outside the package's provider the frame itself renders inline.
  if (!topLayer) return frame;
  return createPortal(<FluentTopLayerSlot>{frame}</FluentTopLayerSlot>, topLayer.element);
}
