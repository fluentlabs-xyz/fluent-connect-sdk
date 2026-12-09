import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { type AnchorHTMLAttributes, forwardRef } from "react";

import { cn } from "../lib/cn";

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-xl border border-transparent bg-clip-padding font-medium whitespace-nowrap transition-all duration-75 outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-button text-button-foreground hover:bg-button-hover aria-expanded:bg-button aria-expanded:text-button-foreground",
        ghost: "hover:bg-primary/10 hover:text-foreground dark:hover:bg-primary/10",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-10 gap-1.5 px-3.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 text-sm",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[12.8px] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/*
 * A button given `href` renders an `<a>`, and an App's own `a` / `a:hover` rule is unlayered,
 * so it beats every utility in this package's layers whatever its specificity. Only the two
 * properties such a rule sets are restated, `!`, per variant: the colour and the underline.
 */
const linkVariants = {
  default: "text-primary-foreground! no-underline!",
  outline: "text-inherit! hover:text-foreground! aria-expanded:text-foreground! no-underline!",
  secondary: "text-button-foreground! no-underline!",
  ghost: "text-inherit! hover:text-foreground! no-underline!",
  destructive: "text-destructive! no-underline!",
  link: "text-primary! no-underline! hover:underline!",
} satisfies Record<NonNullable<VariantProps<typeof buttonVariants>["variant"]>, string>;

/**
 * The props of `FluentButton`: Base UI's button props, a `variant` and a `size`, and `href`,
 * `target` and `rel`, which render the button as a link.
 */
export type FluentButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> &
  Pick<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "target" | "rel">;

/**
 * Renders a native `<button>`, or an `<a>` when given `href`, in one of the Fluent variants and
 * sizes. A disabled button carries the native `disabled` attribute and receives no click. The
 * ref reaches the rendered element.
 */
export const FluentButton = forwardRef<HTMLButtonElement, FluentButtonProps>(function FluentButton(
  { className, variant = "default", size = "default", href, target, rel, render, ...props },
  ref,
) {
  const isLink = href !== undefined;
  return (
    <ButtonPrimitive
      ref={ref}
      data-slot="button"
      nativeButton={isLink ? false : undefined}
      className={cn(
        buttonVariants({ variant, size }),
        isLink && linkVariants[variant ?? "default"],
        className,
      )}
      render={
        // biome-ignore lint/a11y/useAnchorContent: Base UI renders the button's children into this anchor
        isLink ? <a href={href} target={target} rel={rel} /> : render
      }
      {...props}
    />
  );
});
