import type { Meta, StoryObj } from "@storybook/react-vite";
import { AccountAvatar } from "@fluent.xyz/connect/internal/components/AccountAvatar";

import { APP_LOGO, X_PICTURE } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/** The avatar at the size the connect button and the account header give it. */
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex size-8 items-center justify-center overflow-hidden rounded-md bg-foreground/10 text-foreground">
      {children}
    </div>
  );
}

const states = {
  "Fluent mark": () => (
    <Frame>
      <AccountAvatar />
    </Frame>
  ),
  "Default logo": () => (
    <Frame>
      <AccountAvatar defaultLogoUrl={APP_LOGO} />
    </Frame>
  ),
  "Linked X picture": () => (
    <Frame>
      <AccountAvatar userAvatarUrl={X_PICTURE} defaultLogoUrl={APP_LOGO} />
    </Frame>
  ),
};

const meta: Meta = { title: "Connect/AccountAvatar", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "AccountAvatar",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof AccountAvatar> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { userAvatarUrl: X_PICTURE, defaultLogoUrl: APP_LOGO },
  render: (args) => (
    <Frame>
      <AccountAvatar {...args} />
    </Frame>
  ),
};
export const FluentMarkDesktop: Story = {
  name: "Fluent mark · Desktop",
  ...DESKTOP,
  render: states["Fluent mark"],
};
export const FluentMarkMobile: Story = {
  name: "Fluent mark · Mobile",
  ...MOBILE,
  render: states["Fluent mark"],
};
export const DefaultLogoDesktop: Story = {
  name: "Default logo · Desktop",
  ...DESKTOP,
  render: states["Default logo"],
};
export const DefaultLogoMobile: Story = {
  name: "Default logo · Mobile",
  ...MOBILE,
  render: states["Default logo"],
};
export const LinkedXPictureDesktop: Story = {
  name: "Linked X picture · Desktop",
  ...DESKTOP,
  render: states["Linked X picture"],
};
export const LinkedXPictureMobile: Story = {
  name: "Linked X picture · Mobile",
  ...MOBILE,
  render: states["Linked X picture"],
};
