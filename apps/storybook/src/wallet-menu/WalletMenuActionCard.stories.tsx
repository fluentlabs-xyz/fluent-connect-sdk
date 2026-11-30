import type { Meta, StoryObj } from "@storybook/react-vite";
import { WalletMenuActionCard } from "@fluent.xyz/connect/internal/components/WalletMenuActionCard";
import type { FluentStoredSession } from "@fluent.xyz/connect/internal/core/config";
import { useState } from "react";

import { COUNTERPARTY, EXTERNAL_WALLET, FLUENT_ID, track, WIDGET_CONFIG } from "../fixtures";
import { type NetworkStub, withNetworkStubs } from "../networkStubs";
import {
  EXPLORER_STUBS,
  FAMILIES_STUBS,
  FLUENT_RPC_FAILING_STUBS,
  FLUENT_RPC_STALLED_STUBS,
  FLUENT_RPC_STUBS,
  PRICE_STUBS,
} from "../serviceStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/*
 * The card reads the account's balances over the testnet RPC and their prices from the price
 * feeds as it mounts, a Fluent ID's reputation families from the service, and on Activity its
 * history from the explorer. Every story answers each itself, so none reaches a node, a feed, the
 * service or the explorer: the balances come from the fixtures, or the RPC fails or stalls in the
 * states that say so, and the explorer lists nothing.
 */

/** A Widget session for the fixture Fluent ID, holding no real token. */
const SESSION: FluentStoredSession = {
  app: {
    mode: "origin",
    origin: "https://storybook.invalid",
    installationId: "storybook",
    appName: "Fluent Chess",
  },
  user: { id: "storybook-user" },
  wallet: { smartAccountAddress: FLUENT_ID, signerAddress: COUNTERPARTY },
  scopes: ["openid", "profile", "wallet"],
  issuedAt: Date.parse("2026-09-25T10:00:00Z") / 1000,
  idToken: "storybook.not-a-real-token.signature",
};

const noop = () => {};

/** The wallet menu's Home card, with the tab and the Home panel it opens on. */
function ExampleCard({
  signedIn = true,
  externalWallet = false,
  startTab = "home",
  startPanel = "tokens",
}: {
  /** A Widget session for the Fluent ID; without one the card shows the disconnected state. */
  signedIn?: boolean;
  /** An External wallet connected beside the Fluent ID. */
  externalWallet?: boolean;
  /** "home" or "settings". */
  startTab?: string;
  /** The Home panel: "tokens", "activity" or "reputation". */
  startPanel?: string;
}) {
  const [tab, setTab] = useState(startTab);
  const [panel, setPanel] = useState(startPanel);
  const [gasPaymentToken, setGasPaymentToken] = useState("ETH");
  const [silentSigning, setSilentSigning] = useState(true);
  const session = signedIn ? SESSION : null;
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <WalletMenuActionCard
        track={track}
        session={session}
        smartAccountAddress={session?.wallet.smartAccountAddress}
        externalWalletAddress={externalWallet ? EXTERNAL_WALLET : undefined}
        faucetBusy={false}
        onFaucet={noop}
        config={WIDGET_CONFIG}
        gasPaymentToken={gasPaymentToken}
        onGasPaymentTokenChange={setGasPaymentToken}
        silentSigningEnabled={silentSigning}
        onSilentSigningChange={setSilentSigning}
        onDisconnect={noop}
        onConnectWithX={noop}
        tab={tab}
        onTabChange={setTab}
        panel={panel}
        onPanelChange={setPanel}
        gasContext={{ erc20Gas: true, sponsorshipAvailable: false }}
      />
    </div>
  );
}

const STUBS: NetworkStub[] = [
  ...FLUENT_RPC_STUBS,
  ...PRICE_STUBS,
  ...FAMILIES_STUBS,
  ...EXPLORER_STUBS,
];

/** Each state's render; the loading and failed states answer the RPC with their own stubs. */
const states = {
  Disconnected: () => <ExampleCard signedIn={false} />,
  "Fluent ID": () => <ExampleCard />,
  // Activity is where the External wallet shows: its list switches between the two accounts.
  "Fluent ID with External wallet": () => <ExampleCard externalWallet startPanel="activity" />,
  "Balances loading": () => <ExampleCard />,
  "Balances failed": () => <ExampleCard />,
  Settings: () => <ExampleCard startTab="settings" />,
};

const meta: Meta = {
  title: "Wallet menu/WalletMenuActionCard",
  tags: ["!dev"],
  decorators: [withNetworkStubs],
  parameters: { stubs: STUBS },
};
export default meta;
type Story = StoryObj;

/** The a11y rules the Settings tab breaks in the package, each off beside its reason. */
const settingsA11y = {
  a11y: {
    config: {
      rules: [
        // The Gas payment select's trigger has no accessible name: its label is not tied to it (WCAG 4.1.2); reported for the package.
        { id: "button-name", enabled: false },
      ],
    },
  },
};

const loading = {
  parameters: {
    stubs: [...FLUENT_RPC_STALLED_STUBS, ...PRICE_STUBS, ...FAMILIES_STUBS, ...EXPLORER_STUBS],
  },
};
const failed = {
  parameters: {
    stubs: [...FLUENT_RPC_FAILING_STUBS, ...PRICE_STUBS, ...FAMILIES_STUBS, ...EXPLORER_STUBS],
  },
};

export const AllStates: Story = {
  name: "WalletMenuActionCard",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleCard> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { signedIn: true, externalWallet: false, startTab: "home", startPanel: "tokens" },
  // The card reads its tab and panel once, as it mounts, so a change in Controls mounts it anew.
  render: (args) => <ExampleCard key={`${args.startTab}:${args.startPanel}`} {...args} />,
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
export const FluentIdDesktop: Story = {
  name: "Fluent ID · Desktop",
  ...DESKTOP,
  render: states["Fluent ID"],
};
export const FluentIdMobile: Story = {
  name: "Fluent ID · Mobile",
  ...MOBILE,
  render: states["Fluent ID"],
};
export const FluentIdWithExternalWalletDesktop: Story = {
  name: "Fluent ID with External wallet · Desktop",
  ...DESKTOP,
  render: states["Fluent ID with External wallet"],
};
export const FluentIdWithExternalWalletMobile: Story = {
  name: "Fluent ID with External wallet · Mobile",
  ...MOBILE,
  render: states["Fluent ID with External wallet"],
};
export const BalancesLoadingDesktop: Story = {
  name: "Balances loading · Desktop",
  ...DESKTOP,
  ...loading,
  render: states["Balances loading"],
};
export const BalancesLoadingMobile: Story = {
  name: "Balances loading · Mobile",
  ...MOBILE,
  ...loading,
  render: states["Balances loading"],
};
export const BalancesFailedDesktop: Story = {
  name: "Balances failed · Desktop",
  ...DESKTOP,
  ...failed,
  render: states["Balances failed"],
};
export const BalancesFailedMobile: Story = {
  name: "Balances failed · Mobile",
  ...MOBILE,
  ...failed,
  render: states["Balances failed"],
};
export const SettingsDesktop: Story = {
  name: "Settings · Desktop",
  ...DESKTOP,
  parameters: settingsA11y,
  render: states.Settings,
};
export const SettingsMobile: Story = {
  name: "Settings · Mobile",
  ...MOBILE,
  parameters: settingsA11y,
  render: states.Settings,
};
