import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@fluent.xyz/connect/internal/ui/dialog";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

function ExampleDialog({
  open = false,
  title = "Disconnect",
  description = "You can connect again at any time.",
}: {
  open?: boolean;
  title?: string;
  description?: string;
}) {
  return (
    <Dialog defaultOpen={open}>
      <DialogTrigger render={<Button variant="outline" />}>Disconnect</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter showCloseButton>
          <Button variant="destructive">Disconnect</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const states = {
  Closed: () => <ExampleDialog />,
  Open: () => <ExampleDialog open />,
};

const meta: Meta = { title: "Primitives/Dialog", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Dialog",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDialog> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { title: "Disconnect", description: "You can connect again at any time." },
  render: (args) => <ExampleDialog {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect" }));
    // By name: the widget's top layer is a native `<dialog>` too.
    const name = args.title ?? "Disconnect";
    const popup = await screen.findByRole("dialog", { name });
    // The popup fades in, so it is visible once its animation has started.
    await waitFor(() => expect(popup).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument());
  },
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
