import type { Meta, StoryObj } from "@storybook/react-vite";
import { InlineConnectModal } from "@fluent.xyz/connect/internal/components/InlineConnectModal";
import type { FluentExternalWalletState } from "@fluent.xyz/connect/internal/core/types";
import { Button } from "@fluent.xyz/connect/internal/ui/button";
import { useState } from "react";
import { expect, screen, waitFor } from "storybook/test";

import { APP_LOGO, track, WIDGET_CONFIG } from "../fixtures";
import { type PrivySession, withPrivyStub } from "../privyStub";
import { componentEntry, DESKTOP, MOBILE } from "../states";

/*
 * The connect dialog reads the page's Privy session through the widget's Privy seam, which every
 * story serves from `withPrivyStub`: each state declares the session in `parameters.privy`, and
 * nothing reaches Privy. A method that would sign in rejects, so a press shows the dialog's error.
 */

const noop = () => {};

/** An External wallet the App can connect, with two wallets the dialog offers inline. */
const WALLET: FluentExternalWalletState = {
  configured: true,
  connected: false,
  choices: [
    { id: "injected", name: "Browser wallet", icon: APP_LOGO },
    { id: "walletConnect", name: "WalletConnect", handoff: true },
  ],
  connectChoice: async () => {},
  open: noop,
  disconnect: async () => {},
  switchChain: async () => {},
};

/** The dialog for an App named `appName`, open unless `open` says otherwise. */
function ExampleModal({
  open = true,
  onClose = noop,
  appName = "Fluent Chess",
  walletConfigured = true,
  walletConnected = false,
  loginError,
  signInRefusal,
}: {
  /** Whether the dialog shows. */
  open?: boolean;
  /** Told when the dialog is dismissed. */
  onClose?: () => void;
  /** The App the dialog connects to, named in its description. */
  appName?: string;
  /** Whether the App can connect an External wallet; `false` disables its row. */
  walletConfigured?: boolean;
  /** Whether that External wallet is connected, which leaves the dialog the Fluent methods alone. */
  walletConnected?: boolean;
  /** The last login failure the widget reported. */
  loginError?: string;
  /** Why the sign-in cannot complete on the page's Privy session. */
  signInRefusal?: string;
}) {
  return (
    <InlineConnectModal
      track={track}
      open={open}
      onClose={onClose}
      onFluentLogin={noop}
      onExternalWalletSelected={noop}
      wallet={walletConfigured ? { ...WALLET, connected: walletConnected } : null}
      config={{ ...WIDGET_CONFIG, appName }}
      loginError={loginError}
      signInRefusal={signInRefusal}
    />
  );
}

/**
 * A button that opens the dialog, so the Docs page is not covered by it until asked: the dialog is
 * modal and hides the page behind it.
 */
function PlaygroundModal({
  appName,
  walletConfigured,
}: {
  /** The App the dialog connects to, named in its description. */
  appName?: string;
  /** Whether the App can connect an External wallet; `false` disables its row. */
  walletConfigured?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Sign in</Button>
      <ExampleModal
        appName={appName}
        walletConfigured={walletConfigured}
        open={open}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

/** A Privy user who has signed in and has a Signer, so the dialog waits on the widget. */
const SIGNED_IN: PrivySession = {
  ready: true,
  authenticated: true,
  userId: "did:privy:storybook",
  hasSigner: true,
};

const states = {
  "Sign in": () => <ExampleModal />,
  "Privy loading": () => <ExampleModal />,
  "Other wallets": () => <ExampleModal />,
  "No External wallet": () => <ExampleModal walletConfigured={false} />,
  "External wallet connected": () => <ExampleModal walletConnected />,
  "Preparing your account": () => <ExampleModal />,
  "Sign-in failed": () => (
    <ExampleModal loginError="The service could not verify the sign-in. Please try again." />
  ),
  "Sign-in refused": () => (
    <ExampleModal signInRefusal="This page is signed in to an External wallet. Sign out of it first." />
  ),
};

/** The Privy session each state renders under; the signed-out, loaded one when absent. */
const sessions: Partial<Record<keyof typeof states, PrivySession>> = {
  "Privy loading": { ready: false, authenticated: false },
  "Preparing your account": SIGNED_IN,
  "Sign-in failed": SIGNED_IN,
  "Sign-in refused": SIGNED_IN,
};

const meta: Meta = {
  title: "Connect/InlineConnectModal",
  tags: ["!dev"],
  decorators: [withPrivyStub],
  parameters: {
    a11y: {
      config: {
        rules: [
          // The SDK version badge under the dialog is 9 px text at a 3.18:1 contrast (WCAG 1.4.3); reported for the package.
          { id: "color-contrast", enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/** The fields of the `· Desktop` or `· Mobile` story of `state`. */
const story = (state: keyof typeof states, variant: typeof DESKTOP): Story => ({
  ...variant,
  render: states[state],
  parameters: sessions[state] ? { privy: sessions[state] } : {},
});

export const Playground: StoryObj<typeof PlaygroundModal> = {
  name: "Playground",
  args: { appName: "Fluent Chess", walletConfigured: true },
  render: (args) => <PlaygroundModal {...args} />,
};
export const AllStates: Story = {
  name: "InlineConnectModal",
  tags: ["dev"],
  ...componentEntry(states, Playground),
};
export const SignInDesktop: Story = { name: "Sign in · Desktop", ...story("Sign in", DESKTOP) };
export const SignInMobile: Story = { name: "Sign in · Mobile", ...story("Sign in", MOBILE) };
export const PrivyLoadingDesktop: Story = {
  name: "Privy loading · Desktop",
  ...story("Privy loading", DESKTOP),
};
export const PrivyLoadingMobile: Story = {
  name: "Privy loading · Mobile",
  ...story("Privy loading", MOBILE),
};
/** Expands the wallet row into the wallets the App offers inline. */
const showWallets: Story["play"] = async ({ userEvent }) => {
  await userEvent.click(await screen.findByRole("button", { name: "Connect with other wallets" }));
  const wallet = await screen.findByRole("button", { name: "Browser wallet" });
  // The list fades in, so it is visible once its animation has started.
  await waitFor(() => expect(wallet).toBeVisible());
};
export const OtherWalletsDesktop: Story = {
  name: "Other wallets · Desktop",
  ...story("Other wallets", DESKTOP),
  play: showWallets,
};
export const OtherWalletsMobile: Story = {
  name: "Other wallets · Mobile",
  ...story("Other wallets", MOBILE),
  play: showWallets,
};
export const NoExternalWalletDesktop: Story = {
  name: "No External wallet · Desktop",
  ...story("No External wallet", DESKTOP),
};
export const NoExternalWalletMobile: Story = {
  name: "No External wallet · Mobile",
  ...story("No External wallet", MOBILE),
};
export const ExternalWalletConnectedDesktop: Story = {
  name: "External wallet connected · Desktop",
  ...story("External wallet connected", DESKTOP),
};
export const ExternalWalletConnectedMobile: Story = {
  name: "External wallet connected · Mobile",
  ...story("External wallet connected", MOBILE),
};
export const PreparingYourAccountDesktop: Story = {
  name: "Preparing your account · Desktop",
  ...story("Preparing your account", DESKTOP),
};
export const PreparingYourAccountMobile: Story = {
  name: "Preparing your account · Mobile",
  ...story("Preparing your account", MOBILE),
};
export const SignInFailedDesktop: Story = {
  name: "Sign-in failed · Desktop",
  ...story("Sign-in failed", DESKTOP),
};
export const SignInFailedMobile: Story = {
  name: "Sign-in failed · Mobile",
  ...story("Sign-in failed", MOBILE),
};
export const SignInRefusedDesktop: Story = {
  name: "Sign-in refused · Desktop",
  ...story("Sign-in refused", DESKTOP),
};
export const SignInRefusedMobile: Story = {
  name: "Sign-in refused · Mobile",
  ...story("Sign-in refused", MOBILE),
};
