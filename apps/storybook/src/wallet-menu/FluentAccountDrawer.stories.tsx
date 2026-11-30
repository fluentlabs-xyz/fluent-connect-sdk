import type { Meta, StoryObj } from "@storybook/react-vite";
import { FluentWidgetConnectButton } from "@fluent.xyz/connect/internal/components/FluentWidgetConnectButton";
import { useIsMobile } from "@fluent.xyz/connect/internal/hooks/use-mobile";
import { formatAddress } from "@fluent.xyz/connect/internal/utils/formatAddress";
import { FluentAccountDrawer } from "@fluent.xyz/connect/internal/widget/components/FluentAccountDrawer";

import { FLUENT_ID, X_PICTURE } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const noop = () => {};

/** A stand-in for the wallet menu card the widget puts in the drawer. */
function MenuCard({ text }: { text: string }) {
  return (
    <div className="flex h-40 items-center justify-center rounded-2xl bg-white/5 text-sm text-foreground/60">
      {text}
    </div>
  );
}

/**
 * The drawer pinned open on a connected account, laid out for the frame's width as the widget
 * lays it out for the window's: a bottom sheet on a phone, a side panel on a desktop.
 */
function ExampleDrawer({
  open = true,
  address = FLUENT_ID,
  subPageTitle,
  subPageDismiss,
  userAvatarUrl,
  content = "Tokens and Activity",
}: {
  open?: boolean;
  /** The account header's address; without one the header reads "Connected". */
  address?: string;
  /** Turns the header into a sub-page's title and its way out. */
  subPageTitle?: string;
  subPageDismiss?: "back" | "close";
  userAvatarUrl?: string;
  /** What the stand-in for the wallet menu card says. */
  content?: string;
}) {
  const isMobile = useIsMobile() ?? false;
  return (
    <FluentAccountDrawer
      accountOpen={open}
      setAccountOpen={noop}
      hasConnectedAccount
      isMobile={isMobile}
      connectButton={
        <FluentWidgetConnectButton
          connected
          addressLabel={formatAddress(FLUENT_ID)}
          userAvatarUrl={userAvatarUrl}
          onClick={noop}
        />
      }
      accountMenuAddress={address}
      onAccountMenuAction={noop}
      subPageTitle={subPageTitle}
      onCloseSubPage={noop}
      subPageDismiss={subPageDismiss}
      // Pinned open: a click outside the drawer does not close a story.
      modal={false}
      disablePointerDismissal
      userAvatarUrl={userAvatarUrl}
    >
      <MenuCard text={content} />
    </FluentAccountDrawer>
  );
}

const states = {
  Closed: () => <ExampleDrawer open={false} />,
  "Wallet menu": () => <ExampleDrawer />,
  "With X picture": () => <ExampleDrawer userAvatarUrl={X_PICTURE} />,
  "Sub-page": () => <ExampleDrawer subPageTitle="Settings" content="Settings" />,
  "Review page": () => (
    <ExampleDrawer subPageTitle="Review" subPageDismiss="close" content="A Review" />
  ),
};

const meta: Meta = { title: "Wallet menu/FluentAccountDrawer", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "FluentAccountDrawer",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDrawer> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { open: true, address: FLUENT_ID, subPageTitle: "", content: "Tokens and Activity" },
  argTypes: { subPageDismiss: { control: "radio", options: ["back", "close"] } },
  render: (args) => <ExampleDrawer {...args} subPageTitle={args.subPageTitle || undefined} />,
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const WalletMenuDesktop: Story = {
  name: "Wallet menu · Desktop",
  ...DESKTOP,
  render: states["Wallet menu"],
};
export const WalletMenuMobile: Story = {
  name: "Wallet menu · Mobile",
  ...MOBILE,
  render: states["Wallet menu"],
};
export const WithXPictureDesktop: Story = {
  name: "With X picture · Desktop",
  ...DESKTOP,
  render: states["With X picture"],
};
export const WithXPictureMobile: Story = {
  name: "With X picture · Mobile",
  ...MOBILE,
  render: states["With X picture"],
};
export const SubPageDesktop: Story = {
  name: "Sub-page · Desktop",
  ...DESKTOP,
  render: states["Sub-page"],
};
export const SubPageMobile: Story = {
  name: "Sub-page · Mobile",
  ...MOBILE,
  render: states["Sub-page"],
};
export const ReviewPageDesktop: Story = {
  name: "Review page · Desktop",
  ...DESKTOP,
  render: states["Review page"],
};
export const ReviewPageMobile: Story = {
  name: "Review page · Mobile",
  ...MOBILE,
  render: states["Review page"],
};
