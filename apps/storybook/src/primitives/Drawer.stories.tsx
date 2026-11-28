import type { Meta, StoryObj } from "@storybook/react-vite";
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

import { DESKTOP, MOBILE, StatePanels } from "../states";

function ExampleDrawer({ open = false }: { open?: boolean }) {
  return (
    <Drawer defaultOpen={open} showSwipeHandle>
      <DrawerTrigger render={<Button variant="outline" />}>Open account</DrawerTrigger>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Account</DrawerTitle>
          <DrawerDescription>Tokens and activity of this account.</DrawerDescription>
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
  tags: ["dev"],
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
