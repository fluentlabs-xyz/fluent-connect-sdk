import type { Meta, StoryObj } from "@storybook/react-vite";
import { AddTokenForm } from "@fluent.xyz/connect/internal/components/AddTokenForm";
import type { FluentUserTokenAddResult } from "@fluent.xyz/connect/internal/core/userTokens";
import { expect } from "storybook/test";

import { TOKENS, token } from "../fixtures";
import { withNetworkStubs } from "../networkStubs";
import { FLUENT_RPC_STUBS, IMPOSTOR_TOKEN, USER_TOKEN } from "../serviceStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/*
 * The form reads a pasted contract's name, symbol and decimals over the testnet RPC as soon as
 * the field holds an address. The form takes no address as a prop, so each state past the empty
 * one types its address in a `play` function; the RPC stubs answer the reads, so none reaches
 * the chain.
 */

const add = async (): Promise<FluentUserTokenAddResult> => ({ status: "added" });
const noop = () => {};

/** The Add token form under the Default tokens' list, as the token list opens it. */
function ExampleForm({
  listed = true,
}: {
  /** The Default tokens are already listed. */ listed?: boolean;
}) {
  const tokens = listed ? TOKENS : [];
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <AddTokenForm
        existingSymbols={new Set(tokens.map((entry) => entry.symbol.toLowerCase()))}
        listedIdentities={new Set(tokens.map((entry) => entry.identity))}
        onAdd={add}
        onClose={noop}
      />
    </div>
  );
}

/** A `play` function that types `address` into the field and waits for `shown` to appear. */
const typed =
  (address: string, shown: string): Story["play"] =>
  async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole("textbox", { name: "Token contract address" }), address);
    await expect(await canvas.findByText(shown, { exact: false })).toBeVisible();
  };

const states = {
  Empty: () => <ExampleForm />,
  "Not an address": () => <ExampleForm />,
  "Token found": () => <ExampleForm />,
  "Symbol already listed": () => <ExampleForm />,
  "Already on the list": () => <ExampleForm />,
  "No token at the address": () => <ExampleForm />,
};

const usdnr = token("USDnr").address ?? "";

/** Each state's `play`: the address it types and the text that shows it arrived. */
const plays = {
  "Not an address": typed("0x1234", "That is not a contract address."),
  "Token found": typed(USER_TOKEN.address, USER_TOKEN.name),
  "Symbol already listed": typed(IMPOSTOR_TOKEN.address, "is already on your list"),
  "Already on the list": typed(usdnr, "This token is already on your list."),
  "No token at the address": typed(
    "0x000000000000000000000000000000000000dead",
    "No token found at this address.",
  ),
};

const meta: Meta = {
  title: "Tokens/AddTokenForm",
  tags: ["!dev"],
  decorators: [withNetworkStubs],
  parameters: { stubs: FLUENT_RPC_STUBS },
};
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "AddTokenForm",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleForm> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { listed: true },
  render: (args) => <ExampleForm {...args} />,
};
export const EmptyDesktop: Story = { name: "Empty · Desktop", ...DESKTOP, render: states.Empty };
export const EmptyMobile: Story = { name: "Empty · Mobile", ...MOBILE, render: states.Empty };
export const NotAnAddressDesktop: Story = {
  name: "Not an address · Desktop",
  ...DESKTOP,
  render: states["Not an address"],
  play: plays["Not an address"],
};
export const NotAnAddressMobile: Story = {
  name: "Not an address · Mobile",
  ...MOBILE,
  render: states["Not an address"],
  play: plays["Not an address"],
};
export const TokenFoundDesktop: Story = {
  name: "Token found · Desktop",
  ...DESKTOP,
  render: states["Token found"],
  play: plays["Token found"],
};
export const TokenFoundMobile: Story = {
  name: "Token found · Mobile",
  ...MOBILE,
  render: states["Token found"],
  play: plays["Token found"],
};
export const SymbolAlreadyListedDesktop: Story = {
  name: "Symbol already listed · Desktop",
  ...DESKTOP,
  render: states["Symbol already listed"],
  play: plays["Symbol already listed"],
};
export const SymbolAlreadyListedMobile: Story = {
  name: "Symbol already listed · Mobile",
  ...MOBILE,
  render: states["Symbol already listed"],
  play: plays["Symbol already listed"],
};
export const AlreadyOnTheListDesktop: Story = {
  name: "Already on the list · Desktop",
  ...DESKTOP,
  render: states["Already on the list"],
  play: plays["Already on the list"],
};
export const AlreadyOnTheListMobile: Story = {
  name: "Already on the list · Mobile",
  ...MOBILE,
  render: states["Already on the list"],
  play: plays["Already on the list"],
};
export const NoTokenAtTheAddressDesktop: Story = {
  name: "No token at the address · Desktop",
  ...DESKTOP,
  render: states["No token at the address"],
  play: plays["No token at the address"],
};
export const NoTokenAtTheAddressMobile: Story = {
  name: "No token at the address · Mobile",
  ...MOBILE,
  render: states["No token at the address"],
  play: plays["No token at the address"],
};
