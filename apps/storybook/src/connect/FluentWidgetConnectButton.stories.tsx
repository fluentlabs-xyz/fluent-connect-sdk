import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { FluentWidgetConnectButton } from "@fluent.xyz/connect/internal/components/FluentWidgetConnectButton";
import { formatAddress } from "@fluent.xyz/connect/internal/utils/formatAddress";

import { FLUENT_ID, X_PICTURE } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const noop = () => {};

const states = {
  Disconnected: () => <FluentWidgetConnectButton connected={false} onClick={noop} />,
  Connecting: () => <FluentWidgetConnectButton connected={false} pending onClick={noop} />,
  Connected: () => (
    <FluentWidgetConnectButton connected addressLabel={formatAddress(FLUENT_ID)} onClick={noop} />
  ),
  "Connected with X picture": () => (
    <FluentWidgetConnectButton
      connected
      addressLabel={formatAddress(FLUENT_ID)}
      userAvatarUrl={X_PICTURE}
      onClick={noop}
    />
  ),
};

const meta: Meta = { title: "Connect/FluentWidgetConnectButton", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "FluentWidgetConnectButton",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof FluentWidgetConnectButton> = {
  name: "Playground",
  tags: ["autodocs"],
  args: {
    connected: true,
    pending: false,
    addressLabel: formatAddress(FLUENT_ID),
    onClick: fn(),
  },
  render: (args) => <FluentWidgetConnectButton {...args} />,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button"));
    await expect(args.onClick).toHaveBeenCalledOnce();
  },
};
export const DisconnectedDesktop: Story = {
  name: "Disconnected · Desktop",
  ...DESKTOP,
  render: states.Disconnected,
};
export const DisconnectedMobile: Story = {
  name: "Disconnected · Mobile",
  ...MOBILE,
  render: states.Disconnected,
};
export const ConnectingDesktop: Story = {
  name: "Connecting · Desktop",
  ...DESKTOP,
  render: states.Connecting,
};
export const ConnectingMobile: Story = {
  name: "Connecting · Mobile",
  ...MOBILE,
  render: states.Connecting,
};
export const ConnectedDesktop: Story = {
  name: "Connected · Desktop",
  ...DESKTOP,
  render: states.Connected,
};
export const ConnectedMobile: Story = {
  name: "Connected · Mobile",
  ...MOBILE,
  render: states.Connected,
};
export const ConnectedWithXPictureDesktop: Story = {
  name: "Connected with X picture · Desktop",
  ...DESKTOP,
  render: states["Connected with X picture"],
};
export const ConnectedWithXPictureMobile: Story = {
  name: "Connected with X picture · Mobile",
  ...MOBILE,
  render: states["Connected with X picture"],
};
