// @vitest-environment jsdom
/*
 * The widget's Review frame, the private adapter the signature Review renders through. It keeps
 * the widget's names and callbacks, renders into the widget's own top layer inside
 * `<FluentWidget>` and in place outside it, and draws exactly what the Presentation package's
 * `FluentReviewDialog` draws. Nothing is faked.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FluentPortalContainerProvider } from "../widget/portalContainer";
import { ReviewDialog } from "./ReviewDialog";

const ADDRESS = "0x092AE7564C6611a114C20C6df766B5B35A52334A";

afterEach(cleanup);

function review(overrides: Partial<Parameters<typeof ReviewDialog>[0]> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const element = (
    <ReviewDialog
      eyebrow="Fluent signature review"
      title="Sign message"
      ariaLabel="Confirm Fluent signature"
      address={ADDRESS}
      footnote="Confirming signs this request with your Fluent ID. Nothing is sent on chain."
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...overrides}
    >
      <pre role="document" aria-label="Message">
        Sign in to Marketplace
      </pre>
    </ReviewDialog>
  );
  return { element, onConfirm, onCancel };
}

describe("the Review frame", () => {
  it("is named by its accessible label, not by its title, and shows the widget's copy", () => {
    const { element } = review();
    render(element);
    const dialog = within(document.body).getByRole("dialog", { name: "Confirm Fluent signature" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.hasAttribute("aria-labelledby")).toBe(false);
    expect(within(dialog).getByRole("heading", { level: 2 }).textContent).toBe("Sign message");
    expect(within(dialog).getByText("Fluent signature review")).toBeTruthy();
    expect(within(dialog).getByText("Signing account")).toBeTruthy();
    expect(within(dialog).getByText("0x092A...334A")).toBeTruthy();
    expect(within(dialog).getByRole("document", { name: "Message" }).textContent).toBe(
      "Sign in to Marketplace",
    );
    expect(
      within(dialog).getByText(
        "Confirming signs this request with your Fluent ID. Nothing is sent on chain.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Confirm and sign" })).toBeTruthy();
  });

  it("names the account generically when the Review has no address", () => {
    const { element } = review({ address: undefined });
    render(element);
    expect(within(document.body).getByText("Fluent account")).toBeTruthy();
  });

  it("cancels once from Close, once from Cancel and once from the backdrop, never from the panel", () => {
    const { element, onCancel, onConfirm } = review();
    render(element);
    const dialog = within(document.body).getByRole("dialog", { name: "Confirm Fluent signature" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    fireEvent.click(dialog);
    expect(onCancel).toHaveBeenCalledTimes(2);
    fireEvent.click(dialog.parentElement!);
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("hands the confirm click to its caller, untrusted when a script made it", () => {
    const { element, onCancel, onConfirm } = review();
    render(element);
    fireEvent.click(within(document.body).getByRole("button", { name: "Confirm and sign" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const event = onConfirm.mock.calls[0]?.[0] as { nativeEvent?: Event } | undefined;
    // The widget decides what an untrusted click means; the frame only passes it on.
    expect(event?.nativeEvent?.isTrusted).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("opens in the widget's top layer inside the widget and releases it when it unmounts", () => {
    const { element } = review();
    const tree = (open: boolean) => (
      <FluentPortalContainerProvider>{open ? element : null}</FluentPortalContainerProvider>
    );
    const { rerender } = render(tree(false));
    const host = document.querySelector<HTMLDialogElement>("dialog[data-fluent-top-layer]");
    expect(host).not.toBeNull();
    expect(host!.open).toBe(false);

    rerender(tree(true));
    const dialog = within(document.body).getByRole("dialog", { name: "Confirm Fluent signature" });
    expect(host!.contains(dialog)).toBe(true);
    expect(host!.open).toBe(true);

    rerender(tree(false));
    expect(within(document.body).queryByRole("dialog", { name: "Confirm Fluent signature" })).toBe(
      null,
    );
    expect(host!.open).toBe(false);
  });

  it("draws exactly what the Presentation package's Review draws for the same content", async () => {
    // Loaded by name at run time, so this file runs before the SDK declares the package.
    const name = "@fluent.xyz/connect-ui";
    const manifest = JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8"));
    expect(manifest.devDependencies?.[name], `the SDK declares ${name}`).toBe("workspace:*");
    const loaded = await import(/* @vite-ignore */ name);
    const { FluentReviewDialog } = loaded as {
      FluentReviewDialog: ComponentType<Record<string, unknown> & { children?: ReactNode }>;
    };

    const ids = (html: string) => html.replace(/(id|aria-labelledby)=":[^"]*:"/g, '$1="id"');
    const { element } = review();
    const sdk = render(element).container.innerHTML;
    cleanup();
    const ui = render(
      <FluentReviewDialog
        eyebrow="Fluent signature review"
        title="Sign message"
        ariaLabel="Confirm Fluent signature"
        account={ADDRESS}
        footnote="Confirming signs this request with your Fluent ID. Nothing is sent on chain."
        onConfirm={() => undefined}
        onCancel={() => undefined}
      >
        <pre role="document" aria-label="Message">
          Sign in to Marketplace
        </pre>
      </FluentReviewDialog>,
    ).container.innerHTML;
    expect(ids(sdk)).toBe(ids(ui));
  });
});
