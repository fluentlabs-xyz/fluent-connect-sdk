import type { ComponentProps } from "react";

import { cn } from "../lib/cn";

/** The props of `FluentLabel`: a native `<label>`'s props, `htmlFor` naming its control. */
export type FluentLabelProps = ComponentProps<"label">;

/** Renders a native `<label>` in the Fluent label style; it names the control `htmlFor` gives. */
export function FluentLabel({ className, ...props }: FluentLabelProps) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: a shared primitive; each caller nests its control or passes htmlFor
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
