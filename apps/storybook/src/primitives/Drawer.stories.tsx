import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@fluent.xyz/connect/internal/ui/drawer";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

function ExampleDrawer({
  open = false,
  title = "Account",
  description = "Tokens and activity of this account.",
  showSwipeHandle = true,
}: {
  open?: boolean;
  title?: string;
  description?: string;
  showSwipeHandle?: boolean;
}) {
  return (
    <Drawer defaultOpen={open} showSwipeHandle={showSwipeHandle}>
      <DrawerTrigger render={<Button variant="outline" />}>Open account</DrawerTrigger>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <DrawerDescription>{description}</DrawerDescription>
        </DrawerHeader>
        <DrawerFooter>
          <DrawerClose render={<Button variant="outline" />}>Close</DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

const states = {
  Closed: () => <ExampleDrawer />,
  Open: () => <ExampleDrawer open />,
};

const meta: Meta = { title: "Primitives/Drawer", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Drawer",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDrawer> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: {
    title: "Account",
    description: "Tokens and activity of this account.",
    showSwipeHandle: true,
  },
  render: (args) => <ExampleDrawer {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Open account" }));
    // By name: the widget's top layer is a native `<dialog>` too.
    const name = args.title ?? "Account";
    const popup = await screen.findByRole("dialog", { name });
    // The popup fades in, so it is visible once its animation has started.
    await waitFor(() => expect(popup).toBeVisible());
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument());
  },
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
