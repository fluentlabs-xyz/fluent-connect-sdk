import type { Meta, StoryObj } from "@storybook/react-vite";
import { Label } from "@fluent.xyz/connect/internal/ui/label";
import { Switch } from "@fluent.xyz/connect/internal/ui/switch";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  Default: () => <Label>Amount</Label>,
  "With control": () => (
    <div className="flex items-center gap-2">
      <Switch id="label-control" />
      <Label htmlFor="label-control">Quick sign</Label>
    </div>
  ),
  Disabled: () => (
    <div className="flex items-center gap-2">
      <Switch id="label-disabled" disabled />
      <Label htmlFor="label-disabled">Quick sign</Label>
    </div>
  ),
};

const meta: Meta = { title: "Primitives/Label", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Label",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof Label> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { children: "Amount" },
  render: (args) => <Label {...args} />,
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const WithControlDesktop: Story = {
  name: "With control · Desktop",
  ...DESKTOP,
  render: states["With control"],
};
export const WithControlMobile: Story = {
  name: "With control · Mobile",
  ...MOBILE,
  render: states["With control"],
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
