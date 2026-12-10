import { createContext, type ReactNode, useContext, useRef, useState } from "react";

import { useIsomorphicLayoutEffect } from "../lib/useIsomorphicLayoutEffect";

/** The style scope of the provider's children and of its portal root. */
const CONTENT_STYLE_SCOPE = "fluent-root dark contents text-foreground";

const TOP_LAYER_STYLE_SCOPE = "fluent-root dark text-foreground";

type FluentTopLayer = {
  element: HTMLDialogElement;
  /** Takes a hold on the top layer, opening it; returns the matching release. */
  acquire: () => () => void;
};

const FluentTopLayerContext = createContext<FluentTopLayer | null>(null);

/** The props of `FluentUiProvider`. */
export type FluentUiProviderProps = {
  /** The App's tree; the package's components render styled only inside it. */
  children?: ReactNode;
};

/**
 * Scopes the package's styles to its children and owns the two layers its overlays need: a
 * `[data-fluent-portal-root]` element and a `dialog[data-fluent-top-layer]` that a modal overlay
 * opens with `showModal()`, so the overlay paints above an App's own modal dialog. Both are
 * appended to `document.body` on mount and removed on unmount, an open dialog with them.
 */
export function FluentUiProvider({ children }: FluentUiProviderProps) {
  const [topLayer, setTopLayer] = useState<FluentTopLayer | null>(null);
  const holdsRef = useRef(0);

  useIsomorphicLayoutEffect(() => {
    const portalRoot = document.createElement("div");
    portalRoot.setAttribute("data-fluent-portal-root", "");
    portalRoot.className = CONTENT_STYLE_SCOPE;
    document.body.appendChild(portalRoot);

    const dialog = document.createElement("dialog");
    dialog.setAttribute("data-fluent-top-layer", "");
    dialog.className = TOP_LAYER_STYLE_SCOPE;
    // Esc belongs to the overlay inside, whose own handling closes it; the host stays open.
    const onCancel = (event: Event) => event.preventDefault();
    // A browser may force-close a modal dialog past `cancel`; an overlay still held inside
    // would then sit under an App's dialog, so the host takes the top layer back.
    const onClose = () => {
      if (holdsRef.current > 0 && dialog.isConnected && !dialog.open) {
        try {
          dialog.showModal();
        } catch {
          /* detached or already open: nothing to recover */
        }
      }
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onClose);
    document.body.appendChild(dialog);

    const acquire = () => {
      holdsRef.current += 1;
      if (holdsRef.current === 1 && dialog.isConnected && !dialog.open) {
        try {
          dialog.showModal();
        } catch {
          /* a detached element, or an environment without showModal */
        }
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holdsRef.current -= 1;
        if (holdsRef.current === 0 && dialog.open) dialog.close();
      };
    };
    setTopLayer({ element: dialog, acquire });

    return () => {
      holdsRef.current = 0;
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      dialog.remove();
      portalRoot.remove();
      setTopLayer(null);
    };
  }, []);

  return (
    <FluentTopLayerContext.Provider value={topLayer}>
      <div className={CONTENT_STYLE_SCOPE}>{children}</div>
    </FluentTopLayerContext.Provider>
  );
}

/** Returns the provider's top layer, or null outside a `FluentUiProvider`. */
export function useFluentTopLayer(): FluentTopLayer | null {
  return useContext(FluentTopLayerContext);
}

/** Holds the top layer open while it is mounted, and renders its children. */
export function FluentTopLayerSlot({ children }: { children: ReactNode }) {
  const topLayer = useContext(FluentTopLayerContext);

  useIsomorphicLayoutEffect(() => topLayer?.acquire(), [topLayer]);

  return <>{children}</>;
}
