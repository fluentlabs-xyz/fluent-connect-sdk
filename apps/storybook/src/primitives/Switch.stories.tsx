import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Switch } from "@fluent.xyz/connect/internal/ui/switch";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  Off: () => <Switch aria-label="Quick sign" />,
  On: () => <Switch aria-label="Quick sign" defaultChecked />,
  Disabled: () => <Switch aria-label="Quick sign" disabled />,
  Small: () => <Switch aria-label="Quick sign" size="sm" defaultChecked />,
};

const meta: Meta = { title: "Primitives/Switch", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Switch",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof Switch> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { "aria-label": "Quick sign", size: "default", disabled: false },
  argTypes: { size: { control: "inline-radio", options: ["default", "sm"] } },
  render: (args) => <Switch {...args} />,
  play: async ({ canvas, userEvent }) => {
    const control = canvas.getByRole("switch", { name: "Quick sign" });
    await expect(control).not.toBeChecked();
    await userEvent.click(control);
    await expect(control).toBeChecked();
  },
};
export const OffDesktop: Story = { name: "Off · Desktop", ...DESKTOP, render: states.Off };
export const OffMobile: Story = { name: "Off · Mobile", ...MOBILE, render: states.Off };
export const OnDesktop: Story = { name: "On · Desktop", ...DESKTOP, render: states.On };
export const OnMobile: Story = { name: "On · Mobile", ...MOBILE, render: states.On };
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
export const SmallDesktop: Story = { name: "Small · Desktop", ...DESKTOP, render: states.Small };
export const SmallMobile: Story = { name: "Small · Mobile", ...MOBILE, render: states.Small };
