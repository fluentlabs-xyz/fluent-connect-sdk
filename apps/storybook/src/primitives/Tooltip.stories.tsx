import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@fluent.xyz/connect/internal/ui/tooltip";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

function ExampleTooltip({
  open = false,
  content = "Copies the address to the clipboard",
  side = "top",
}: {
  open?: boolean;
  content?: string;
  side?: "top" | "right" | "bottom" | "left";
}) {
  return (
    <Tooltip defaultOpen={open}>
      <TooltipTrigger render={<Button variant="outline" size="sm" />}>Copy address</TooltipTrigger>
      <TooltipContent side={side}>{content}</TooltipContent>
    </Tooltip>
  );
}

const states = {
  Closed: () => <ExampleTooltip />,
  Open: () => <ExampleTooltip open />,
};

const meta: Meta = { title: "Primitives/Tooltip", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Tooltip",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleTooltip> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { content: "Copies the address to the clipboard", side: "top" },
  argTypes: { side: { control: "inline-radio", options: ["top", "right", "bottom", "left"] } },
  render: (args) => <ExampleTooltip {...args} />,
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
