import { fluentTokenIdentity, type FluentTokenDefinition } from "@fluent.xyz/connect-sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { erc20Abi, formatUnits, type Chain } from "viem";
import { useBalance, usePublicClient, useReadContract } from "wagmi";

import {
  AMOUNT_INPUT_CLASS,
  AmountCard,
  formatAmount,
  formatAmountUsd,
  getAmountFontStyle,
  SummaryRow,
} from "../components/AmountForm";
import { Icon } from "../components/Icon";
import { Button } from "../components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../components/ui/select";
import { Spinner } from "../components/ui/spinner";
import { TooltipProvider } from "../components/ui/tooltip";
import { getFluentTokenDefaults, type FluentWidgetNetwork } from "../core/network";
import { useFluentTokenUsdPrices } from "../hooks/useFluentTokenUsdPrices";
import {
  FLUENT_SWAP_NATIVE_GAS_RESERVE_WEI,
  FLUENT_SWAP_SLIPPAGE_BPS,
  getFluentSwapContracts,
} from "../swap/contracts";
import { getFluentSwapQuote } from "../swap/quote";
import { applyFluentSwapSlippage } from "../swap/slippage";
import {
  findFluentSwapToken,
  getFluentSwapTokens,
  isNativeFluentSwapToken,
  type FluentSwapToken,
} from "../swap/tokens";
import { useFluentSwapQuote } from "../swap/useFluentSwapQuote";
import { formatAddress } from "../utils";
import type {
  FluentSwap,
  FluentSwapAccount,
  FluentSwapAccountKind,
  FluentSwapSide,
} from "../widget/hooks/useFluentSwap";
import { sanitizeBridgeAmountInput, validateBridgeAmount } from "./amount";
import { StatusGlyph } from "./BridgeForm";
import { BridgeTokenPicker, TokenPickerTrigger } from "./BridgeTokenPicker";

/** The pair the Swap form opens on, where the Network lists both: the token most Deposits land as, sold for ETH. */
const DEFAULT_PAIR = { sell: "USDnr", buy: "ETH" };

/** An amount of one side of a swap with its symbol, as the status screen writes it. */
function sideText({ amount, decimals, symbol }: FluentSwapSide): string {
  return `${formatAmount(amount, decimals, symbol)} ${symbol}`;
}

const ACCOUNT_LABELS: Record<FluentSwapAccountKind, string> = {
  "fluent-id": "Fluent account",
  "external-wallet": "Wallet",
};

/**
 * The account a swap is sent by, written after the Sell card's "Sell from": a menu where a
 * person has two accounts, a Fluent ID and an External wallet connected beside it, and plain
 * text otherwise.
 */
function AccountPicker({
  value,
  accounts,
  onChange,
}: {
  value: FluentSwapAccount;
  /** The accounts offered, in the order the menu lists them. */
  accounts: readonly FluentSwapAccount[];
  onChange: (next: FluentSwapAccountKind) => void;
}) {
  if (accounts.length < 2) {
    return (
      <span className="font-medium text-foreground" title={value.address}>
        {ACCOUNT_LABELS[value.kind]}
      </span>
    );
  }
  return (
    <Select
      value={value.kind}
      onValueChange={(next) => {
        if (next) onChange(next as FluentSwapAccountKind);
      }}
    >
      <SelectTrigger
        aria-label="Account to swap from"
        title={value.address}
        className="group !h-auto gap-0.5 rounded-sm border-0 bg-transparent p-0 font-medium text-foreground shadow-none dark:bg-transparent dark:hover:bg-transparent"
      >
        <span className="underline decoration-foreground/30 underline-offset-4 transition-colors group-hover:decoration-foreground/70">
          {ACCOUNT_LABELS[value.kind]}
        </span>
      </SelectTrigger>
      {/* Sized to the addresses, not the short label it hangs off. */}
      <SelectContent align="start" alignItemWithTrigger={false} className="w-auto">
        {accounts.map((offered) => (
          <SelectItem key={offered.kind} value={offered.kind}>
            <span>{ACCOUNT_LABELS[offered.kind]}</span>
            <span className="font-normal text-foreground/50">{formatAddress(offered.address)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A Fluent swap from the press on, drawn from the state held above the drawer. */
function SwapStatusView({
  fluent,
  swap,
  onGoHome,
}: {
  fluent: Chain;
  swap: FluentSwap;
  /** Leaves the page for the wallet; without it the way out is the page's own back button. */
  onGoHome?: () => void;
}) {
  const { state } = swap;
  if (state.phase === "idle") return null;

  const { from, to } = state.leg;
  const heading =
    state.phase === "swapping"
      ? "Swapping"
      : state.phase === "settled"
        ? "Swap complete"
        : "Swap not confirmed";
  const detail =
    state.phase === "swapping"
      ? `Your ${from.symbol} is being swapped for ${to.symbol} on ${fluent.name}.` +
        // An External wallet asks for each transaction itself; a Fluent ID's Review has been.
        (swap.account?.kind === "external-wallet" ? " Confirm it in your wallet." : "")
      : state.phase === "settled"
        ? // The figure bought is the quote's: the pool pays what it stands at when the swap is mined.
          `You sold ${sideText(from)} for about ${sideText(to)}.`
        : state.message;
  const explorer = fluent.blockExplorers?.default;

  return (
    <div className="flex w-full flex-col gap-4 flex-1 items-center justify-center">
      <div className="flex flex-col items-center gap-3 px-4 pt-8 text-center">
        <StatusGlyph
          status={
            state.phase === "settled" ? "done" : state.phase === "swapping" ? "loading" : "waiting"
          }
        />
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{heading}</span>
          <span className="text-sm opacity-50">{detail}</span>
        </div>
      </div>

      {state.phase === "swapping" ? null : (
        <div className="flex w-full flex-col gap-2">
          {onGoHome ? (
            <Button className="w-full" onClick={onGoHome}>
              Back to wallet
            </Button>
          ) : null}
          <Button variant={onGoHome ? "ghost" : "default"} className="w-full" onClick={swap.reset}>
            {state.phase === "settled" ? "Make another swap" : "Start over"}
          </Button>
          {state.phase === "settled" && explorer ? (
            <Button
              variant="ghost"
              className="w-full"
              href={`${explorer.url}/tx/${state.hash}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              View on {explorer.name}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * The Bridge page's Swap form: an amount of one Default token the picked account holds on
 * Fluent, and the Default token it is traded for. The account is the Fluent ID or the External
 * wallet, picked on the form where a person has both. `swap` sends the Fluent swap, a Fluent
 * ID's as one Batch operation, and holds its outcome above the drawer.
 */
export function BridgeSwapForm({
  fluent,
  network,
  swap,
  onGoHome,
  header,
}: {
  /** Fluent: the chain both tokens are on. */
  fluent: Chain;
  network: FluentWidgetNetwork;
  swap: FluentSwap;
  /** Leaves the Bridge page for the wallet menu's Home; without it no such button shows. */
  onGoHome?: () => void;
  /**
   * Drawn above the form while it is the form on screen, and not above a token list or a
   * status: the Bridge page's switch between its forms.
   */
  header?: ReactNode;
}) {
  const { account, state, draft, gasSymbol } = swap;
  const tokens = getFluentSwapTokens(network);
  const contracts = getFluentSwapContracts(network);
  // A refused Review remounts this form: it opens on the pair and amount of that press.
  const [pair, setPair] = useState(() => {
    const [first, second] = tokens;
    const fallback = { sell: first?.symbol ?? "", buy: second?.symbol ?? "" };
    if (draft) return { sell: draft.sell, buy: draft.buy };
    return tokens.some((token) => token.symbol === DEFAULT_PAIR.sell) &&
      tokens.some((token) => token.symbol === DEFAULT_PAIR.buy)
      ? DEFAULT_PAIR
      : fallback;
  });
  const [amount, setAmount] = useState(() => draft?.amountText ?? "");
  const [picking, setPicking] = useState<"sell" | "buy" | false>(false);
  const sellToken = findFluentSwapToken(network, pair.sell);
  const buyToken = findFluentSwapToken(network, pair.buy);
  const sellsNative = sellToken ? isNativeFluentSwapToken(sellToken) : false;

  const fluentClient = usePublicClient({ chainId: fluent.id });
  const sender = account?.address;
  const fromWallet = account?.kind === "external-wallet";

  const {
    data: ethBalance,
    isLoading: ethBalanceLoading,
    queryKey: ethBalanceKey,
  } = useBalance({
    address: sender,
    chainId: fluent.id,
    // An External wallet pays gas in ETH whatever it sells, so its ETH is read for a token too.
    query: { enabled: Boolean(sender) && (sellsNative || fromWallet) },
  });
  const {
    data: tokenBalance,
    isLoading: tokenBalanceLoading,
    queryKey: tokenBalanceKey,
  } = useReadContract({
    address: sellToken?.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: sender ? [sender] : undefined,
    chainId: fluent.id,
    query: { enabled: !sellsNative && Boolean(sender && sellToken?.address) },
  });
  // A swap that was sent took its amount and its gas out of these balances: the form a person
  // returns to for another one must not offer what has already left. Read again whenever the
  // swap moves on, and not only once it is known to be mined: one that was sent and never
  // confirmed, or that failed after it was sent, may have taken them as well.
  const queryClient = useQueryClient();
  const balanceKeys = useRef([ethBalanceKey, tokenBalanceKey]);
  balanceKeys.current = [ethBalanceKey, tokenBalanceKey];
  const swapPhase = state.phase;
  useEffect(() => {
    if (swapPhase === "swapping") return;
    for (const queryKey of balanceKeys.current) void queryClient.invalidateQueries({ queryKey });
  }, [queryClient, swapPhase]);
  // Where no Review unmounted the form, it is still holding the amount that was just sold.
  const finished = state.phase === "settled" || state.phase === "unconfirmed";
  useEffect(() => {
    if (finished) setAmount("");
  }, [finished]);
  const balance = sellsNative ? ethBalance?.value : tokenBalance;
  const balanceLoading = sellsNative ? ethBalanceLoading : tokenBalanceLoading;

  // A Fluent ID that pays its gas in the token it sells is charged that token on top of the
  // amount, so the reserve's worth of it is kept back, priced by what Fluent's swap pays for it.
  const gasInToken = !fromWallet && !sellsNative && gasSymbol === pair.sell;
  const gasReserveQuery = useQuery({
    queryKey: ["fluent-bridge-swap-gas-reserve", fluent.id, pair.sell],
    queryFn: async () => {
      const eth = findFluentSwapToken(network, "ETH");
      if (!fluentClient || !contracts || !sellToken || !eth) {
        throw new Error("BridgeSwapForm gas reserve: the Fluent client or a token is missing");
      }
      const priced = await getFluentSwapQuote({
        client: fluentClient,
        network,
        contracts,
        tokenIn: eth,
        tokenOut: sellToken,
        amountIn: FLUENT_SWAP_NATIVE_GAS_RESERVE_WEI,
      });
      return priced.amountOut;
    },
    enabled: gasInToken && Boolean(fluentClient && contracts && sellToken),
    staleTime: 60_000,
    retry: false,
  });
  // Without a price the reserve cannot be counted in the token, and nothing is kept.
  const tokenReserve = (gasInToken ? gasReserveQuery.data : undefined) ?? 0n;
  const gasReserveLoading = gasInToken && gasReserveQuery.isLoading;
  // ETH is the one token that could pay for the swap itself, so a reserve of it always stays.
  const reserve = sellsNative ? FLUENT_SWAP_NATIVE_GAS_RESERVE_WEI : tokenReserve;
  const spendable = balance === undefined ? undefined : balance > reserve ? balance - reserve : 0n;

  const validated = validateBridgeAmount({
    input: amount,
    spendable: sender ? spendable : undefined,
    symbol: pair.sell,
    decimals: sellToken?.decimals,
    native: sellsNative,
    action: "swap",
  });
  const swapQuote = useFluentSwapQuote({
    network,
    tokenIn: sellToken,
    tokenOut: buyToken,
    amountIn: validated.wei,
    enabled: state.phase === "idle",
  });
  // A quote for another amount is the previous keystroke's, and is neither shown nor sent.
  const quote = swapQuote.quote?.amountIn === validated.wei ? swapQuote.quote : undefined;
  const quoteError =
    validated.wei === undefined || validated.error !== undefined
      ? undefined
      : swapQuote.noRoute
        ? `There is no ${pair.sell} to ${pair.buy} pool on ${fluent.name} right now.`
        : swapQuote.error
          ? "The swap cannot be priced right now. Try again in a moment."
          : undefined;
  // Flagged before the wallet is asked: with no ETH it cannot send the approval at all.
  const walletGasError =
    fromWallet && !sellsNative && validated.wei !== undefined && ethBalance?.value === 0n
      ? `This wallet holds no ETH on ${fluent.name} to pay for gas.`
      : undefined;
  const shownError = validated.error ?? walletGasError ?? quoteError;

  const priceTokens = useMemo(() => {
    const defaults = getFluentTokenDefaults(network) as Record<
      string,
      FluentTokenDefinition | undefined
    >;
    return [...new Set([defaults[pair.sell], defaults[pair.buy]])].filter(
      (definition): definition is FluentTokenDefinition => Boolean(definition),
    );
  }, [network, pair.buy, pair.sell]);
  const { prices } = useFluentTokenUsdPrices(priceTokens);

  if (state.phase !== "idle") {
    return <SwapStatusView fluent={fluent} swap={swap} onGoHome={onGoHome} />;
  }

  if (!sellToken || !buyToken) return null;

  if (picking) {
    const side = picking;
    return (
      <BridgeTokenPicker
        options={tokens.map((token) => ({ symbol: token.symbol, name: token.name }))}
        value={pair[side]}
        chain="destination"
        networkName={fluent.name}
        onSelect={(next) => {
          if (next !== pair[side]) {
            const other = side === "sell" ? "buy" : "sell";
            // Picking the token the other side holds turns the pair around instead of naming
            // one token twice.
            setPair((current) =>
              next === current[other]
                ? { sell: current.buy, buy: current.sell }
                : { ...current, [side]: next },
            );
            // Another token to sell invalidates the typed amount: the decimals differ, and so
            // does "max".
            if (side === "sell" || next === pair.sell) setAmount("");
            swap.dropDraft();
          }
          setPicking(false);
        }}
        onBack={() => setPicking(false)}
      />
    );
  }

  const priceOf = (symbol: string) => {
    const definition = priceTokens.find((candidate) => candidate.symbol === symbol);
    return definition ? prices[fluentTokenIdentity(definition)] : undefined;
  };
  const amountUsd = formatAmountUsd(amount, priceOf(pair.sell));
  const buyWei = quote?.amountOut;
  // The pool pays what it stands at when the swap is mined, so every figure bought is an estimate.
  const buyText =
    buyWei === undefined ? "0" : `≈ ${formatAmount(buyWei, buyToken.decimals, buyToken.symbol)}`;
  const buyUsd = formatAmountUsd(
    buyWei === undefined ? "0" : formatUnits(buyWei, buyToken.decimals),
    priceOf(pair.buy),
  );
  const minimumOut = quote
    ? applyFluentSwapSlippage(quote.amountOut, FLUENT_SWAP_SLIPPAGE_BPS)
    : undefined;
  // What one whole unit of the sold token buys, in the bought token's smallest unit.
  const rate = quote
    ? (quote.amountOut * 10n ** BigInt(sellToken.decimals)) / quote.amountIn
    : undefined;
  const amountOf = (wei: bigint, token: FluentSwapToken) =>
    `${formatAmount(wei, token.decimals, token.symbol)} ${token.symbol}`;
  const quoteLoading = validated.wei !== undefined && !shownError && !quote;
  const canSubmit =
    Boolean(sender) && account?.ready === true && !swap.busy && !shownError && quote !== undefined;

  const submit = () => {
    if (!quote) return;
    void swap.send({ quote, amountText: amount });
  };

  return (
    <div className="flex w-full flex-col gap-4 flex-1">
      {header}
      <div className="flex flex-col gap-2">
        <AmountCard
          label={
            account ? (
              <>
                Sell from
                <AccountPicker
                  value={account}
                  accounts={swap.accounts}
                  onChange={(next) => {
                    if (next === account.kind) return;
                    // The amount was typed against the other account's balance.
                    setAmount("");
                    swap.selectAccount(next);
                  }}
                />
              </>
            ) : (
              "Sell"
            )
          }
        >
          <div className="flex items-center gap-5">
            <div className="flex min-w-0 flex-1 flex-col [container-type:inline-size]">
              <input
                aria-label={`Amount to swap in ${pair.sell}`}
                className={AMOUNT_INPUT_CLASS}
                style={getAmountFontStyle(amount || "0")}
                placeholder="0"
                inputMode="decimal"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={shownError ? true : undefined}
                value={amount}
                onChange={(event) =>
                  setAmount((current) =>
                    sanitizeBridgeAmountInput(event.target.value, current, sellToken.decimals),
                  )
                }
              />
            </div>
            <TokenPickerTrigger
              symbol={pair.sell}
              chain="destination"
              label="Token to sell"
              onOpen={() => setPicking("sell")}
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
                      balance !== undefined ? formatUnits(balance, sellToken.decimals) : undefined
                    }
                  >
                    {balanceLoading
                      ? "Loading balance..."
                      : `${formatAmount(balance, sellToken.decimals, pair.sell)} ${pair.sell}`}
                  </span>
                  <button
                    type="button"
                    className="font-medium text-foreground/70 transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={balanceLoading || gasReserveLoading || !spendable}
                    onClick={() => {
                      if (spendable) setAmount(formatUnits(spendable, sellToken.decimals));
                    }}
                  >
                    Max
                  </button>
                </div>
              </div>
              {shownError ? <span className="text-xs text-destructive">{shownError}</span> : null}
            </div>
          ) : null}
        </AmountCard>

        {/* No height of its own: the button sits over the gap between the two cards. */}
        <div className="relative z-10 -my-1 flex h-0 justify-center">
          <button
            type="button"
            aria-label="Switch the tokens"
            className="absolute top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full border-4 border-background bg-foreground/10 text-foreground/70 transition-colors hover:text-foreground"
            onClick={() => {
              setPair((current) => ({ sell: current.buy, buy: current.sell }));
              // The amount was typed in the token that is now bought.
              setAmount("");
              swap.dropDraft();
            }}
          >
            <Icon name="arrow-up-down-line" className="size-3.5" />
          </button>
        </div>

        <AmountCard
          label="Buy"
          aside={
            account ? (
              // The account that sells is the one credited.
              <span className="text-sm text-foreground/60">
                {`To ${ACCOUNT_LABELS[account.kind]}`}
              </span>
            ) : null
          }
        >
          <div className="flex items-center justify-between gap-5">
            <div className="min-w-0 flex-1 [container-type:inline-size]">
              <span
                className={`block truncate font-medium leading-[1.2] ${buyText === "0" ? "text-foreground/40" : "text-foreground"}`}
                style={getAmountFontStyle(buyText)}
                title={
                  buyWei === undefined
                    ? undefined
                    : `${formatUnits(buyWei, buyToken.decimals)} ${buyToken.symbol}`
                }
              >
                {buyText}
              </span>
            </div>
            <TokenPickerTrigger
              symbol={pair.buy}
              chain="destination"
              label="Token to buy"
              onOpen={() => setPicking("buy")}
            />
          </div>
          {buyUsd ? (
            <span className="min-w-0 truncate text-sm text-foreground/60" title={buyUsd}>
              {buyWei === undefined ? buyUsd : `≈ ${buyUsd}`}
            </span>
          ) : null}
        </AmountCard>
      </div>

      {quote && rate !== undefined && minimumOut !== undefined ? (
        <TooltipProvider delay={200}>
          <div className="flex flex-col gap-3.5 py-2">
            <SummaryRow label="Rate" value={`1 ${pair.sell} ≈ ${amountOf(rate, buyToken)}`} />
            <SummaryRow
              label="Minimum received"
              value={amountOf(minimumOut, buyToken)}
              valueTitle={`${formatUnits(minimumOut, buyToken.decimals)} ${buyToken.symbol}`}
              tooltip={
                "The price can move before the swap is mined. If it would pay less than this, " +
                "the swap is not made and nothing is sold."
              }
            />
          </div>
        </TooltipProvider>
      ) : null}

      {/* An External wallet sends the approval and the swap as two transactions of its own. */}
      {fromWallet && !sellsNative ? (
        <span className="text-xs text-foreground/60">
          {`You'll confirm twice in your wallet: approve ${pair.sell}, then swap. ` +
            "Gas is paid in ETH."}
        </span>
      ) : null}

      {state.error ? <span className="text-xs text-destructive">{state.error}</span> : null}

      <Button className="w-full" disabled={!canSubmit} onClick={submit}>
        {!account?.ready ? (
          <>
            <Spinner className="size-4" />
            {fromWallet ? "Preparing your wallet…" : "Preparing your account…"}
          </>
        ) : swap.busy ? (
          <>
            <Spinner className="size-4" />
            Finishing your last swap…
          </>
        ) : quoteLoading ? (
          <>
            <Spinner className="size-4" />
            Getting a quote…
          </>
        ) : (
          `Swap ${pair.sell} to ${pair.buy}`
        )}
      </Button>
    </div>
  );
}
