import { type ComponentPropsWithoutRef, forwardRef, type ReactNode, useId } from "react";

import { cn } from "../lib/cn";
import { FluentLabel } from "./FluentLabel";

/**
 * The props of `FluentField`: a native `<input>`'s props, the `label` that names it, and an
 * optional `description` and `error` shown under it.
 */
export type FluentFieldProps = Omit<ComponentPropsWithoutRef<"input">, "children"> & {
  /** The visible label; it is the input's accessible name. */
  label: ReactNode;
  /** A hint under the input, linked to it by `aria-describedby`. */
  description?: ReactNode;
  /** An error under the input: it marks the input invalid and is announced as an alert. */
  error?: ReactNode;
  /** Classes added to the label; `className` styles the wrapper around label and input. */
  labelClassName?: string;
};

const inputClassName =
  "h-10 w-full rounded-xl bg-black/30 px-3 text-base text-white ring-1 ring-foreground/10 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-foreground/30 disabled:opacity-50 aria-invalid:ring-destructive sm:text-sm";

/**
 * Renders a labelled native `<input>` with an optional description and error. With an error the
 * input carries `aria-invalid="true"` and the error, in the `alert` role, describes it. The ref
 * reaches the input.
 */
export const FluentField = forwardRef<HTMLInputElement, FluentFieldProps>(function FluentField(
  {
    label,
    description,
    error,
    id,
    className,
    labelClassName,
    "aria-describedby": describedBy,
    ...props
  },
  ref,
) {
  const generated = useId();
  const inputId = id ?? `${generated}-input`;
  const descriptionId = description ? `${generated}-description` : undefined;
  const errorId = error ? `${generated}-error` : undefined;
  const describers = [describedBy, descriptionId, errorId].filter(Boolean).join(" ");

  return (
    <div
      data-slot="field"
      data-invalid={error ? true : undefined}
      className={cn("flex w-full flex-col gap-2", className)}
    >
      <FluentLabel htmlFor={inputId} className={labelClassName}>
        {label}
      </FluentLabel>
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describers || undefined}
        className={inputClassName}
        {...props}
      />
      {description ? (
        <p id={descriptionId} className="text-xs leading-normal text-muted-foreground">
          {description}
        </p>
      ) : null}
      {error ? (
        <div id={errorId} role="alert" className="text-sm font-normal text-destructive">
          {error}
        </div>
      ) : null}
    </div>
  );
});
