import type { Meta, StoryObj } from "@storybook/react-vite";
import { BridgeForm } from "@fluent.xyz/connect/internal/bridge/BridgeForm";
import { expect } from "storybook/test";

import { FLUENT_ID } from "../fixtures";
import { withNetworkStubs } from "../networkStubs";
import {
  BRIDGE_ROUTE,
  FLUENT_RPC_STUBS,
  PRICE_STUBS,
  SOURCE_RPC_STUBS,
  sourceRpcStubs,
} from "../serviceStubs";
import { componentEntry, DESKTOP, MOBILE } from "../states";
import { withWagmi } from "../wagmiStub";

/*
 * The form reads the External wallet's balances and the bridge's message fee from the source
 * chain's RPC, through wagmi, and the token's price from the price feeds, as it mounts; a sent
 * Deposit's arrival is read from the Fluent RPC. Every story answers all three itself, so none
 * reaches a node or a feed. The wallet is wagmi's `mock` connector, which signs
 * nothing; an amount is typed in a `play` function, as the form takes none as a prop.
 */

const noop = () => {};

/** The Bridge page's form for a Deposit, on testnet. */
function ExampleForm({
  signedIn = true,
}: {
  /** A Fluent ID to credit the Deposit to; without one it goes to the External wallet. */
  signedIn?: boolean;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <BridgeForm
        route={BRIDGE_ROUTE}
        network="testnet"
        recipient={signedIn ? FLUENT_ID : undefined}
        onSignIn={noop}
        onOpenPortal={noop}
        onGoHome={noop}
      />
    </div>
  );
}

const states = {
  "No External wallet": () => <ExampleForm />,
  "Ready to deposit": () => <ExampleForm />,
  "Amount entered": () => <ExampleForm />,
  "Over the balance": () => <ExampleForm />,
  "No Fluent ID": () => <ExampleForm signedIn={false} />,
  "Contract wallet": () => <ExampleForm signedIn={false} />,
};

const meta: Meta = {
  title: "Bridging/BridgeForm",
  tags: ["!dev"],
  decorators: [withWagmi, withNetworkStubs],
  parameters: {
    stubs: [...SOURCE_RPC_STUBS, ...FLUENT_RPC_STUBS, ...PRICE_STUBS],
    externalWallet: true,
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

/** A `play` function that types `amount` once the wallet's balance shows, then waits for `shown`. */
const typed =
  (amount: string, shown: string): Story["play"] =>
  async ({ canvas, userEvent }) => {
    await canvas.findByText("1.5 ETH", { exact: false });
    await userEvent.type(canvas.getByRole("textbox", { name: "Amount to deposit in ETH" }), amount);
    await expect(await canvas.findByText(shown, { exact: false })).toBeVisible();
  };

const disconnected = { parameters: { externalWallet: false } };

export const Playground: StoryObj<typeof ExampleForm> = {
  name: "Playground",
  args: { signedIn: true },
  render: (args) => <ExampleForm {...args} />,
};
export const AllStates: Story = {
  name: "BridgeForm",
  tags: ["dev"],
  ...componentEntry(states, Playground),
};
export const NoExternalWalletDesktop: Story = {
  name: "No External wallet · Desktop",
  ...DESKTOP,
  ...disconnected,
  render: states["No External wallet"],
};
export const NoExternalWalletMobile: Story = {
  name: "No External wallet · Mobile",
  ...MOBILE,
  ...disconnected,
  render: states["No External wallet"],
};
export const ReadyToDepositDesktop: Story = {
  name: "Ready to deposit · Desktop",
  ...DESKTOP,
  render: states["Ready to deposit"],
};
export const ReadyToDepositMobile: Story = {
  name: "Ready to deposit · Mobile",
  ...MOBILE,
  render: states["Ready to deposit"],
};
export const AmountEnteredDesktop: Story = {
  name: "Amount entered · Desktop",
  ...DESKTOP,
  render: states["Amount entered"],
  play: typed("0.25", "Deposit to Fluent"),
};
export const AmountEnteredMobile: Story = {
  name: "Amount entered · Mobile",
  ...MOBILE,
  render: states["Amount entered"],
  play: typed("0.25", "Deposit to Fluent"),
};
export const OverTheBalanceDesktop: Story = {
  name: "Over the balance · Desktop",
  ...DESKTOP,
  render: states["Over the balance"],
  play: typed("5", "Maximum"),
};
export const OverTheBalanceMobile: Story = {
  name: "Over the balance · Mobile",
  ...MOBILE,
  render: states["Over the balance"],
  play: typed("5", "Maximum"),
};
export const NoFluentIdDesktop: Story = {
  name: "No Fluent ID · Desktop",
  ...DESKTOP,
  render: states["No Fluent ID"],
};
export const NoFluentIdMobile: Story = {
  name: "No Fluent ID · Mobile",
  ...MOBILE,
  render: states["No Fluent ID"],
};
/** The External wallet as a contract on the source chain, which the form does not credit. */
const contractWallet = {
  parameters: {
    stubs: [...sourceRpcStubs("0x6080604052"), ...FLUENT_RPC_STUBS, ...PRICE_STUBS],
  },
};
export const ContractWalletDesktop: Story = {
  name: "Contract wallet · Desktop",
  ...DESKTOP,
  ...contractWallet,
  render: states["Contract wallet"],
};
export const ContractWalletMobile: Story = {
  name: "Contract wallet · Mobile",
  ...MOBILE,
  ...contractWallet,
  render: states["Contract wallet"],
};
