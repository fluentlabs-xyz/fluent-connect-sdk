import type { Meta, StoryObj } from "@storybook/react-vite";
import { WalletMenuTokenList } from "@fluent.xyz/connect/internal/components/WalletMenuTokenList";
import type { FluentUserTokenAddResult } from "@fluent.xyz/connect/internal/core/userTokens";
import { expect } from "storybook/test";

import { BALANCES, FLUENT_ID, TOKENS, USD_PRICES_BY_IDENTITY } from "../fixtures";
import { withNetworkStubs } from "../networkStubs";
import { FLUENT_RPC_STUBS, USER_TOKEN } from "../serviceStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/*
 * The list renders the balances it is given; its Add token form reads a pasted contract over the
 * testnet RPC, which every story answers itself, so none reaches the chain. The form opens on a
 * press, so the state that shows it presses Add token and types an address in its `play`.
 */

/** The fixture balances as the balance reader returns them: formatted for display. */
const FORMATTED: Readonly<Record<string, string>> = { ETH: "0.25", USDnr: "120", BLEND: "3400" };
const READY = BALANCES.map((entry) => ({ ...entry, formatted: FORMATTED[entry.symbol] ?? null }));

const add = async (): Promise<FluentUserTokenAddResult> => ({ status: "added" });
const remove = async () => {};

/** The Tokens panel of a Fluent ID's wallet menu. */
function ExampleList({
  connected = true,
  busy = false,
  failed = false,
  error,
}: {
  /** A Fluent ID is connected; without one there are no balances to read. */
  connected?: boolean;
  /** The balances are still loading. */
  busy?: boolean;
  /** Every balance read failed. */
  failed?: boolean;
  /** A token write the store could not complete. */
  error?: string;
}) {
  const balances = busy
    ? []
    : failed
      ? BALANCES.map((entry) => ({ ...entry, raw: null, status: "error" as const }))
      : READY;
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <WalletMenuTokenList
        accountAddress={connected ? FLUENT_ID : undefined}
        balances={connected ? balances : []}
        busy={busy}
        usdPrices={USD_PRICES_BY_IDENTITY}
        tokens={TOKENS}
        selectedSymbol="ETH"
        onAddUserToken={add}
        onRemoveUserToken={remove}
        error={error}
      />
    </div>
  );
}

const states = {
  Balances: () => <ExampleList />,
  "No account": () => <ExampleList connected={false} />,
  "Balances loading": () => <ExampleList busy />,
  "Balances failed": () => <ExampleList failed />,
  "Write failed": () => <ExampleList error="The token could not be removed. Please try again." />,
  "Adding a token": () => <ExampleList />,
};

const meta: Meta = {
  title: "Wallet menu/WalletMenuTokenList",
  tags: ["!dev"],
  decorators: [withNetworkStubs],
  parameters: { stubs: FLUENT_RPC_STUBS },
};
export default meta;
type Story = StoryObj;

/** Opens the Add token form and pastes a token's address, as a person adding one does. */
const addToken: Story["play"] = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button", { name: /Add token/ }));
  await userEvent.type(
    canvas.getByRole("textbox", { name: "Token contract address" }),
    USER_TOKEN.address,
  );
  await expect(await canvas.findByText(USER_TOKEN.name)).toBeVisible();
};

export const AllStates: Story = {
  name: "WalletMenuTokenList",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleList> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { connected: true, busy: false, failed: false },
  render: (args) => <ExampleList {...args} />,
};
export const BalancesDesktop: Story = {
  name: "Balances · Desktop",
  ...DESKTOP,
  render: states.Balances,
};
export const BalancesMobile: Story = {
  name: "Balances · Mobile",
  ...MOBILE,
  render: states.Balances,
};
export const NoAccountDesktop: Story = {
  name: "No account · Desktop",
  ...DESKTOP,
  render: states["No account"],
};
export const NoAccountMobile: Story = {
  name: "No account · Mobile",
  ...MOBILE,
  render: states["No account"],
};
export const BalancesLoadingDesktop: Story = {
  name: "Balances loading · Desktop",
  ...DESKTOP,
  render: states["Balances loading"],
};
export const BalancesLoadingMobile: Story = {
  name: "Balances loading · Mobile",
  ...MOBILE,
  render: states["Balances loading"],
};
export const BalancesFailedDesktop: Story = {
  name: "Balances failed · Desktop",
  ...DESKTOP,
  render: states["Balances failed"],
};
export const BalancesFailedMobile: Story = {
  name: "Balances failed · Mobile",
  ...MOBILE,
  render: states["Balances failed"],
};
export const WriteFailedDesktop: Story = {
  name: "Write failed · Desktop",
  ...DESKTOP,
  render: states["Write failed"],
};
export const WriteFailedMobile: Story = {
  name: "Write failed · Mobile",
  ...MOBILE,
  render: states["Write failed"],
};
export const AddingATokenDesktop: Story = {
  name: "Adding a token · Desktop",
  ...DESKTOP,
  render: states["Adding a token"],
  play: addToken,
};
export const AddingATokenMobile: Story = {
  name: "Adding a token · Mobile",
  ...MOBILE,
  render: states["Adding a token"],
  play: addToken,
};
