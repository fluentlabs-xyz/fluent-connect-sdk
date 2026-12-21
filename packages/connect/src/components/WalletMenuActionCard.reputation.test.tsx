/**
 * @vitest-environment jsdom
 *
 * What the card's Reputation panel says while there is no Fluent ID to read reputation for: an
 * External wallet is offered the sign-in that leads to one, and a card with no account is not.
 *
 * Fakes:
 * - `fetch`, which no test here may reach: with no session the families request never leaves.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FluentWidgetConfig } from "../core/config";
import { WalletMenuActionCard } from "./WalletMenuActionCard";

const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222" as const;

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "mainnet",
  disableAnalytics: true,
};

type CardProps = ComponentProps<typeof WalletMenuActionCard>;

function renderReputationPanel(overrides: Partial<CardProps> = {}) {
  render(
    <WalletMenuActionCard
      track={() => {}}
      session={null}
      faucetBusy={false}
      onFaucet={() => {}}
      config={CONFIG}
      gasPaymentToken="USDnr"
      onGasPaymentTokenChange={() => {}}
      silentSigningEnabled={false}
      onSilentSigningChange={() => {}}
      onDisconnect={() => {}}
      onConnectWithX={() => {}}
      tab="home"
      onTabChange={() => {}}
      panel="reputation"
      {...overrides}
    />,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in tests");
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WalletMenuActionCard's Reputation panel with no Fluent ID", () => {
  it("offers an External wallet the sign-in with X", () => {
    const onConnectWithX = vi.fn();
    renderReputationPanel({
      connectedAddress: EXTERNAL_WALLET,
      accountKind: "eoa",
      onConnectWithX,
    });

    expect(screen.getByText("Connect with X to see your reputation")).toBeTruthy();
    expect(screen.queryByText("Not connected")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Connect with X" }));

    expect(onConnectWithX).toHaveBeenCalledTimes(1);
  });

  it("offers no sign-in where there is no account at all", () => {
    renderReputationPanel();

    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByText("Connect with Fluent ID to see your reputation.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect with X" })).toBeNull();
  });
});
