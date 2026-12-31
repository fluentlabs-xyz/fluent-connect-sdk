import { fluentTokenIdentity, type FluentTokenDefinition } from "@fluent.xyz/connect-sdk";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { erc20Abi, formatUnits, parseEther } from "viem";
import { useAccount, useBalance, useDisconnect, usePublicClient, useReadContract } from "wagmi";

import {
  AMOUNT_INPUT_CLASS,
  AmountCard,
  formatAmount,
  formatAmountUsd,
  getAmountFontStyle,
  SummaryRow,
} from "../components/AmountForm";
import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { TooltipProvider } from "../components/ui/tooltip";
import { getFluentTokenDefaults, type FluentWidgetNetwork } from "../core/network";
import { useFluentTokenUsdPrices } from "../hooks/useFluentTokenUsdPrices";
import { formatAddress } from "../utils";
import type { FluentWithdrawal, FluentWithdrawalVia } from "../widget/hooks/useFluentWithdrawal";
import { sanitizeBridgeAmountInput, validateBridgeAmount } from "./amount";
import { usePassportExecution } from "./usePassportExecution";
import { usePassportSubsidy } from "./passportSubsidy";
import { formatFee, formatFeeUsd, Notice, StatusGlyph, TokenChip } from "./BridgeForm";
import { BridgeTokenPicker, TokenPickerTrigger, type BridgeTokenOption } from "./BridgeTokenPicker";
import {
  getOrderDepositFeeNotice,
  getOrderDepositFeeShare,
  getOrderFillMinutes,
  getOrderSolverFee,
  isOrderSolverFeeFlat,
} from "./orderDeposit";
import type { FluentBridgeRoute } from "./route";
import {
  getBridgeToken,
  getDefaultWithdrawalToken,
  getOrderWithdrawalToken,
  getWithdrawalTokens,
  type BridgeTokenSymbol,
} from "./tokens";
import { useOrderDepositQuote, useOrderDepositRoute } from "./useOrderDepositQuote";
import { isKeyControlledAccount, type BridgeWalletRecipientProblem } from "./walletRecipient";
import {
  canWithdrawBridgeToken,
  quoteWithdrawalFeeSwap,
  readFluentWithdrawalFee,
} from "./withdrawal";

/**
 * What is left behind for the send's gas. Of ETH when ETH itself is withdrawn: only needed where
 * neither Sponsorship nor an ERC-20 Gas token covers the operation, but the form cannot know
 * which of those will answer before an ordinary Withdrawal is sent. Its worth in the token
 * stays when a Fluent ID withdraws its own Gas token, charged on top by the paymaster.
 */
const WITHDRAWAL_GAS_RESERVE_WEI = parseEther("0.0002");

/**
 * How much more of the token than the form showed the press may still sell for the bridge fee,
 * in basis points: the fee and its price are read again at the press. Held back from "max" too,
 * so the whole of it is there to sell.
 */
const FEE_BUDGET_HEADROOM_BPS = 500n;

/** How long each route usually takes to pay out, as the form and the status screen say it. */
const ARRIVAL_TIME: Record<FluentWithdrawalVia, string> = {
  bridge: "5 to 15 minutes",
  "fast-path": "a few minutes",
  order: "about a minute",
};

/** A Withdrawal from the press on, drawn from the state held above the drawer. */
function WithdrawalStatusView({
  route,
  withdrawal,
  onOpenPortal,
  onGoHome,
}: {
  route: FluentBridgeRoute;
  withdrawal: FluentWithdrawal;
  onOpenPortal: () => void;
  /** Leaves the page for the wallet; without it the way out is the page's own back button. */
  onGoHome?: () => void;
}) {
  const { state, slow } = withdrawal;
  if (state.phase === "idle") return null;

  const ethereum = route.source.name;
  const sent = state.phase === "sending" ? undefined : state.withdrawal;
  const { symbol } = state.phase === "sending" ? state.token : state.withdrawal.token;
  // What arrives on Ethereum, which an Order withdrawal pays in another token.
  const paid = sent?.received.token.symbol ?? symbol;
  const viaOrder = sent?.via === "order";
  const heading =
    state.phase === "sending"
      ? "Sending the withdrawal"
      : state.phase === "relaying"
        ? "Funds on the way"
        : state.phase === "settled"
          ? "Success"
          : "Withdrawal failed";
  const detail =
    state.phase === "sending"
      ? `Your ${symbol} is leaving ${route.destination.name}. Confirm the withdrawal if your ` +
        "wallet asks."
      : state.phase === "relaying"
        ? slow
          ? "Your withdrawal was sent, but the funds are taking longer than usual to arrive. " +
            (viaOrder
              ? "They will be paid out as soon as a solver fills the order."
              : "They will be paid out as soon as the bridge relays them.")
          : `Your ${paid} is on its way to ${ethereum} — this usually takes ` +
            `${ARRIVAL_TIME[sent?.via ?? "bridge"]}.`
        : state.phase === "settled"
          ? `Your ${paid} has arrived on ${ethereum}.`
          : state.message;

  // While the Withdrawal is on its way the send on Fluent is the transaction that exists; once
  // the indexer names the payout, that is the one that matters.
  const explorerLink =
    state.phase === "settled" && state.receivedHash
      ? {
          url: `${route.source.blockExplorers?.default.url}/tx/${state.receivedHash}`,
          name: route.source.blockExplorers?.default.name,
        }
      : sent
        ? {
            url: `${route.destination.blockExplorers?.default.url}/tx/${sent.hash}`,
            name: route.destination.blockExplorers?.default.name,
          }
        : undefined;

  return (
    <div className="flex w-full flex-col gap-4 flex-1 items-center justify-center">
      <div className="flex flex-col items-center gap-3 px-4 pt-8 text-center">
        <StatusGlyph
          status={
            state.phase === "settled" ? "done" : state.phase === "failed" ? "failed" : "loading"
          }
        />
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{heading}</span>
          <span className="text-sm opacity-50">{detail}</span>
        </div>
      </div>

      {/* The wait need not be watched: the Withdrawal is held above the drawer, so leaving
          loses nothing, and Activity lists it once the bridge indexer does. */}
      <div className="flex w-full flex-col gap-2">
        {sent && state.phase !== "failed" && onGoHome ? (
          <Button className="w-full" onClick={onGoHome}>
            Back to wallet
          </Button>
        ) : null}
        {/* The Portal follows the bridge, not an order a Fluent ID opened. */}
        {!viaOrder && ((state.phase === "relaying" && slow) || state.phase === "failed") ? (
          <Button variant="secondary" className="w-full" onClick={onOpenPortal}>
            Check status on Fluent Portal
          </Button>
        ) : null}
        {sent ? (
          <Button
            variant={state.phase === "failed" || !onGoHome ? "default" : "ghost"}
            className="w-full"
            onClick={withdrawal.reset}
          >
            {state.phase === "failed" ? "Start over" : "Make another withdrawal"}
          </Button>
        ) : null}
        {explorerLink ? (
          <Button
            variant="ghost"
            className="w-full"
            href={explorerLink.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            View on {explorerLink.name}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The Bridge page's Withdrawal form: an amount of a token the Widget account holds on Fluent,
 * and the External wallet's address it is paid out to on Ethereum. The Widget account sends it
 * as one Batch operation, through `withdrawal`, which also follows it from above the drawer.
 */
export function BridgeWithdrawForm({
  route,
  network,
  withdrawal,
  onOpenPortal,
  onGoHome,
  header,
}: {
  route: FluentBridgeRoute;
  network: FluentWidgetNetwork;
  withdrawal: FluentWithdrawal;
  onOpenPortal: () => void;
  /** Leaves the Bridge page for the wallet menu's Home; without it no such button shows. */
  onGoHome?: () => void;
  /**
   * Drawn above the form while it is the form on screen, and not above a token list or a
   * status: the Bridge page's switch between its forms.
   */
  header?: ReactNode;
}) {
  const fluent = route.destination;
  const ethereum = route.source;
  const { account, state, draft, gasSymbol } = withdrawal;
  const tokens = getWithdrawalTokens(network);
  // A refused Review remounts this form: it opens on the token and amount of that press.
  const [symbol, setSymbol] = useState<BridgeTokenSymbol>(
    () => draft?.symbol ?? getDefaultWithdrawalToken(network).symbol,
  );
  const [amount, setAmount] = useState(() => draft?.amountText ?? "");
  const [picking, setPicking] = useState<"send" | "receive" | false>(false);
  // The token to be paid in on Ethereum, once the person picked one; the route's first choice
  // until then.
  const [receive, setReceive] = useState<BridgeTokenSymbol | undefined>(() => draft?.receive);
  const token = getBridgeToken(network, symbol);
  const isErc20 = token.route !== "native";
  const isFastPath = token.route === "fast-path";
  // Read without the balance: the order's quote is asked for what was typed, and what the
  // account can part with is judged below.
  const typedWei = validateBridgeAmount({
    input: amount,
    symbol: token.symbol,
    decimals: token.decimals,
  }).wei;

  const { address: walletAddress, isConnected: walletConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { disconnect } = useDisconnect();
  const fluentClient = usePublicClient({ chainId: fluent.id });
  const ethereumClient = usePublicClient({ chainId: ethereum.id });

  const sender = account.connected ? account.address : undefined;
  const senderIsWallet = account.type === "eoa";
  // Who is paid on Ethereum: the External wallet, which is the Widget account itself or the
  // wallet connected beside a Fluent ID. A Fluent ID's own address is not one it holds there.
  const candidate = senderIsWallet ? sender : walletConnected ? walletAddress : undefined;
  // Only an account a key controls is known to own its address on both chains, so the wallet's
  // code is read on each before its address is paid.
  const candidateCode = useQuery({
    queryKey: ["fluent-bridge-withdrawal-recipient-code", fluent.id, ethereum.id, candidate],
    queryFn: async () => {
      if (!fluentClient || !ethereumClient || !candidate) {
        throw new Error("BridgeWithdrawForm recipient code: a client or the address is missing");
      }
      const [onFluent, onEthereum] = await Promise.all([
        fluentClient.getCode({ address: candidate }),
        ethereumClient.getCode({ address: candidate }),
      ]);
      return isKeyControlledAccount(onFluent) && isKeyControlledAccount(onEthereum);
    },
    enabled: Boolean(fluentClient && ethereumClient && candidate),
    staleTime: 30_000,
  });
  const recipientProblem: BridgeWalletRecipientProblem | undefined = !candidate
    ? undefined
    : candidateCode.data !== undefined
      ? candidateCode.data
        ? undefined
        : "contract"
      : candidateCode.isError || !fluentClient || !ethereumClient
        ? "unchecked"
        : "checking";
  const recipient = recipientProblem ? undefined : candidate;

  const {
    data: ethBalance,
    isLoading: ethBalanceLoading,
    queryKey: ethBalanceKey,
  } = useBalance({
    address: sender,
    chainId: fluent.id,
    query: { enabled: Boolean(sender) },
  });
  const {
    data: tokenBalance,
    isLoading: tokenBalanceLoading,
    queryKey: tokenBalanceKey,
  } = useReadContract({
    address: token.l2Address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: sender ? [sender] : undefined,
    chainId: fluent.id,
    query: { enabled: isErc20 && Boolean(sender && token.l2Address) },
  });
  // A Withdrawal that was sent took its amount, fee and gas out of these balances: the form a
  // person returns to for another one must not offer what has already left.
  const queryClient = useQueryClient();
  const sentHash =
    state.phase === "idle" || state.phase === "sending" ? undefined : state.withdrawal.hash;
  const balanceKeys = useRef([ethBalanceKey, tokenBalanceKey]);
  balanceKeys.current = [ethBalanceKey, tokenBalanceKey];
  const sourceBalance = isErc20 ? tokenBalance : ethBalance?.value;
  const balanceLoading = isErc20 ? tokenBalanceLoading || ethBalanceLoading : ethBalanceLoading;

  // USDnr can leave as an Order withdrawal, paid out in USDC, where the order API quotes the
  // pair; that is then the first choice, and the token's own route the other.
  const orderToken = getOrderWithdrawalToken(network, token);
  const orderRoute = useOrderDepositRoute({
    route,
    token: orderToken ?? token,
    deliveredToken: token,
    direction: "withdrawal",
  });
  // Offered while the answer is out too, so the form does not open on one token and turn into
  // another; it cannot be submitted until the answer is in.
  const receiveTokens =
    orderToken && (orderRoute.available || orderRoute.checking) ? [orderToken, token] : [token];
  const receiveToken =
    receiveTokens.find((option) => option.symbol === receive) ?? receiveTokens[0] ?? token;
  const viaOrder = receiveToken.symbol !== token.symbol;
  const orderQuote = useOrderDepositQuote({
    route,
    token: orderToken ?? token,
    deliveredToken: token,
    amountIn: typedWei,
    sender,
    recipient,
    enabled: viaOrder && orderRoute.available,
    paused: state.phase !== "idle",
    direction: "withdrawal",
  });
  // The solver's own estimate once a quote carries one, the usual minute until then.
  const orderMinutes = getOrderFillMinutes(orderQuote.quote?.fillSeconds);
  const orderArrival = orderMinutes === 1 ? ARRIVAL_TIME.order : `about ${orderMinutes} minutes`;

  // Shown, and checked against the balance; the send reads it again at the press. An Order
  // withdrawal pays the bridge nothing.
  const feeQuery = useQuery({
    queryKey: ["fluent-bridge-withdrawal-fee", fluent.id, token.symbol],
    queryFn: () => {
      if (!fluentClient) throw new Error("BridgeWithdrawForm fee: the Fluent client is missing");
      return readFluentWithdrawalFee(fluentClient, route, token);
    },
    enabled: Boolean(fluentClient) && canWithdrawBridgeToken(route, token) && !viaOrder,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const fee = feeQuery.data;

  const senderEthShortForFee =
    isErc20 &&
    !viaOrder &&
    sender !== undefined &&
    ethBalance !== undefined &&
    fee !== undefined &&
    ethBalance.value < fee;
  // A Fluent ID often holds no ETH, its gas being sponsored or paid in a token, so a fee it
  // cannot pay is bought with the token it withdraws, in the same Batch operation. An External
  // wallet sends one transaction per call: its swap could land without its Withdrawal.
  const feeSwapWanted = senderEthShortForFee && !senderIsWallet;
  const feeSwapQuery = useQuery({
    queryKey: ["fluent-bridge-withdrawal-fee-swap", fluent.id, token.symbol, fee?.toString()],
    queryFn: async () => {
      if (!fluentClient || fee === undefined) {
        throw new Error("BridgeWithdrawForm fee swap: the Fluent client or the fee is missing");
      }
      const swap = await quoteWithdrawalFeeSwap({ client: fluentClient, network, token, fee });
      return swap ?? null;
    },
    enabled: feeSwapWanted && Boolean(fluentClient),
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });

  // A Fluent ID that pays its gas in the token it withdraws is charged that token on top of the
  // amount, so the reserve's worth of it is kept back, priced by what Fluent's swap asks for it.
  const gasInToken = isErc20 && !senderIsWallet && gasSymbol === token.symbol;
  const gasReserveQuery = useQuery({
    queryKey: ["fluent-bridge-withdrawal-gas-reserve", fluent.id, token.symbol],
    queryFn: async () => {
      if (!fluentClient) {
        throw new Error("BridgeWithdrawForm gas reserve: the Fluent client is missing");
      }
      const swap = await quoteWithdrawalFeeSwap({
        client: fluentClient,
        network,
        token,
        fee: WITHDRAWAL_GAS_RESERVE_WEI,
      });
      return swap?.quote.amountIn ?? null;
    },
    enabled: gasInToken && Boolean(fluentClient),
    staleTime: 60_000,
    retry: false,
  });
  // Without a price the reserve cannot be counted in the token, and nothing is kept.
  const gasReserve = (gasInToken ? gasReserveQuery.data : undefined) ?? 0n;
  const gasReserveLoading = gasInToken && gasReserveQuery.isLoading;

  const priceTokens = useMemo(() => {
    const defaults = getFluentTokenDefaults(network) as Record<
      string,
      FluentTokenDefinition | undefined
    >;
    return [...new Set([defaults.ETH, defaults[token.symbol]])].filter(
      (definition): definition is FluentTokenDefinition => Boolean(definition),
    );
  }, [network, token.symbol]);
  const { prices } = useFluentTokenUsdPrices(priceTokens);

  const ethSymbol = fluent.nativeCurrency.symbol;
  const senderName = senderIsWallet ? "this wallet" : "your Fluent account";
  // What the fee costs in the token, where the token pays it, and the most the press may sell.
  const feeCost = feeSwapWanted ? feeSwapQuery.data?.quote.amountIn : undefined;
  const feeBudget =
    feeCost === undefined ? undefined : feeCost + (feeCost * FEE_BUDGET_HEADROOM_BPS) / 10_000n;
  const feeSwapLoading = feeSwapWanted && feeSwapQuery.isLoading;
  const feeText =
    feeCost === undefined
      ? undefined
      : `${formatAmount(feeCost, token.decimals, token.symbol)} ${token.symbol}`;
  // Keep the candidate out of the input until we know what the account can spend.
  const [max, setMax] = useState<{ amount: bigint; final: boolean } | "unavailable" | "changed">();
  const maxProbe = typeof max === "object" ? max : undefined;
  const execution = usePassportExecution({
    native: !isErc20 && !viaOrder,
    sender:
      network === "testnet" &&
      fluent.id === 20994 &&
      ethereum.id === 11155111 &&
      account.type === "smart"
        ? sender
        : undefined,
    recipient,
    amount: maxProbe?.amount ?? typedWei,
    fee,
    refreshFee: feeQuery.refetch,
  });
  useEffect(() => {
    if (!sentHash && !execution.balanceChangeId) return;
    for (const queryKey of balanceKeys.current) void queryClient.invalidateQueries({ queryKey });
  }, [sentHash, execution.balanceChangeId, queryClient]);
  const ethReserve = execution.quote
    ? execution.quote.user_fee_atomic + execution.quote.user_gas_atomic
    : (fee ?? 0n) + WITHDRAWAL_GAS_RESERVE_WEI;
  const tokenReserve = (feeBudget ?? 0n) + gasReserve;
  const spendable = isErc20
    ? tokenBalance === undefined
      ? undefined
      : tokenBalance > tokenReserve
        ? tokenBalance - tokenReserve
        : 0n
    : ethBalance === undefined
      ? undefined
      : ethBalance.value > ethReserve
        ? ethBalance.value - ethReserve
        : 0n;
  // Max tries full coverage first. If the service checks funding at preview, leave room for
  // the fee to learn the split, then request the actual quote for the resulting principal.
  useEffect(() => {
    if (!maxProbe || execution.loading) return;
    if (!execution.enabled || spendable === undefined) {
      setMax(undefined);
      return;
    }
    const candidate = maxProbe.amount;
    if (
      !maxProbe.final &&
      candidate === sourceBalance &&
      execution.fundingUnavailable &&
      fee &&
      candidate > 1n
    ) {
      setMax({ amount: candidate > fee ? candidate - fee : 1n, final: false });
      return;
    }
    // Only the initial check can fall back to ordinary pricing. A principal computed
    // from a sponsored split needs a matching execution quote of its own.
    if (maxProbe.final && (!execution.quote || candidate !== spendable)) {
      setMax(execution.fundingUnavailable || spendable > 0n ? "changed" : "unavailable");
      return;
    }
    if (spendable === 0n) {
      setMax("unavailable");
      return;
    }
    if (execution.quote && candidate !== spendable) {
      setMax({ amount: spendable, final: true });
      return;
    }
    setMax(undefined);
    setAmount(formatUnits(spendable, token.decimals));
  }, [
    maxProbe,
    execution.enabled,
    execution.loading,
    execution.quote,
    execution.fundingUnavailable,
    sourceBalance,
    fee,
    spendable,
    token.decimals,
  ]);
  const probeCoverage = execution.enabled && (!typedWei || execution.fundingUnavailable);
  const maxAmount = probeCoverage ? sourceBalance : spendable;
  const validated = validateBridgeAmount({
    input: amount,
    spendable: sender && !execution.loading ? spendable : undefined,
    symbol: token.symbol,
    decimals: token.decimals,
    native: !isErc20,
    action: "withdrawal",
  });
  // The fee leaves nothing of the token to withdraw, which is not the account holding none.
  const feeTakesAll =
    feeBudget !== undefined &&
    tokenBalance !== undefined &&
    tokenBalance > 0n &&
    tokenBalance <= feeBudget;
  // The fee can be paid neither in ETH nor out of the token.
  const feeUnpayable = senderEthShortForFee && !feeSwapLoading && feeBudget === undefined;
  // Each names the account and what it holds: beside a Fluent ID the connected wallet may hold
  // ETH on Fluent too, and that ETH is not the sender's to pay the fee with.
  const validationError =
    validated.error !== undefined && feeTakesAll
      ? `The bridge fee costs about ${feeText}, and ${senderName} holds ` +
        `${formatAmount(tokenBalance, token.decimals, token.symbol)} ${token.symbol}.`
      : (validated.error ??
        (feeUnpayable && validated.wei !== undefined && fee !== undefined
          ? `The bridge fee is about ${formatUnits(fee, 18)} ${ethSymbol}, and ${senderName} ` +
            `holds ${formatAmount(ethBalance?.value, 18, ethSymbol)} ${ethSymbol} on ` +
            `${fluent.name}. Add ${ethSymbol} to it to withdraw ${token.symbol}.`
          : undefined));
  // An Order withdrawal has a quote for exactly the amount typed, or a reason it has none.
  const order =
    viaOrder && orderQuote.quote?.amountIn === validated.wei ? orderQuote.quote : undefined;
  const orderLoading = viaOrder && (orderRoute.checking || orderQuote.loading);
  const orderError =
    !viaOrder || validated.wei === undefined || validated.error !== undefined
      ? undefined
      : orderQuote.missing
        ? "No solver takes this amount right now: its fee would leave nothing to pay out. " +
          `Withdraw more, or receive ${token.symbol} instead.`
        : orderQuote.failed
          ? `${receiveToken.symbol} withdrawals cannot be priced right now. Try again in a ` +
            `moment, or receive ${token.symbol} instead.`
          : undefined;
  const shownError = validationError ?? orderError;
  const amountWei = shownError ? undefined : validated.wei;
  const subsidy = usePassportSubsidy({
    direction: "withdrawal",
    source: fluent.id,
    destination: ethereum.id,
    sender,
    recipient,
    asset: isErc20 ? token.l2Address : "native",
    amount: execution.handles || execution.status ? undefined : amountWei,
    fee: viaOrder ? undefined : fee,
    fast: isFastPath,
    order,
    compatible: token.decimals === receiveToken.decimals,
    refreshFee: feeQuery.refetch,
  });
  if (execution.status) return execution.status;
  if (state.phase !== "idle") {
    return (
      <WithdrawalStatusView
        route={route}
        withdrawal={withdrawal}
        onOpenPortal={onOpenPortal}
        onGoHome={onGoHome}
      />
    );
  }

  if (picking === "receive") {
    return (
      <BridgeTokenPicker
        options={receiveTokens.map((option) => ({
          symbol: option.symbol,
          name: option.name,
          caption:
            option.symbol === token.symbol
              ? `Arrives in ${ARRIVAL_TIME[isFastPath ? "fast-path" : "bridge"]}`
              : `Arrives in ${orderArrival}`,
        }))}
        value={receiveToken.symbol}
        chain="source"
        networkName={ethereum.name}
        onSelect={(next) => {
          setReceive(next as BridgeTokenSymbol);
          setPicking(false);
        }}
        onBack={() => setPicking(false)}
      />
    );
  }

  if (picking) {
    // Tokens the network cannot bridge stay listed but disabled, with the reason, as on a
    // Deposit.
    const options: BridgeTokenOption[] = tokens.map((candidateToken) => ({
      symbol: candidateToken.symbol,
      name: candidateToken.name,
      caption: candidateToken.unavailableReason,
      disabled: !canWithdrawBridgeToken(route, candidateToken),
    }));
    return (
      <BridgeTokenPicker
        options={options}
        value={symbol}
        chain="destination"
        networkName={fluent.name}
        onSelect={(next) => {
          // Another token invalidates the typed amount: the decimals differ, and so does "max".
          if (next !== symbol) {
            setSymbol(next as BridgeTokenSymbol);
            setReceive(undefined);
            setMax(undefined);
            setAmount("");
            withdrawal.dropDraft();
          }
          setPicking(false);
        }}
        onBack={() => setPicking(false)}
      />
    );
  }

  const canSubmit =
    !subsidy.loading &&
    !execution.loading &&
    !execution.unavailable &&
    execution.phase === "idle" &&
    !maxProbe &&
    (!execution.handles || sourceBalance !== undefined) &&
    Boolean(sender && recipient) &&
    account.executionReady &&
    amountWei !== undefined &&
    (viaOrder
      ? order !== undefined
      : canWithdrawBridgeToken(route, token) &&
        // The fee is added to `value`; the balance is not judged without it.
        fee !== undefined &&
        (!feeSwapWanted || feeBudget !== undefined));
  // What the solver keeps, in the token sent: only where both tokens count in the same unit.
  const solverFee =
    order && token.decimals === receiveToken.decimals ? getOrderSolverFee(order) : undefined;
  const solverFeeShare = order ? getOrderDepositFeeShare(order) : undefined;
  const solverFeeText =
    solverFee === undefined
      ? undefined
      : `${formatAmount(solverFee, token.decimals, token.symbol)} ${token.symbol}`;
  // Flagged, not stopped: the fee is the solver's to set, and is read off the quote. It is
  // called flat only where the solver asked the same for the probe's amount as for this one.
  const solverFeeNotice =
    solverFeeText !== undefined &&
    solverFeeShare !== undefined &&
    getOrderDepositFeeNotice(solverFeeShare) !== undefined
      ? order && orderRoute.probe && isOrderSolverFeeFlat(order, orderRoute.probe)
        ? `The solver fee is a flat ${solverFeeText} at any amount. Larger withdrawals cost ` +
          "less per dollar."
        : `The solver fee for this withdrawal is ${solverFeeText}.`
      : undefined;

  const priceOf = (priced: string) => {
    const definition = priceTokens.find((candidateToken) => candidateToken.symbol === priced);
    return definition ? prices[fluentTokenIdentity(definition)] : undefined;
  };
  const ethUsdPrice = priceOf("ETH");
  const amountUsd = formatAmountUsd(amount, priceOf(token.symbol));
  // ETH is paid out net of the fee as it stands when the send runs, so its figure is an
  // estimate; an ERC-20 is paid out to the unit.
  const approximate = isErc20 ? "" : "≈ ";
  // An Order withdrawal pays what its quote says, and nothing is known of it before the quote.
  const receiveWei = viaOrder ? order?.amountOut : validated.wei;
  const receiveText =
    receiveWei === undefined
      ? "0"
      : `${approximate}${formatAmount(receiveWei, receiveToken.decimals, receiveToken.symbol)}`;
  // The token paid out is priced as the one withdrawn: the two are the same token, or a
  // stablecoin and the one it converts to at par.
  const receiveUsd = formatAmountUsd(
    receiveWei === undefined ? "0" : formatUnits(receiveWei, receiveToken.decimals),
    priceOf(token.symbol),
  );

  const submit = () => {
    if (!recipient || amountWei === undefined || (viaOrder && !order)) return;
    if (!canSubmit) return;
    if (execution.quote) {
      if (state.error || draft) withdrawal.reset();
      void execution.accept();
      return;
    }
    void withdrawal.send({
      token,
      amount: amountWei,
      amountText: amount,
      recipient,
      feeBudget,
      confirmSubsidy: execution.confirmStandard ?? subsidy.confirm,
      order: order ? { quote: order, delivered: receiveToken } : undefined,
    });
  };

  return (
    <div className="flex w-full flex-col gap-4 flex-1">
      {header}
      <div className="flex flex-col gap-2">
        <AmountCard label="Send">
          <div className="flex items-center gap-5">
            <div className="flex min-w-0 flex-1 flex-col [container-type:inline-size]">
              <input
                aria-label={`Amount to withdraw in ${token.symbol}`}
                className={AMOUNT_INPUT_CLASS}
                style={getAmountFontStyle(amount || "0")}
                placeholder="0"
                inputMode="decimal"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={shownError ? true : undefined}
                value={amount}
                onChange={(event) => {
                  setMax(undefined);
                  setAmount((current) =>
                    sanitizeBridgeAmountInput(event.target.value, current, token.decimals),
                  );
                }}
              />
            </div>
            <TokenPickerTrigger
              symbol={symbol}
              chain="destination"
              label="Token to withdraw"
              onOpen={() => setPicking("send")}
            />
          </div>

          {sender ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-1 text-sm text-foreground/60">
                <span className="min-w-0 truncate" title={amountUsd}>
                  {amountUsd}
                </span>
                <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                  <span
                    title={
                      sourceBalance !== undefined
                        ? formatUnits(sourceBalance, token.decimals)
                        : undefined
                    }
                  >
                    {balanceLoading
                      ? "Loading balance..."
                      : `${formatAmount(sourceBalance, token.decimals, token.symbol)} ${token.symbol}`}
                  </span>
                  <button
                    type="button"
                    className="font-medium text-foreground/70 transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={
                      balanceLoading ||
                      gasReserveLoading ||
                      !!maxProbe ||
                      execution.loading ||
                      execution.awaitingRoute ||
                      !maxAmount
                    }
                    onClick={() => {
                      if (!maxAmount) return;
                      if (probeCoverage || execution.quote)
                        setMax({ amount: maxAmount, final: !probeCoverage });
                      else setAmount(formatUnits(maxAmount, token.decimals));
                    }}
                  >
                    Max
                  </button>
                </div>
              </div>
              {shownError ? <span className="text-xs text-destructive">{shownError}</span> : null}
              {execution.enabled &&
              (max === "changed" || (max === "unavailable" && !shownError)) ? (
                <span role="status" className="text-xs text-foreground/60">
                  {max === "unavailable" && spendable === 0n
                    ? "No ETH available to withdraw after fees and gas."
                    : "Terms changed. Try Max again."}
                </span>
              ) : null}
            </div>
          ) : null}
        </AmountCard>

        <AmountCard label="Receive">
          <div className="flex items-center justify-between gap-5">
            <div className="min-w-0 flex-1 [container-type:inline-size]">
              <span
                className={`block truncate font-medium leading-[1.2] ${receiveText === "0" ? "text-foreground/40" : "text-foreground"}`}
                style={getAmountFontStyle(receiveText)}
                title={
                  receiveWei === undefined
                    ? undefined
                    : `${formatUnits(receiveWei, receiveToken.decimals)} ${receiveToken.symbol}`
                }
              >
                {receiveText}
              </span>
            </div>
            {receiveTokens.length > 1 ? (
              <TokenPickerTrigger
                symbol={receiveToken.symbol}
                chain="source"
                label="Token to receive"
                onOpen={() => setPicking("receive")}
              />
            ) : (
              <TokenChip symbol={receiveToken.symbol} chain="source" />
            )}
          </div>
          {receiveUsd ? (
            <span className="min-w-0 truncate text-sm text-foreground/60" title={receiveUsd}>
              {receiveWei === undefined ? receiveUsd : `${approximate}${receiveUsd}`}
            </span>
          ) : null}
        </AmountCard>
      </div>

      <TooltipProvider delay={200}>
        <div className="flex flex-col gap-3.5 py-2">
          {viaOrder ? (
            // In the token being sent: the solver takes it out of the amount, and no ETH is paid.
            solverFeeText !== undefined ? (
              <SummaryRow
                label="Solver fee"
                value={solverFeeText}
                tooltip={
                  "The solver that fills the order keeps this out of the amount you send. " +
                  "What you receive is already net of it."
                }
              />
            ) : null
          ) : execution.quote ? null : (
            <SummaryRow
              label={isFastPath ? "Settlement fee" : "Relayer gas fee"}
              value={
                feeText
                  ? `≈ ${feeText}`
                  : formatFee(fee, ethSymbol, feeQuery.isLoading || feeSwapLoading)
              }
              secondary={formatFeeUsd(fee, ethUsdPrice)}
              tooltip={
                (isFastPath
                  ? "The settlement fee covers the fast path message delivery and liquidity route."
                  : `The relayer gas fee covers the cost of paying the withdrawal out on ${ethereum.name}. ` +
                    `It follows ${ethereum.name}'s gas price, and is read again when you confirm.`) +
                (feeText
                  ? ` The bridge takes it in ${ethSymbol}, which your Fluent account holds too ` +
                    `little of, so about ${feeText} is swapped for it on Fluent in the same ` +
                    "transaction, on top of the amount you withdraw."
                  : "")
              }
            />
          )}
          <SummaryRow
            label="Arrives in"
            value={viaOrder ? orderArrival : ARRIVAL_TIME[isFastPath ? "fast-path" : "bridge"]}
          />
          <SummaryRow
            label="Withdraw to"
            value={
              recipient ? (
                <a
                  href={`${ethereum.blockExplorers?.default.url}/address/${recipient}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={recipient}
                  // `!` against an App's own `a` rule, as on `ConsentLink`.
                  className="text-inherit! underline! underline-offset-2 hover:opacity-80"
                >
                  {formatAddress(recipient)}
                </a>
              ) : (
                <span className="text-foreground/60">
                  {recipientProblem === "checking" ? "Checking…" : "No wallet"}
                </span>
              )
            }
            secondary={recipient ? `Your wallet on ${ethereum.name}` : undefined}
            tooltip={
              senderIsWallet
                ? `A withdrawal is paid out to your wallet's own address on ${ethereum.name}.`
                : `A withdrawal leaves your Fluent account and is paid out on ${ethereum.name} to the wallet connected beside it.`
            }
          />
        </div>
      </TooltipProvider>

      {viaOrder ? (
        <span className="text-xs text-foreground/60">
          {`A solver pays out ${receiveToken.symbol} to your wallet on ${ethereum.name}, usually ` +
            `within ${orderMinutes === 1 ? "a minute" : `${orderMinutes} minutes`}.`}
        </span>
      ) : null}
      {!maxProbe && execution.details}
      {subsidy.details}
      {solverFeeNotice ? <Notice tone="hint">{solverFeeNotice}</Notice> : null}

      {state.error && !execution.quote ? (
        <span className="text-xs text-destructive">{state.error}</span>
      ) : null}

      {!sender ? (
        walletConnected ? (
          <Button className="w-full" disabled>
            <Spinner className="size-4" />
            Preparing your account…
          </Button>
        ) : (
          <Button className="w-full" onClick={() => openConnectModal?.()}>
            Connect a wallet
          </Button>
        )
      ) : !candidate ? (
        // A Fluent ID with no External wallet beside it: there is no address on Ethereum to pay.
        <div className="flex flex-col gap-2">
          <Notice tone="hint">
            {`Connect the wallet that receives the withdrawal on ${ethereum.name}. Your Fluent ` +
              "account sends it; the wallet signs nothing."}
          </Notice>
          <Button className="w-full" onClick={() => openConnectModal?.()}>
            Connect a wallet
          </Button>
        </div>
      ) : recipientProblem === "checking" ? (
        <Button className="w-full" disabled>
          <Spinner className="size-4" />
          Checking your wallet…
        </Button>
      ) : recipientProblem ? (
        // A wallet whose address is not known to be its own on Ethereum is not paid. The Portal
        // takes a recipient the person names.
        <div className="flex flex-col gap-2">
          <div className="flex flex-col items-center gap-1 rounded-xl bg-foreground/5 px-4 py-6 text-center">
            <span className="text-sm font-medium">This wallet cannot receive the withdrawal</span>
            <span className="text-xs opacity-50">
              {recipientProblem === "contract"
                ? `This wallet is a smart contract, and its address may not be yours on ${ethereum.name}. `
                : `This wallet could not be checked, so its address is not used for the withdrawal. `}
              Connect another wallet, or withdraw on the Fluent Portal, where you name the
              recipient.
            </span>
          </div>
          <Button className="w-full" onClick={onOpenPortal}>
            Open Fluent Portal
          </Button>
          {walletConnected ? (
            <Button variant="ghost" className="w-full" onClick={() => disconnect()}>
              Disconnect
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Button className="w-full" disabled={!canSubmit} onClick={submit}>
            {!account.executionReady ? (
              <>
                <Spinner className="size-4" />
                Preparing your account…
              </>
            ) : orderLoading && validated.wei !== undefined && !shownError ? (
              <>
                <Spinner className="size-4" />
                Getting a quote…
              </>
            ) : !viaOrder && (feeQuery.isLoading || feeSwapLoading) ? (
              <>
                <Spinner className="size-4" />
                Loading bridge fee…
              </>
            ) : execution.phase === "waiting" ? (
              "Waiting for previous withdrawal…"
            ) : execution.phase === "cancelling" ? (
              "Cancelling withdrawal…"
            ) : execution.phase === "preparing" ? (
              "Preparing withdrawal…"
            ) : execution.loading || maxProbe ? (
              "Checking Passport coverage…"
            ) : execution.unavailable ? (
              "Passport coverage unavailable"
            ) : execution.quote ? (
              "Accept and sign withdrawal"
            ) : execution.confirmStandard ? (
              "Withdraw at full fee"
            ) : (
              `Withdraw to ${ethereum.name}`
            )}
          </Button>
          {!maxProbe && execution.actions}
          {/* The wallet beside a Fluent ID is only where the money goes, so another one can
              take its place. An External wallet that is the Widget account is not offered
              this: dropping it leaves nothing to withdraw from. */}
          {!senderIsWallet && walletConnected ? (
            <Button variant="ghost" className="w-full" onClick={() => disconnect()}>
              Disconnect wallet
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
