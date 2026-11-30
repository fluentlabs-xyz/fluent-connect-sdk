import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import { useEffect, useState } from "react";
import { Toaster, createToastManager } from "@fluent.xyz/connect/internal/ui/toast";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

type ToastOptions = Parameters<ReturnType<typeof createToastManager>["add"]>[0];

const toasts = {
  Default: { title: "Address copied" },
  Success: { type: "success", title: "Sent", description: "The transfer is confirmed." },
  Error: { type: "error", title: "Send failed", description: "The network rejected it." },
  Loading: { type: "loading", title: "Sending", description: "Waiting for confirmation." },
  "With action": { title: "Token removed", actionProps: { children: "Undo" } },
} satisfies Record<string, ToastOptions>;

/**
 * Returns a toast manager that shows one toast until the caller unmounts. A `timeout` of 0 keeps
 * it on screen instead of dismissing it after five seconds.
 */
function useShownToast(options: ToastOptions) {
  const [manager] = useState(createToastManager);
  useEffect(() => {
    const id = manager.add({ ...options, timeout: 0 });
    return () => manager.close(id);
  }, [manager, options]);
  return manager;
}

/** A state as the widget shows it: the `Toaster`, in the viewport's corner of the page. */
function ToastStory({ options }: { options: ToastOptions }) {
  return <Toaster toastManager={useShownToast(options)} />;
}

const states = {
  Default: () => <ToastStory options={toasts.Default} />,
  Success: () => <ToastStory options={toasts.Success} />,
  Error: () => <ToastStory options={toasts.Error} />,
  Loading: () => <ToastStory options={toasts.Loading} />,
  "With action": () => <ToastStory options={toasts["With action"]} />,
};

const meta: Meta = { title: "Primitives/Toast", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Toast",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<ToastOptions> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { type: "success", title: "Sent", description: "The transfer is confirmed." },
  argTypes: {
    type: { control: "select", options: ["success", "info", "warning", "error", "loading"] },
  },
  render: (args) => <ToastStory options={args} />,
  play: async ({ args, userEvent }) => {
    const title = String(args.title ?? "Sent");
    // The close button is hidden from assistive technology until the pointer is over the toast.
    await userEvent.hover(await screen.findByText(title));
    await userEvent.click(await screen.findByRole("button", { name: "Close toast" }));
    await waitFor(() => expect(screen.queryByText(title)).not.toBeInTheDocument());
  },
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const SuccessDesktop: Story = {
  name: "Success · Desktop",
  ...DESKTOP,
  render: states.Success,
};
export const SuccessMobile: Story = { name: "Success · Mobile", ...MOBILE, render: states.Success };
export const ErrorDesktop: Story = { name: "Error · Desktop", ...DESKTOP, render: states.Error };
export const ErrorMobile: Story = { name: "Error · Mobile", ...MOBILE, render: states.Error };
export const LoadingDesktop: Story = {
  name: "Loading · Desktop",
  ...DESKTOP,
  render: states.Loading,
};
export const LoadingMobile: Story = { name: "Loading · Mobile", ...MOBILE, render: states.Loading };
export const WithActionDesktop: Story = {
  name: "With action · Desktop",
  ...DESKTOP,
  render: states["With action"],
};
export const WithActionMobile: Story = {
  name: "With action · Mobile",
  ...MOBILE,
  render: states["With action"],
};
