import type { Meta, StoryObj } from "@storybook/react-vite";
import { Separator } from "@fluent.xyz/connect/internal/ui/separator";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  Horizontal: () => (
    <div className="w-56 text-sm">
      <p>Tokens</p>
      <Separator className="my-3" />
      <p>Activity</p>
    </div>
  ),
  Vertical: () => (
    <div className="flex h-5 items-center gap-3 text-sm">
      <span>Send</span>
      <Separator orientation="vertical" />
      <span>Receive</span>
    </div>
  ),
};

const meta: Meta = { title: "Primitives/Separator", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Separator",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof Separator> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { orientation: "horizontal" },
  argTypes: { orientation: { control: "inline-radio", options: ["horizontal", "vertical"] } },
  render: (args) =>
    args.orientation === "vertical" ? (
      <div className="flex h-5 items-center gap-3 text-sm">
        <span>Send</span>
        <Separator {...args} />
        <span>Receive</span>
      </div>
    ) : (
      <div className="w-56 text-sm">
        <p>Tokens</p>
        <Separator className="my-3" {...args} />
        <p>Activity</p>
      </div>
    ),
};
export const HorizontalDesktop: Story = {
  name: "Horizontal · Desktop",
  ...DESKTOP,
  render: states.Horizontal,
};
export const HorizontalMobile: Story = {
  name: "Horizontal · Mobile",
  ...MOBILE,
  render: states.Horizontal,
};
export const VerticalDesktop: Story = {
  name: "Vertical · Desktop",
  ...DESKTOP,
  render: states.Vertical,
};
export const VerticalMobile: Story = {
  name: "Vertical · Mobile",
  ...MOBILE,
  render: states.Vertical,
};
