import type { Meta, StoryObj } from "@storybook/react-vite";
import { BridgeScreen } from "@fluent.xyz/connect/internal/bridge/BridgeScreen";
import { FluentWidgetConnectButton } from "@fluent.xyz/connect/internal/components/FluentWidgetConnectButton";
import { TransactionReviewScreen } from "@fluent.xyz/connect/internal/components/TransactionReviewScreen";
import { WalletMenuActionCard } from "@fluent.xyz/connect/internal/components/WalletMenuActionCard";
import { useIsMobile } from "@fluent.xyz/connect/internal/hooks/use-mobile";
import { formatAddress } from "@fluent.xyz/connect/internal/utils/formatAddress";
import {
  createFluentBatchOp,
  type FluentBatchOperationReview,
} from "@fluent.xyz/connect/internal/widget/batchOperation";
import { FluentAccountDrawer } from "@fluent.xyz/connect/internal/widget/components/FluentAccountDrawer";
import {
  buildFluentTransferCall,
  FLUENT_SEND_TOKEN_OP_ID,
  type FluentPendingTransfer,
  type FluentTokenTransferOutcome,
  type FluentTokenTransferRequest,
} from "@fluent.xyz/connect/internal/widget/tokenTransfer";
import {
  isReviewTab,
  isWalletMenuCardTab,
  REVIEW_TAB,
  SENT_TRANSFER_TAB,
  WALLET_MENU_SUB_PAGES,
} from "@fluent.xyz/connect/internal/widget/walletMenuSubPages";
import { useCallback, useEffect, useRef, useState } from "react";

import { ACCOUNT_WALKS } from "../../test/account-walks";
import {
  COUNTERPARTY,
  EXTERNAL_WALLET,
  FLUENT_ID,
  FLUENT_ID_ACCOUNT,
  FLUENT_ID_SESSION,
  token,
  track,
  WIDGET_CONFIG,
} from "../fixtures";
import { type NetworkStub, withNetworkStubs } from "../networkStubs";
import {
  BRIDGE_HISTORY_STUBS,
  EXPLORER_ACTIVITY_STUBS,
  FAMILIES_STUBS,
  FLUENT_RPC_STUBS,
  PRICE_STUBS,
  SOURCE_RPC_STUBS,
} from "../serviceStubs";
import { clickableEntry, DESKTOP, MOBILE } from "../states";
import { withWagmi } from "../wagmiStub";

/*
 * The opened widget, assembled from its own components as `FluentWidgetContent` assembles the
 * drawer: `FluentAccountDrawer` holding the wallet menu card, the Review or the Bridge page by tab.
 * The tab, the Home panel, the Review and the sent transfer are held here, and the navigation
 * between them repeats `FluentWidgetContent`'s, so a change there is repeated here by hand.
 * Nothing signs, sends or logs in: a confirmed Send opens its Transfer page and stays Pending.
 */

const SCREENS = ["Tokens", "Send", "Review", "Transfer", "Activity", "Bridge", "Settings"] as const;
type Screen = (typeof SCREENS)[number];

const ACCOUNTS = ["Fluent ID", "Fluent ID with External wallet"] as const;
type Account = (typeof ACCOUNTS)[number];

/** The tab and Home panel each screen opens on, as the widget names them. */
const START: Record<Screen, { tab: string; panel: string }> = {
  Tokens: { tab: "home", panel: "tokens" },
  Send: { tab: "send", panel: "tokens" },
  Review: { tab: REVIEW_TAB, panel: "activity" },
  Transfer: { tab: SENT_TRANSFER_TAB, panel: "activity" },
  Activity: { tab: "home", panel: "activity" },
  Bridge: { tab: "bridge", panel: "tokens" },
  Settings: { tab: "settings", panel: "tokens" },
};

/** `amount` base units as a decimal string, as viem's `formatUnits` writes it. */
function decimalOf(amount: bigint, decimals: number): string {
  const unit = 10n ** BigInt(decimals);
  const fraction = (amount % unit).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${amount / unit}.${fraction}` : `${amount / unit}`;
}

/** The Review of a Send, built as the widget's `useTokenTransfer` builds its Batch operation. */
function sendReview(request: FluentTokenTransferRequest): FluentBatchOperationReview {
  const { token: sent, to, amount } = request;
  const operation = createFluentBatchOp({
    id: FLUENT_SEND_TOKEN_OP_ID,
    reviewTitle: `Send ${sent.symbol}`,
    calls: [buildFluentTransferCall({ token: sent, to, amount })],
  });
  return { ...operation, account: FLUENT_ID_ACCOUNT };
}

/** A Send of 0.01 ETH to the counterparty: the Review and Transfer screens open on it. */
const SEND_REQUEST: FluentTokenTransferRequest = {
  token: token("ETH"),
  to: COUNTERPARTY,
  amount: 10_000_000_000_000_000n,
  gasSymbol: "ETH",
};

/** That Send once confirmed, Pending: nothing sends it. */
const SENT_TRANSFER: FluentPendingTransfer = {
  id: "pending-1",
  tokenIdentity: SEND_REQUEST.token.identity,
  symbol: SEND_REQUEST.token.symbol,
  amount: decimalOf(SEND_REQUEST.amount, SEND_REQUEST.token.decimals),
  to: SEND_REQUEST.to,
  startedAt: Date.parse("2026-09-25T10:05:00Z"),
};

/** The Review on screen: its operation, the transfer it would send, and the Send awaiting it. */
type OpenReview = {
  operation: FluentBatchOperationReview;
  transferId: string;
  settle?: (outcome: FluentTokenTransferOutcome) => void;
};

const noop = () => {};

/** The opened widget for `account`, starting on `screen`. */
function AccountScreen({
  account = "Fluent ID",
  screen = "Tokens",
}: {
  /** A Fluent ID, alone or with an External wallet connected beside it. */
  account?: Account;
  /** The screen the drawer opens on. */
  screen?: Screen;
}) {
  const isMobile = useIsMobile();
  const [accountOpen, setAccountOpen] = useState(true);
  const [tab, setTab] = useState(START[screen].tab);
  const [panel, setPanel] = useState(START[screen].panel);
  const [gasPaymentToken, setGasPaymentToken] = useState("ETH");
  const [silentSigning, setSilentSigning] = useState(true);
  const [review, setReview] = useState<OpenReview | null>(
    screen === "Review"
      ? { operation: sendReview(SEND_REQUEST), transferId: SENT_TRANSFER.id }
      : null,
  );
  const opensOnTransfer = screen === "Review" || screen === "Transfer";
  const [sentTransfer, setSentTransfer] = useState<FluentPendingTransfer | null>(
    opensOnTransfer ? SENT_TRANSFER : null,
  );
  const [pendingTransfers, setPendingTransfers] = useState<readonly FluentPendingTransfer[]>(
    opensOnTransfer ? [SENT_TRANSFER] : [],
  );
  const transferCount = useRef(pendingTransfers.length);

  // `FluentWidgetContent` lines 686-716: the tab a page was opened from is remembered, Back
  // returns there, and closing the drawer on a page returns there too.
  const subPage = WALLET_MENU_SUB_PAGES[tab] ?? null;
  const lastMenuTab = useRef(subPage ? "home" : tab);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const accountOpenRef = useRef(accountOpen);
  accountOpenRef.current = accountOpen;
  useEffect(() => {
    if (!WALLET_MENU_SUB_PAGES[tab]) lastMenuTab.current = tab;
  }, [tab]);
  useEffect(() => {
    if (!accountOpen && WALLET_MENU_SUB_PAGES[tab]) setTab(lastMenuTab.current);
  }, [accountOpen, tab]);
  useEffect(() => {
    if (tab === SENT_TRANSFER_TAB && !sentTransfer) setTab("home");
  }, [tab, sentTransfer]);

  // `FluentWidgetContent` lines 901-950: a Review remembers where it was opened from. Cancelling
  // returns there; a confirmed Send opens its Transfer page with the drawer up.
  const reviewOrigin = useRef<{ tab: string; open: boolean } | null>(
    screen === "Review" ? { tab: "send", open: true } : null,
  );
  const endTransfer = useCallback((id: string) => {
    setPendingTransfers((list) => list.filter((transfer) => transfer.id !== id));
    setSentTransfer((transfer) => (transfer?.id === id && !transfer.hash ? null : transfer));
  }, []);
  const leaveReviewPage = useCallback((outcome: "confirmed" | "cancelled") => {
    const origin = reviewOrigin.current;
    reviewOrigin.current = null;
    setReview(null);
    if (outcome === "confirmed") {
      setTab(SENT_TRANSFER_TAB);
      setAccountOpen(true);
      return;
    }
    setTab(origin?.tab ?? "home");
    setAccountOpen(origin?.open ?? false);
  }, []);
  const cancelReview = useCallback(() => {
    if (!review) return;
    review.settle?.({ status: "rejected" });
    endTransfer(review.transferId);
    leaveReviewPage("cancelled");
  }, [endTransfer, leaveReviewPage, review]);
  // The Send stays awaited: it would settle only once mined, and nothing mines it.
  const confirmReview = useCallback(() => leaveReviewPage("confirmed"), [leaveReviewPage]);

  // Dismissing the drawer while a Review is up refuses it, as in the widget.
  useEffect(() => {
    if (accountOpen || !review) return;
    review.settle?.({ status: "rejected" });
    endTransfer(review.transferId);
    reviewOrigin.current = null;
    setReview(null);
  }, [accountOpen, endTransfer, review]);

  // The widget's `useTokenTransfer` with `beginTransfer`: the transfer is listed, then its
  // Review opens in the drawer.
  const sendToken = useCallback(
    (request: FluentTokenTransferRequest) =>
      new Promise<FluentTokenTransferOutcome>((settle) => {
        transferCount.current += 1;
        const transfer: FluentPendingTransfer = {
          id: `pending-${transferCount.current}`,
          tokenIdentity: request.token.identity,
          symbol: request.token.symbol,
          amount: decimalOf(request.amount, request.token.decimals),
          to: request.to,
          startedAt: Date.now(),
        };
        setPendingTransfers((list) => [...list, transfer]);
        setSentTransfer(transfer);
        setPanel("activity");
        if (!isReviewTab(tabRef.current)) {
          reviewOrigin.current = { tab: tabRef.current, open: accountOpenRef.current };
        }
        setReview({ operation: sendReview(request), transferId: transfer.id, settle });
        setTab(REVIEW_TAB);
        setAccountOpen(true);
      }),
    [],
  );

  const closeSubPage = useCallback(() => {
    if (isReviewTab(tab)) {
      cancelReview();
      return;
    }
    setTab(WALLET_MENU_SUB_PAGES[tab]?.parent ?? lastMenuTab.current);
  }, [cancelReview, tab]);

  // The menu's Copy address and Open on FluentScan act outside the page, so they do nothing here.
  const onAccountMenuAction = useCallback((value: string | null) => {
    if (value === "settings") setTab("settings");
    if (value === "disconnect") setAccountOpen(false);
  }, []);

  return (
    <FluentAccountDrawer
      accountOpen={accountOpen}
      setAccountOpen={setAccountOpen}
      hasConnectedAccount
      isMobile={isMobile}
      // `deriveWidgetAccount`: the Fluent ID is the account on show while one is signed in.
      accountMenuAddress={FLUENT_ID}
      onAccountMenuAction={onAccountMenuAction}
      subPageTitle={subPage?.title ?? null}
      subPageDismiss={subPage?.dismiss}
      onCloseSubPage={closeSubPage}
      connectButton={
        <FluentWidgetConnectButton
          connected
          addressLabel={formatAddress(FLUENT_ID)}
          onClick={() => setAccountOpen(true)}
        />
      }
      // Pinned open: a click outside the drawer does not close a story.
      modal={false}
      disablePointerDismissal
    >
      {isReviewTab(tab) ? (
        review ? (
          <TransactionReviewScreen
            operation={review.operation}
            network="testnet"
            appName="Fluent Chess"
            track={track}
            onConfirm={confirmReview}
            onCancel={cancelReview}
          />
        ) : null
      ) : isWalletMenuCardTab(tab) ? (
        <WalletMenuActionCard
          track={track}
          session={FLUENT_ID_SESSION}
          smartAccountAddress={FLUENT_ID}
          connectedAddress={FLUENT_ID}
          accountKind="smart"
          externalWalletAddress={
            account === "Fluent ID with External wallet" ? EXTERNAL_WALLET : undefined
          }
          faucetBusy={false}
          onFaucet={noop}
          config={WIDGET_CONFIG}
          gasPaymentToken={gasPaymentToken}
          onGasPaymentTokenChange={setGasPaymentToken}
          silentSigningEnabled={silentSigning}
          onSilentSigningChange={setSilentSigning}
          onDisconnect={() => setAccountOpen(false)}
          onConnectWithX={noop}
          tab={tab}
          onTabChange={setTab}
          panel={panel}
          onPanelChange={setPanel}
          onSendToken={sendToken}
          pendingTransfers={pendingTransfers}
          sentTransfer={sentTransfer ?? undefined}
          onRevealAccount={() => setAccountOpen(true)}
          gasContext={{ erc20Gas: true, sponsorshipAvailable: false }}
        />
      ) : (
        <BridgeScreen
          config={WIDGET_CONFIG}
          recipient={FLUENT_ID}
          onSignIn={noop}
          track={track}
          onGoHome={() => setTab("home")}
        />
      )}
    </FluentAccountDrawer>
  );
}

const STUBS: NetworkStub[] = [
  ...FLUENT_RPC_STUBS,
  ...PRICE_STUBS,
  ...FAMILIES_STUBS,
  ...EXPLORER_ACTIVITY_STUBS,
  ...SOURCE_RPC_STUBS,
  ...BRIDGE_HISTORY_STUBS,
];

/** The a11y rules a screen's components break in the package, each off beside its reason. */
const sendA11y = {
  a11y: {
    config: {
      rules: [
        // The token pill's aria-label leaves out the symbol it shows (WCAG 2.5.3); reported for the package.
        { id: "label-content-name-mismatch", enabled: false },
      ],
    },
  },
};
const reviewA11y = {
  a11y: {
    config: {
      rules: [
        // The Review wraps each call's row in a `div` inside the calls `dl`; reported for the package.
        { id: "definition-list", enabled: false },
        // The same wrapper leaves each call's `dt` and `dd` outside a direct `dl` child.
        { id: "dlitem", enabled: false },
      ],
    },
  },
};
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
/** The Bridge page funds a Deposit from an External wallet, connected here through wagmi. */
const bridgeParameters = { externalWallet: true, ...sendA11y };

const states = {
  Tokens: () => <AccountScreen screen="Tokens" />,
  Send: () => <AccountScreen screen="Send" />,
  Review: () => <AccountScreen screen="Review" />,
  Transfer: () => <AccountScreen screen="Transfer" />,
  Activity: () => <AccountScreen screen="Activity" />,
  Bridge: () => <AccountScreen screen="Bridge" />,
  Settings: () => <AccountScreen screen="Settings" />,
};

const meta: Meta = {
  title: "Catalog/Clickable UI",
  // The prefix of this file's story ids, which published links point to; the title would make it
  // `catalog-clickable-ui`.
  id: "screens-account",
  tags: ["!dev"],
  decorators: [withWagmi, withNetworkStubs],
  parameters: { stubs: STUBS },
};
export default meta;
type Story = StoryObj;

export const Playground: StoryObj<typeof AccountScreen> = {
  name: "Playground",
  args: { account: "Fluent ID", screen: "Tokens" },
  argTypes: {
    account: { control: "radio", options: [...ACCOUNTS] },
    screen: { control: "select", options: [...SCREENS] },
  },
  // The screen reads its args once, as it mounts, so a change in Controls mounts it anew.
  render: (args) => <AccountScreen key={`${args.account}:${args.screen}`} {...args} />,
};
export const AllStates: Story = {
  name: "Clickable UI",
  tags: ["dev"],
  ...clickableEntry(states, Playground),
};

export const TokensDesktop: Story = { name: "Tokens · Desktop", ...DESKTOP, render: states.Tokens };
export const TokensMobile: Story = { name: "Tokens · Mobile", ...MOBILE, render: states.Tokens };
export const SendDesktop: Story = {
  name: "Send · Desktop",
  ...DESKTOP,
  parameters: sendA11y,
  render: states.Send,
};
export const SendMobile: Story = {
  name: "Send · Mobile",
  ...MOBILE,
  parameters: sendA11y,
  render: states.Send,
};
export const ReviewDesktop: Story = {
  name: "Review · Desktop",
  ...DESKTOP,
  parameters: reviewA11y,
  render: states.Review,
};
export const ReviewMobile: Story = {
  name: "Review · Mobile",
  ...MOBILE,
  parameters: reviewA11y,
  render: states.Review,
};
export const TransferDesktop: Story = {
  name: "Transfer · Desktop",
  ...DESKTOP,
  render: states.Transfer,
};
export const TransferMobile: Story = {
  name: "Transfer · Mobile",
  ...MOBILE,
  render: states.Transfer,
};
export const ActivityDesktop: Story = {
  name: "Activity · Desktop",
  ...DESKTOP,
  render: states.Activity,
};
export const ActivityMobile: Story = {
  name: "Activity · Mobile",
  ...MOBILE,
  render: states.Activity,
};
export const BridgeDesktop: Story = {
  name: "Bridge · Desktop",
  ...DESKTOP,
  parameters: bridgeParameters,
  render: states.Bridge,
};
export const BridgeMobile: Story = {
  name: "Bridge · Mobile",
  ...MOBILE,
  parameters: bridgeParameters,
  render: states.Bridge,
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

// The walks: each pair runs one walk of `test/account-walks.ts` as its `play`, at both widths.
export const WalkOpensOnTokensDesktop: Story = {
  name: "Walk: Opens on Tokens · Desktop",
  ...DESKTOP,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Opens on Tokens"]?.play,
};
export const WalkOpensOnTokensMobile: Story = {
  name: "Walk: Opens on Tokens · Mobile",
  ...MOBILE,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Opens on Tokens"]?.play,
};
export const WalkOpensOnSendDesktop: Story = {
  name: "Walk: Opens on Send · Desktop",
  ...DESKTOP,
  parameters: sendA11y,
  render: states.Send,
  play: ACCOUNT_WALKS["Opens on Send"]?.play,
};
export const WalkOpensOnSendMobile: Story = {
  name: "Walk: Opens on Send · Mobile",
  ...MOBILE,
  parameters: sendA11y,
  render: states.Send,
  play: ACCOUNT_WALKS["Opens on Send"]?.play,
};
export const WalkOpensOnReviewDesktop: Story = {
  name: "Walk: Opens on Review · Desktop",
  ...DESKTOP,
  parameters: reviewA11y,
  render: states.Review,
  play: ACCOUNT_WALKS["Opens on Review"]?.play,
};
export const WalkOpensOnReviewMobile: Story = {
  name: "Walk: Opens on Review · Mobile",
  ...MOBILE,
  parameters: reviewA11y,
  render: states.Review,
  play: ACCOUNT_WALKS["Opens on Review"]?.play,
};
export const WalkOpensOnTransferDesktop: Story = {
  name: "Walk: Opens on Transfer · Desktop",
  ...DESKTOP,
  render: states.Transfer,
  play: ACCOUNT_WALKS["Opens on Transfer"]?.play,
};
export const WalkOpensOnTransferMobile: Story = {
  name: "Walk: Opens on Transfer · Mobile",
  ...MOBILE,
  render: states.Transfer,
  play: ACCOUNT_WALKS["Opens on Transfer"]?.play,
};
export const WalkOpensOnActivityDesktop: Story = {
  name: "Walk: Opens on Activity · Desktop",
  ...DESKTOP,
  render: states.Activity,
  play: ACCOUNT_WALKS["Opens on Activity"]?.play,
};
export const WalkOpensOnActivityMobile: Story = {
  name: "Walk: Opens on Activity · Mobile",
  ...MOBILE,
  render: states.Activity,
  play: ACCOUNT_WALKS["Opens on Activity"]?.play,
};
export const WalkOpensOnBridgeDesktop: Story = {
  name: "Walk: Opens on Bridge · Desktop",
  ...DESKTOP,
  parameters: bridgeParameters,
  render: states.Bridge,
  play: ACCOUNT_WALKS["Opens on Bridge"]?.play,
};
export const WalkOpensOnBridgeMobile: Story = {
  name: "Walk: Opens on Bridge · Mobile",
  ...MOBILE,
  parameters: bridgeParameters,
  render: states.Bridge,
  play: ACCOUNT_WALKS["Opens on Bridge"]?.play,
};
export const WalkOpensOnSettingsDesktop: Story = {
  name: "Walk: Opens on Settings · Desktop",
  ...DESKTOP,
  parameters: settingsA11y,
  render: states.Settings,
  play: ACCOUNT_WALKS["Opens on Settings"]?.play,
};
export const WalkOpensOnSettingsMobile: Story = {
  name: "Walk: Opens on Settings · Mobile",
  ...MOBILE,
  parameters: settingsA11y,
  render: states.Settings,
  play: ACCOUNT_WALKS["Opens on Settings"]?.play,
};
export const WalkSendReviewAndTransferDesktop: Story = {
  name: "Walk: Send, Review and Transfer · Desktop",
  ...DESKTOP,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send, Review and Transfer"]?.play,
};
export const WalkSendReviewAndTransferMobile: Story = {
  name: "Walk: Send, Review and Transfer · Mobile",
  ...MOBILE,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send, Review and Transfer"]?.play,
};
export const WalkSendFeeEstimateDesktop: Story = {
  name: "Walk: Send fee estimate · Desktop",
  ...DESKTOP,
  parameters: sendA11y,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send fee estimate"]?.play,
};
export const WalkSendFeeEstimateMobile: Story = {
  name: "Walk: Send fee estimate · Mobile",
  ...MOBILE,
  parameters: sendA11y,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send fee estimate"]?.play,
};
export const WalkSendAboveTheBalanceDesktop: Story = {
  name: "Walk: Send above the balance · Desktop",
  ...DESKTOP,
  parameters: sendA11y,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send above the balance"]?.play,
};
export const WalkSendAboveTheBalanceMobile: Story = {
  name: "Walk: Send above the balance · Mobile",
  ...MOBILE,
  parameters: sendA11y,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Send above the balance"]?.play,
};
export const WalkActivityRowAndBackDesktop: Story = {
  name: "Walk: Activity row and Back · Desktop",
  ...DESKTOP,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Activity row and Back"]?.play,
};
export const WalkActivityRowAndBackMobile: Story = {
  name: "Walk: Activity row and Back · Mobile",
  ...MOBILE,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Activity row and Back"]?.play,
};
export const WalkBridgeAndBackDesktop: Story = {
  name: "Walk: Bridge and Back · Desktop",
  ...DESKTOP,
  parameters: { externalWallet: true },
  render: states.Tokens,
  play: ACCOUNT_WALKS["Bridge and Back"]?.play,
};
export const WalkBridgeAndBackMobile: Story = {
  name: "Walk: Bridge and Back · Mobile",
  ...MOBILE,
  parameters: { externalWallet: true },
  render: states.Tokens,
  play: ACCOUNT_WALKS["Bridge and Back"]?.play,
};
export const WalkSettingsAndBackDesktop: Story = {
  name: "Walk: Settings and Back · Desktop",
  ...DESKTOP,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Settings and Back"]?.play,
};
export const WalkSettingsAndBackMobile: Story = {
  name: "Walk: Settings and Back · Mobile",
  ...MOBILE,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Settings and Back"]?.play,
};
export const WalkCloseOnAPageAndReopenDesktop: Story = {
  name: "Walk: Close on a page and reopen · Desktop",
  ...DESKTOP,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Close on a page and reopen"]?.play,
};
export const WalkCloseOnAPageAndReopenMobile: Story = {
  name: "Walk: Close on a page and reopen · Mobile",
  ...MOBILE,
  render: states.Tokens,
  play: ACCOUNT_WALKS["Close on a page and reopen"]?.play,
};
export const WalkExternalWalletInTheHeaderDesktop: StoryObj<typeof AccountScreen> = {
  name: "Walk: External wallet in the header · Desktop",
  ...DESKTOP,
  args: { ...Playground.args, account: "Fluent ID with External wallet" },
  render: Playground.render,
  play: ACCOUNT_WALKS["External wallet in the header"]?.play,
};
export const WalkExternalWalletInTheHeaderMobile: StoryObj<typeof AccountScreen> = {
  name: "Walk: External wallet in the header · Mobile",
  ...MOBILE,
  args: { ...Playground.args, account: "Fluent ID with External wallet" },
  render: Playground.render,
  play: ACCOUNT_WALKS["External wallet in the header"]?.play,
};
