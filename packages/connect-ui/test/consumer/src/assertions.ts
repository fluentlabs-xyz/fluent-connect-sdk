/**
 * The consumer's half of the contract: compile-time checks of the exported Props types, which
 * `tsc` proves against the installed declarations, and the DOM probes the browser test reads
 * through `window.__fluentProbe`.
 */
import type {
  FluentButtonProps,
  FluentConnectViewProps,
  FluentFieldProps,
  FluentLabelProps,
  FluentReviewDialogProps,
  FluentSpinnerProps,
  FluentUiProviderProps,
} from "@fluent.xyz/connect-ui";
import type { MouseEvent, ReactNode } from "react";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type IsOptional<T, K extends keyof T> = Partial<Pick<T, K>> extends Pick<T, K> ? true : false;
type Method = FluentConnectViewProps["methods"][number];

export type PropsContract = [
  Expect<Equal<Parameters<FluentReviewDialogProps["onConfirm"]>[0], MouseEvent<HTMLButtonElement>>>,
  Expect<Equal<FluentReviewDialogProps["confirmDisabled"], boolean | undefined>>,
  Expect<IsOptional<FluentReviewDialogProps, "confirmDisabled">>,
  Expect<IsOptional<FluentReviewDialogProps, "confirmLabel">>,
  Expect<IsOptional<FluentReviewDialogProps, "account">>,
  Expect<Equal<IsOptional<FluentReviewDialogProps, "onCancel">, false>>,
  Expect<Equal<IsOptional<FluentReviewDialogProps, "title">, false>>,
  Expect<Equal<Parameters<FluentConnectViewProps["onSelectMethod"]>[0], string>>,
  Expect<Equal<Method["id"], string>>,
  Expect<Equal<Method["disabled"], boolean | undefined>>,
  Expect<IsOptional<Method, "disabled">>,
  Expect<Equal<Parameters<NonNullable<FluentConnectViewProps["onEmailChange"]>>[0], string>>,
  Expect<IsOptional<FluentConnectViewProps, "pending">>,
  Expect<IsOptional<FluentConnectViewProps, "error">>,
  Expect<Equal<IsOptional<FluentFieldProps, "label">, false>>,
  Expect<IsOptional<FluentFieldProps, "error">>,
  Expect<FluentUiProviderProps extends { children?: ReactNode } ? true : false>,
  Expect<FluentLabelProps extends { htmlFor?: string } ? true : false>,
  Expect<FluentSpinnerProps extends { className?: string } ? true : false>,
  Expect<FluentButtonProps extends { disabled?: boolean } ? true : false>,
];

export type LogEntry = { name: string; detail?: unknown };

function topLayers(): HTMLDialogElement[] {
  return [...document.querySelectorAll<HTMLDialogElement>("dialog[data-fluent-top-layer]")];
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function reviewDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function buttonIn(root: ParentNode | null, text: string): HTMLButtonElement | undefined {
  return [...(root?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent?.trim() === text,
  );
}

/** The probes the browser test calls; each returns plain JSON. */
export const probes = {
  log(): LogEntry[] {
    return window.__fluentLog.slice();
  },
  sideEffects(): string[] {
    return window.__fluentSideEffects.slice();
  },
  exports(): string[] {
    return window.__fluentExports.slice();
  },
  setProvider(mounted: boolean): void {
    window.__fluentSetProvider(mounted);
  },
  layers() {
    const roots = [...document.querySelectorAll<HTMLElement>("[data-fluent-portal-root]")];
    return {
      portalRoots: roots.length,
      portalRootClasses: roots.map((root) => root.className),
      topLayers: topLayers().length,
      topLayerOpen: topLayers().map((layer) => layer.open),
      topLayerClasses: topLayers().map((layer) => layer.className),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      dialogInTopLayer: reviewDialog()?.closest("dialog[data-fluent-top-layer]") != null,
    };
  },
  active() {
    const element = document.activeElement as HTMLElement | null;
    return {
      tag: element?.tagName ?? "",
      text: element?.getAttribute("aria-label") || element?.textContent?.trim() || "",
      inDialog: element?.closest('[role="dialog"]') != null,
    };
  },
  /** Calls `click()` on a Review button: an event the page made, not the person. */
  programmaticReviewClick(text: string): boolean {
    const button = buttonIn(reviewDialog(), text);
    button?.click();
    return button !== undefined;
  },
  styles() {
    const continueButton = byTestId("continue");
    const unscoped = byTestId("unscoped");
    const style = continueButton ? getComputedStyle(continueButton) : undefined;
    const dialog = reviewDialog();
    return {
      continueFontFamily: style?.fontFamily ?? "",
      continueHeight: continueButton?.getBoundingClientRect().height ?? 0,
      continueRadius: style?.borderTopLeftRadius ?? "",
      continueBackground: style?.backgroundColor ?? "",
      unscopedHeight: unscoped?.getBoundingClientRect().height ?? 0,
      dialogBackground: dialog ? getComputedStyle(dialog).backgroundColor : "",
      overlayPosition: dialog?.parentElement ? getComputedStyle(dialog.parentElement).position : "",
    };
  },
  async fonts() {
    await document.fonts.load('500 16px "Fluent Inter"');
    await document.fonts.ready;
    return {
      check: document.fonts.check('500 16px "Fluent Inter"'),
      loaded: [...document.fonts]
        .filter((face) => face.family.replace(/["']/g, "") === "Fluent Inter")
        .map((face) => face.status),
    };
  },
  images(sectionLabel: string) {
    const section = document.querySelector(`section[aria-label="${sectionLabel}"]`);
    return [...(section?.querySelectorAll("img") ?? [])].map((image) => ({
      src: image.currentSrc || image.src,
      complete: image.complete,
      naturalWidth: image.naturalWidth,
    }));
  },
};

declare global {
  interface Window {
    __fluentLog: LogEntry[];
    __fluentSideEffects: string[];
    __fluentExports: string[];
    __fluentReady: boolean;
    __fluentSetProvider: (mounted: boolean) => void;
    __fluentProbe: typeof probes;
  }
}
