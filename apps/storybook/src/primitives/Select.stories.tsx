import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor } from "storybook/test";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@fluent.xyz/connect/internal/ui/select";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const networks = [
  { value: "testnet", label: "Testnet" },
  { value: "mainnet", label: "Mainnet" },
];

function ExampleSelect({ open = false, disabled = false }: { open?: boolean; disabled?: boolean }) {
  return (
    <Select items={networks} defaultValue="testnet" defaultOpen={open} disabled={disabled}>
      <SelectTrigger className="w-40" aria-label="Network">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Network</SelectLabel>
          {networks.map((network) => (
            <SelectItem key={network.value} value={network.value}>
              {network.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

const states = {
  Closed: () => <ExampleSelect />,
  Open: () => <ExampleSelect open />,
  Disabled: () => <ExampleSelect disabled />,
};

const meta: Meta = { title: "Primitives/Select", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Select",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleSelect> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: { disabled: false },
  render: (args) => <ExampleSelect {...args} />,
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("combobox", { name: "Network" });
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: "Mainnet" }));
    await waitFor(() => expect(trigger).toHaveTextContent("Mainnet"));
    // The accessibility check runs after this function: let the list finish closing first.
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
  },
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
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
