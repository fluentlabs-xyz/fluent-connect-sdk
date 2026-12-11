import type { ReactNode } from "react";

import fluentConnectLogo from "../assets/fluent-logo.svg";
import { cn } from "../lib/cn";
import { FluentButton } from "./FluentButton";
import { FluentField } from "./FluentField";

/** One Auth method the connect view offers. */
type FluentConnectMethod = {
  /** The id `onSelectMethod` receives. */
  id: string;
  /** The button's text, and its icon when the caller gives one. */
  label: ReactNode;
  /** Disables this method's button. */
  disabled?: boolean;
  /** The button's emphasis: `"secondary"` by default, `"default"` for the primary one. */
  variant?: "default" | "secondary";
};

/**
 * The props of `FluentConnectView`. The view holds no state of its own: the caller owns the
 * methods, the email, the pending state, the status and the error, and acts on each callback.
 */
export type FluentConnectViewProps = {
  /** The Auth methods, rendered as buttons in this order. */
  methods: FluentConnectMethod[];
  /** Called with a method's `id` when its button is clicked. */
  onSelectMethod: (id: string) => void;
  /** The email input's value; the email form renders only with `onEmailSubmit`. */
  email?: string;
  /** Called with the email input's new value on each edit. */
  onEmailChange?: (value: string) => void;
  /** Called when the email form is submitted, unless the view is pending. */
  onEmailSubmit?: () => void;
  /** Disables every method and the email form while an attempt runs. */
  pending?: boolean;
  /** A line describing the current step, shown under the brand image. */
  status?: ReactNode;
  /** An error, announced in the `alert` role. */
  error?: ReactNode;
  /** Content under the methods, past a divider, such as another way to connect. */
  children?: ReactNode;
  /**
   * `"default"` draws the view on its own; `"widget"` draws it inside a dialog that pads it, with
   * the header spacing, the panel's gradient ring and the badge's inset light of the SDK widget.
   */
  appearance?: "default" | "widget";
  /**
   * The heading beside the brand image; a visually hidden "Sign in" by default. `null` drops the
   * brand header, for a caller that draws its own; in the `"widget"` appearance it also drops the
   * dialog body's inset, so the panel fills the caller's container edge to edge.
   */
  title?: ReactNode;
  /** A line under the brand image and the title. */
  description?: ReactNode;
  /** Replaces the method buttons inside the panel, for a caller that composes its own. */
  panelContent?: ReactNode;
  /** Content inside the panel, under the methods and the email form. */
  panelFooter?: ReactNode;
};

/**
 * Renders the connect screen's layout: the Fluent brand image, a status line, the Auth method
 * buttons in a "Recommended" panel, an optional email form, an error and the caller's children.
 * It makes no network or credential call: every action reaches the caller through a callback.
 */
export function FluentConnectView({
  methods,
  onSelectMethod,
  email = "",
  onEmailChange,
  onEmailSubmit,
  pending = false,
  status,
  error,
  children,
  appearance = "default",
  title,
  description,
  panelContent,
  panelFooter,
}: FluentConnectViewProps) {
  const widget = appearance === "widget";
  const logo = <img src={fluentConnectLogo} alt="" className="h-[17px] w-auto" />;
  const heading = title === undefined ? <span className="sr-only">Sign in</span> : title;

  const header =
    title === null ? null : (
      <div
        className={cn("flex flex-col items-center gap-2 text-center", widget && "px-4 pt-5 pb-3")}
      >
        {widget ? (
          <div className="my-3 flex items-center justify-center">
            {logo}
            {heading}
          </div>
        ) : (
          <>
            {logo}
            {heading}
          </>
        )}
        {description}
        {status ? <p className="text-sm text-white/70">{status}</p> : null}
      </div>
    );

  const panel = (
    <div
      className={cn(
        "relative mt-3 flex flex-col gap-2 rounded-t-2xl bg-[linear-gradient(to_bottom,rgba(255,255,255,0.08),transparent_70%)] px-5 pt-5 pb-2",
        // The edge is a 1px gradient ring drawn by ::before, cut out of its own padding box, with
        // a gap in its top run for the badge: its width plus 8px a side.
        widget &&
          "before:pointer-events-none before:absolute before:inset-0 before:rounded-t-2xl before:p-px before:bg-[linear-gradient(to_bottom,rgba(255,255,255,0.2),transparent_70%)] before:[mask:linear-gradient(to_right,#000_calc(50%-60px),transparent_calc(50%-60px)_calc(50%+60px),#000_calc(50%+60px))_intersect,linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]",
      )}
    >
      <span
        className={cn(
          "absolute top-0 left-1/2 w-26 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/10 py-0.5 text-center text-[10px] font-medium uppercase leading-4 tracking-wider text-white ring-1 ring-inset ring-white/20 backdrop-blur-md",
          widget && "shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]",
        )}
      >
        Recommended
      </span>
      {panelContent ??
        methods.map((method) => (
          <FluentButton
            key={method.id}
            type="button"
            variant={method.variant ?? "secondary"}
            className="w-full"
            disabled={pending || method.disabled}
            onClick={() => onSelectMethod(method.id)}
          >
            {method.label}
          </FluentButton>
        ))}
      {onEmailSubmit ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) onEmailSubmit();
          }}
        >
          <FluentField
            label="Email address"
            type="email"
            autoComplete="email"
            value={email}
            disabled={pending}
            onChange={(event) => onEmailChange?.(event.target.value)}
          />
          <FluentButton type="submit" variant="outline" disabled={pending}>
            Continue with email
          </FluentButton>
        </form>
      ) : null}
      {panelFooter}
    </div>
  );

  const rest = (
    <>
      {error ? (
        <p role="alert" className="text-center text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {children ? (
        <>
          <div
            className="my-1 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent"
            aria-hidden
          />
          {children}
        </>
      ) : null}
    </>
  );

  return (
    <div
      data-slot="connect-view"
      className={
        widget ? "flex w-full flex-col text-white" : "flex w-full flex-col gap-3 text-white"
      }
    >
      {header}
      {widget ? (
        // The inset frames the header and the panel as the dialog's body; a panel drawn on its
        // own, with no header, keeps the caller's width.
        <div className={header ? "flex flex-col gap-2 p-2.5" : "flex flex-col gap-2"}>
          {panel}
          {rest}
        </div>
      ) : (
        <>
          {panel}
          {rest}
        </>
      )}
    </div>
  );
}
