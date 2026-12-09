import type { ReactNode } from "react";

import fluentConnectLogo from "../assets/fluent-logo.svg";
import { FluentButton } from "./FluentButton";
import { FluentField } from "./FluentField";

/** One Auth method the connect view offers. */
type FluentConnectMethod = {
  /** The id `onSelectMethod` receives. */
  id: string;
  /** The button's text. */
  label: ReactNode;
  /** Disables this method's button. */
  disabled?: boolean;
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
}: FluentConnectViewProps) {
  return (
    <div data-slot="connect-view" className="flex w-full flex-col gap-3 text-white">
      <div className="flex flex-col items-center gap-2 text-center">
        <img src={fluentConnectLogo} alt="" className="h-[17px] w-auto" />
        <span className="sr-only">Sign in</span>
        {status ? <p className="text-sm text-white/70">{status}</p> : null}
      </div>
      <div className="relative mt-3 flex flex-col gap-2 rounded-t-2xl bg-[linear-gradient(to_bottom,rgba(255,255,255,0.08),transparent_70%)] px-5 pt-5 pb-2">
        <span className="absolute top-0 left-1/2 w-26 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/10 py-0.5 text-center text-[10px] font-medium uppercase leading-4 tracking-wider text-white ring-1 ring-inset ring-white/20 backdrop-blur-md">
          Recommended
        </span>
        {methods.map((method) => (
          <FluentButton
            key={method.id}
            type="button"
            variant="secondary"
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
      </div>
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
    </div>
  );
}
