import {
  type FluentDisplayToken,
  type FluentTokenBalance,
  fluentTestnetTokenDefaults,
  mergeFluentDisplayTokens,
} from "@fluent.xyz/connect-sdk";
import type { ActivityPriceLookup } from "@fluent.xyz/connect/internal/components/WalletMenuActivity";
import type { FluentAnalyticsTrack } from "@fluent.xyz/connect/internal/core/analytics";
import type {
  FluentStoredSession,
  FluentWidgetConfig,
} from "@fluent.xyz/connect/internal/core/config";
import type { FluentWidgetAccount } from "@fluent.xyz/connect/internal/widget/batchOperation";

/*
 * The made-up values the product components' stories render: accounts, hashes, the testnet
 * Default tokens with balances, prices and images. Nothing here is read from a chain or a
 * service, and every image is a data URI, so a story requests nothing.
 */

/** The Fluent ID the stories show as signed in. */
export const FLUENT_ID = "0x92b70EDC8975E9Cac4dB54C75c136465817Bb8C7" as const;

/** The External wallet the stories show as connected. */
export const EXTERNAL_WALLET = "0x8077c0aa108b77a4c0848471b88f97f4fb8fa4df" as const;

/** Someone else's address: a transfer's recipient or sender. */
export const COUNTERPARTY = "0xdC9BF18a1c307ce1A84e2775C7645e57eB373CD4" as const;

/** A contract a Batch operation calls. */
export const CONTRACT = "0x1ccF23916C572379630b067e9a0CbBddb56C5e72" as const;

/** A 32-byte hash made by repeating `seed`, so each fixture's hash is told apart at a glance. */
export function hash(seed: string): `0x${string}` {
  return `0x${seed.repeat(Math.ceil(64 / seed.length)).slice(0, 64)}`;
}

/** The testnet Default tokens, as the widget lists them: ETH, USDnr, BLEND. */
export const TOKENS: FluentDisplayToken[] = mergeFluentDisplayTokens({
  defaults: Object.values(fluentTestnetTokenDefaults),
});

/** Returns the token of `symbol` among `TOKENS`. */
export function token(symbol: string): FluentDisplayToken {
  const found = TOKENS.find((candidate) => candidate.symbol === symbol);
  if (!found) throw new Error(`no testnet Default token ${symbol}`);
  return found;
}

/** A balance of each Default token, in base units: 0.25 ETH, 120 USDnr, 3,400 BLEND. */
export const BALANCES: FluentTokenBalance[] = TOKENS.map((entry) => {
  const raw = { ETH: 250_000_000_000_000_000n, USDnr: 120_000_000n, BLEND: 3_400n * 10n ** 18n }[
    entry.symbol
  ];
  return raw === undefined
    ? { ...entry, raw: null, formatted: null, status: "not-configured" }
    : { ...entry, raw, formatted: null, status: "ready" };
});

/** USD per token, by symbol. */
export const USD_PRICES: Readonly<Record<string, number>> = {
  ETH: 4_180.25,
  USDnr: 1,
  BLEND: 0.072,
};

/** USD per token, keyed by Token identity, as `SendTokenForm` reads them. */
export const USD_PRICES_BY_IDENTITY: Readonly<Record<string, number>> = Object.fromEntries(
  TOKENS.flatMap((entry) => {
    const price = USD_PRICES[entry.symbol];
    return price === undefined ? [] : [[entry.identity, price]];
  }),
);

/** The price lookup the Activity pages take, by symbol. */
export const priceOf: ActivityPriceLookup = ({ symbol }) =>
  symbol ? USD_PRICES[symbol] : undefined;

/**
 * The widget config of the App the stories render for, on testnet. Its App id and Privy client id
 * are the only ones the Storybook carries: the public values `apps/widget-preview` commits, which
 * never sign anyone in.
 */
export const WIDGET_CONFIG: FluentWidgetConfig = {
  appId: "app_8908941315934a06b738c6804ce26132",
  privyClientId: "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1",
  network: "testnet",
  appName: "Fluent Chess",
};

/** An analytics sink that records nothing. */
export const track: FluentAnalyticsTrack = () => {};

/** The Widget account of a signed-in Fluent ID. */
export const FLUENT_ID_ACCOUNT: FluentWidgetAccount = {
  address: FLUENT_ID,
  connected: true,
  executionReady: true,
  executionStatus: "ready",
  type: "smart",
  capabilities: { atomicBatch: true, erc20Gas: true },
};

/** A Widget session for the fixture Fluent ID, holding no real token. */
export const FLUENT_ID_SESSION: FluentStoredSession = {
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

/** The Widget account of a connected External wallet. */
export const EXTERNAL_WALLET_ACCOUNT: FluentWidgetAccount = {
  address: EXTERNAL_WALLET,
  connected: true,
  executionReady: true,
  executionStatus: "ready",
  type: "eoa",
  capabilities: { atomicBatch: false, erc20Gas: false },
};

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`,
  )}`;

/** A linked X picture: a face on a warm ground. */
export const X_PICTURE = svg(
  '<rect width="64" height="64" fill="#f59e0b"/><circle cx="32" cy="26" r="12" fill="#7c2d12"/><rect x="14" y="42" width="36" height="22" rx="11" fill="#7c2d12"/>',
);

/** An App's default logo: a mark on a cool ground. */
export const APP_LOGO = svg(
  '<rect width="64" height="64" fill="#4f46e5"/><path d="M18 46 32 16l14 30z" fill="#e0e7ff"/>',
);
