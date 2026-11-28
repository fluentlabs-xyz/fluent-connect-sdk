import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@fluent.xyz/connect/internal/ui/field";
import { Switch } from "@fluent.xyz/connect/internal/ui/switch";

import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const inputClass =
  "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none aria-invalid:border-destructive disabled:opacity-50";

const states = {
  Default: () => (
    <Field>
      <FieldLabel htmlFor="field-default">Recipient</FieldLabel>
      <input id="field-default" className={inputClass} placeholder="0x…" />
      <FieldDescription>An address on Fluent.</FieldDescription>
    </Field>
  ),
  Invalid: () => (
    <Field data-invalid>
      <FieldLabel htmlFor="field-invalid">Recipient</FieldLabel>
      <input id="field-invalid" className={inputClass} defaultValue="0x12" aria-invalid />
      <FieldError errors={[{ message: "Not an address" }]} />
    </Field>
  ),
  Disabled: () => (
    <Field data-disabled disabled>
      <FieldLabel htmlFor="field-disabled">Recipient</FieldLabel>
      <input id="field-disabled" className={inputClass} placeholder="0x…" disabled />
    </Field>
  ),
  Horizontal: () => (
    <Field orientation="horizontal">
      <Switch id="field-horizontal" />
      <FieldContent>
        <FieldLabel htmlFor="field-horizontal">Quick sign</FieldLabel>
        <FieldDescription>Sign small operations without a prompt.</FieldDescription>
      </FieldContent>
    </Field>
  ),
};

const meta: Meta = { title: "Primitives/Field", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "Field",
  tags: ["dev", "autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<{
  label: string;
  description: string;
  invalid: boolean;
  disabled: boolean;
}> = {
  name: "Playground",
  tags: ["dev", "autodocs"],
  args: {
    label: "Recipient",
    description: "An address on Fluent.",
    invalid: false,
    disabled: false,
  },
  render: ({ label, description, invalid, disabled }) => (
    <Field data-invalid={invalid || undefined} data-disabled={disabled || undefined}>
      <FieldLabel htmlFor="field-playground">{label}</FieldLabel>
      <input
        id="field-playground"
        className={inputClass}
        placeholder="0x…"
        aria-invalid={invalid || undefined}
        disabled={disabled}
      />
      {invalid ? (
        <FieldError errors={[{ message: "Not an address" }]} />
      ) : (
        <FieldDescription>{description}</FieldDescription>
      )}
    </Field>
  ),
};
export const DefaultDesktop: Story = {
  name: "Default · Desktop",
  ...DESKTOP,
  render: states.Default,
};
export const DefaultMobile: Story = { name: "Default · Mobile", ...MOBILE, render: states.Default };
export const InvalidDesktop: Story = {
  name: "Invalid · Desktop",
  ...DESKTOP,
  render: states.Invalid,
};
export const InvalidMobile: Story = { name: "Invalid · Mobile", ...MOBILE, render: states.Invalid };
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
