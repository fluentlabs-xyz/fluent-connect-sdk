import type { Meta, StoryObj } from "@storybook/react-vite";
import { BridgeScreen } from "@fluent.xyz/connect/internal/bridge/BridgeScreen";

import { FLUENT_ID, track, WIDGET_CONFIG } from "../fixtures";
import { withNetworkStubs } from "../networkStubs";
import { FLUENT_RPC_STUBS, PRICE_STUBS, SOURCE_RPC_STUBS } from "../serviceStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";
import { withWagmi } from "../wagmiStub";

const noop = () => {};

/** The Bridge page of the wallet menu. */
function ExampleScreen({
  signedIn = true,
}: {
  /** A Fluent ID to credit the Deposit to. */ signedIn?: boolean;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <BridgeScreen
        config={WIDGET_CONFIG}
        recipient={signedIn ? FLUENT_ID : undefined}
        onSignIn={noop}
        track={track}
        onGoHome={noop}
      />
    </div>
  );
}

const states = {
  "No External wallet": () => <ExampleScreen />,
  "External wallet": () => <ExampleScreen />,
  "No Fluent ID": () => <ExampleScreen signedIn={false} />,
  "Bridging unavailable": () => <ExampleScreen />,
};

const meta: Meta = {
  title: "Bridging/BridgeScreen",
  tags: ["!dev"],
  decorators: [withWagmi, withNetworkStubs],
  parameters: {
    stubs: [...SOURCE_RPC_STUBS, ...FLUENT_RPC_STUBS, ...PRICE_STUBS],
    a11y: {
      config: {
        rules: [
          // The token pill's aria-label "Token to deposit" leaves out the symbol it shows (WCAG 2.5.3); reported for the package.
          { id: "label-content-name-mismatch", enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const connected = { parameters: { externalWallet: true } };
const bare = { parameters: { wagmi: false } };

export const AllStates: Story = {
  name: "BridgeScreen",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleScreen> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { signedIn: true },
  render: (args) => <ExampleScreen {...args} />,
};
export const NoExternalWalletDesktop: Story = {
  name: "No External wallet · Desktop",
  ...DESKTOP,
  render: states["No External wallet"],
};
export const NoExternalWalletMobile: Story = {
  name: "No External wallet · Mobile",
  ...MOBILE,
  render: states["No External wallet"],
};
export const ExternalWalletDesktop: Story = {
  name: "External wallet · Desktop",
  ...DESKTOP,
  ...connected,
  render: states["External wallet"],
};
export const ExternalWalletMobile: Story = {
  name: "External wallet · Mobile",
  ...MOBILE,
  ...connected,
  render: states["External wallet"],
};
export const NoFluentIdDesktop: Story = {
  name: "No Fluent ID · Desktop",
  ...DESKTOP,
  ...connected,
  render: states["No Fluent ID"],
};
export const NoFluentIdMobile: Story = {
  name: "No Fluent ID · Mobile",
  ...MOBILE,
  ...connected,
  render: states["No Fluent ID"],
};
export const BridgingUnavailableDesktop: Story = {
  name: "Bridging unavailable · Desktop",
  ...DESKTOP,
  ...bare,
  render: states["Bridging unavailable"],
};
export const BridgingUnavailableMobile: Story = {
  name: "Bridging unavailable · Mobile",
  ...MOBILE,
  ...bare,
  render: states["Bridging unavailable"],
};
