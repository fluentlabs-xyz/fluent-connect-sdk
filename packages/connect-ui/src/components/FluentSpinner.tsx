import { Loader2Icon } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "../lib/cn";

/** The props of `FluentSpinner`: an `<svg>`'s props. */
export type FluentSpinnerProps = ComponentProps<"svg">;

/**
 * Renders a spinning icon with the `status` role named "Loading". Pass `aria-hidden` when a
 * nearby label already says what is loading.
 */
export function FluentSpinner({ className, ...props }: FluentSpinnerProps) {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}
