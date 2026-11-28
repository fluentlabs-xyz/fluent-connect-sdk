import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import { Spinner } from "@fluent.xyz/connect/internal/ui/spinner";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const states = {
  Default: () => <Spinner />,
  Large: () => <Spinner className="size-8" />,
  "In a button": () => (
    <Button disabled>
      <Spinner />
      Sending
    </Button>
  ),
};

const meta: Meta = { title: "Primitives/Spinner", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Spinner",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof Spinner> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { className: "size-6", strokeWidth: 2 },
  render: (args) => <Spinner {...args} />,
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const LargeDesktop: Story = { name: "Large · Desktop", ...DESKTOP, render: states.Large };
export const LargeMobile: Story = { name: "Large · Mobile", ...MOBILE, render: states.Large };
export const InAButtonDesktop: Story = {
  name: "In a button · Desktop",
  ...DESKTOP,
  render: states["In a button"],
};
export const InAButtonMobile: Story = {
  name: "In a button · Mobile",
  ...MOBILE,
  render: states["In a button"],
};
