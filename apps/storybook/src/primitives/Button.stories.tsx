import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { Button } from "@fluent.xyz/connect/internal/ui/button";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  Default: () => <Button>Continue</Button>,
  Outline: () => <Button variant="outline">Cancel</Button>,
  Secondary: () => <Button variant="secondary">Add token</Button>,
  Ghost: () => <Button variant="ghost">Skip</Button>,
  Destructive: () => <Button variant="destructive">Disconnect</Button>,
  Disabled: () => <Button disabled>Continue</Button>,
};

const meta: Meta = { title: "Primitives/Button", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Button",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof Button> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: {
    children: "Continue",
    variant: "default",
    size: "default",
    disabled: false,
    onClick: fn(),
  },
  argTypes: {
    variant: {
      control: "select",
      options: ["default", "outline", "secondary", "ghost", "destructive", "link"],
    },
    size: { control: "select", options: ["default", "xs", "sm", "lg"] },
  },
  render: (args) => <Button {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Continue" }));
    await expect(args.onClick).toHaveBeenCalledOnce();
  },
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const OutlineDesktop: Story = {
  name: "Outline · Desktop",
  ...DESKTOP,
  render: states.Outline,
};
export const OutlineMobile: Story = { name: "Outline · Mobile", ...MOBILE, render: states.Outline };
export const SecondaryDesktop: Story = {
  name: "Secondary · Desktop",
  ...DESKTOP,
  render: states.Secondary,
};
export const SecondaryMobile: Story = {
  name: "Secondary · Mobile",
  ...MOBILE,
  render: states.Secondary,
};
export const GhostDesktop: Story = { name: "Ghost · Desktop", ...DESKTOP, render: states.Ghost };
export const GhostMobile: Story = { name: "Ghost · Mobile", ...MOBILE, render: states.Ghost };
export const DestructiveDesktop: Story = {
  name: "Destructive · Desktop",
  ...DESKTOP,
  render: states.Destructive,
};
export const DestructiveMobile: Story = {
  name: "Destructive · Mobile",
  ...MOBILE,
  render: states.Destructive,
};
export const DisabledDesktop: Story = {
  name: "Disabled · Desktop",
  ...DESKTOP,
  render: states.Disabled,
};
export const DisabledMobile: Story = {
  name: "Disabled · Mobile",
  ...MOBILE,
  render: states.Disabled,
};
