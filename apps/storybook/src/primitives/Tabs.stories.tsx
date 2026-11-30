import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@fluent.xyz/connect/internal/ui/tabs";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

function ExampleTabs({
  variant = "default",
  orientation = "horizontal",
  disableActivity = false,
}: {
  variant?: "default" | "line";
  orientation?: "horizontal" | "vertical";
  disableActivity?: boolean;
}) {
  return (
    <Tabs defaultValue="tokens" orientation={orientation}>
      <TabsList variant={variant}>
        <TabsTrigger value="tokens">Tokens</TabsTrigger>
        <TabsTrigger value="activity" disabled={disableActivity}>
          Activity
        </TabsTrigger>
      </TabsList>
      <TabsContent value="tokens" className="p-2 text-sm">
        Your tokens.
      </TabsContent>
      <TabsContent value="activity" className="p-2 text-sm">
        Your activity.
      </TabsContent>
    </Tabs>
  );
}

const states = {
  Default: () => <ExampleTabs />,
  Line: () => <ExampleTabs variant="line" />,
  Vertical: () => <ExampleTabs orientation="vertical" />,
  "Disabled tab": () => <ExampleTabs disableActivity />,
};

const meta: Meta = { title: "Primitives/Tabs", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Tabs",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleTabs> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { variant: "default", orientation: "horizontal", disableActivity: false },
  argTypes: {
    variant: { control: "inline-radio", options: ["default", "line"] },
    orientation: { control: "inline-radio", options: ["horizontal", "vertical"] },
  },
  render: (args) => <ExampleTabs {...args} />,
  play: async ({ canvas, userEvent }) => {
    const activity = canvas.getByRole("tab", { name: "Activity" });
    await userEvent.click(activity);
    await expect(activity).toHaveAttribute("aria-selected", "true");
    await expect(canvas.getByText("Your activity.")).toBeVisible();
  },
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const LineDesktop: Story = { name: "Line · Desktop", ...DESKTOP, render: states.Line };
export const LineMobile: Story = { name: "Line · Mobile", ...MOBILE, render: states.Line };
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
export const DisabledTabDesktop: Story = {
  name: "Disabled tab · Desktop",
  ...DESKTOP,
  render: states["Disabled tab"],
};
export const DisabledTabMobile: Story = {
  name: "Disabled tab · Mobile",
  ...MOBILE,
  render: states["Disabled tab"],
};
