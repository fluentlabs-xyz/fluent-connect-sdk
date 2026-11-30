import type { Meta, StoryObj } from "@storybook/react-vite";
import { SendTokenForm } from "@fluent.xyz/connect/internal/components/SendTokenForm";
import { getFluentChainForNetwork } from "@fluent.xyz/connect/internal/core/network";
import type {
  FluentTokenTransferRequest,
  FluentTokenTransferSender,
} from "@fluent.xyz/connect/internal/widget/tokenTransfer";

import {
  BALANCES,
  COUNTERPARTY,
  FLUENT_ID,
  TOKENS,
  USD_PRICES_BY_IDENTITY,
  token,
} from "../fixtures";
import { type NetworkStub, withNetworkStubs } from "../networkStubs";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

/*
 * The form estimates its fee over the testnet RPC once the recipient and the amount both pass
 * their checks. Every story answers those calls itself, so none reaches the chain, in a state
 * below or as the Playground's fields are filled in. A stub's body is one answer for every call,
 * so `eth_estimateGas` and `eth_gasPrice` both get 10,000,000: a fee of 0.0001 ETH.
 */
const RPC_STUBS: NetworkStub[] = getFluentChainForNetwork("testnet").rpcUrls.default.http.map(
  (url) => ({ url, body: { jsonrpc: "2.0", id: 0, result: "0x989680" } }),
);

const send: FluentTokenTransferSender = async () => ({ status: "rejected" });
const noop = () => {};

/** The Send page of a Fluent ID, with its form opened on `retry` when one is given. */
function ExampleSend({
  balancesBusy = false,
  erc20GasAvailable = true,
  retry,
}: {
  /** The balances are still loading: nothing is listed and the amount is not checked. */
  balancesBusy?: boolean;
  /** `false` for an External wallet, which pays its own native gas. */
  erc20GasAvailable?: boolean;
  /** The token, recipient and amount the page opens on. */
  retry?: FluentTokenTransferRequest;
}) {
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <SendTokenForm
        tokens={TOKENS}
        balances={balancesBusy ? [] : BALANCES}
        balancesBusy={balancesBusy}
        accountAddress={FLUENT_ID}
        usdPrices={USD_PRICES_BY_IDENTITY}
        gasTokens={TOKENS}
        defaultGasSymbol="ETH"
        erc20GasAvailable={erc20GasAvailable}
        onSend={send}
        onSent={noop}
        retry={retry}
      />
    </div>
  );
}

const states = {
  Empty: () => <ExampleSend />,
  "Loading balance": () => <ExampleSend balancesBusy />,
  "Insufficient balance": () => (
    <ExampleSend
      retry={{ token: token("USDnr"), to: COUNTERPARTY, amount: 500_000_000n, gasSymbol: "ETH" }}
    />
  ),
  "Ready to send": () => (
    <ExampleSend
      retry={{ token: token("USDnr"), to: COUNTERPARTY, amount: 25_000_000n, gasSymbol: "ETH" }}
    />
  ),
  "Own address": () => (
    <ExampleSend
      retry={{ token: token("USDnr"), to: FLUENT_ID, amount: 25_000_000n, gasSymbol: "ETH" }}
    />
  ),
  "External wallet": () => <ExampleSend erc20GasAvailable={false} />,
};

const meta: Meta = {
  title: "Tokens/SendTokenForm",
  tags: ["!dev"],
  decorators: [withNetworkStubs],
  parameters: {
    stubs: RPC_STUBS,
    a11y: {
      config: {
        rules: [
          // The token pill's aria-label "Token to send" leaves out the symbol it shows (WCAG 2.5.3); reported for the package.
          { id: "label-content-name-mismatch", enabled: false },
        ],
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "SendTokenForm",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleSend> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { balancesBusy: false, erc20GasAvailable: true },
  render: (args) => <ExampleSend {...args} />,
};
export const EmptyDesktop: Story = { name: "Empty · Desktop", ...DESKTOP, render: states.Empty };
export const EmptyMobile: Story = { name: "Empty · Mobile", ...MOBILE, render: states.Empty };
export const LoadingBalanceDesktop: Story = {
  name: "Loading balance · Desktop",
  ...DESKTOP,
  render: states["Loading balance"],
};
export const LoadingBalanceMobile: Story = {
  name: "Loading balance · Mobile",
  ...MOBILE,
  render: states["Loading balance"],
};
export const InsufficientBalanceDesktop: Story = {
  name: "Insufficient balance · Desktop",
  ...DESKTOP,
  render: states["Insufficient balance"],
};
export const InsufficientBalanceMobile: Story = {
  name: "Insufficient balance · Mobile",
  ...MOBILE,
  render: states["Insufficient balance"],
};
export const ReadyToSendDesktop: Story = {
  name: "Ready to send · Desktop",
  ...DESKTOP,
  render: states["Ready to send"],
};
export const ReadyToSendMobile: Story = {
  name: "Ready to send · Mobile",
  ...MOBILE,
  render: states["Ready to send"],
};
export const OwnAddressDesktop: Story = {
  name: "Own address · Desktop",
  ...DESKTOP,
  render: states["Own address"],
};
export const OwnAddressMobile: Story = {
  name: "Own address · Mobile",
  ...MOBILE,
  render: states["Own address"],
};
export const ExternalWalletDesktop: Story = {
  name: "External wallet · Desktop",
  ...DESKTOP,
  render: states["External wallet"],
};
export const ExternalWalletMobile: Story = {
  name: "External wallet · Mobile",
  ...MOBILE,
  render: states["External wallet"],
};
