/**
 * The walks of the `Catalog/Clickable UI` story file: each is the `play` function of a story pair
 * `Walk: <walk> · Desktop` and `Walk: <walk> · Mobile`, which `test:stories` runs in headless
 * Chromium at 1280 px and 390 px. A walk starts on the screen its `from` names, acts as a person
 * would, with the story context's `userEvent`, and asserts what the drawer shows. The `Opens on`
 * walks click nothing: they check one state as it loads, since the state stories themselves keep
 * `play` undefined for their gallery frames.
 *
 * `test/account-screen.test.ts` holds each walk to its story pair: the pair's `play` is the walk's,
 * and it renders the state story `from` names, or the `Playground` with `args`.
 */
import type { StoryObj } from "@storybook/react-vite";
import { formatAddress } from "@fluent.xyz/connect/internal/utils/formatAddress";
import { expect, screen, waitFor, within } from "storybook/test";

import { COUNTERPARTY, FLUENT_ID } from "../src/fixtures";

type Play = NonNullable<StoryObj["play"]>;
type Context = Parameters<Play>[0];

/** The states of the screen, in the order of its gallery. */
export const ACCOUNT_STATES = [
  "Tokens",
  "Send",
  "Review",
  "Transfer",
  "Activity",
  "Bridge",
  "Settings",
] as const;

export type AccountState = (typeof ACCOUNT_STATES)[number];

/** The values of the `Playground`'s `account` arg. */
export const ACCOUNT_KINDS = ["Fluent ID", "Fluent ID with External wallet"] as const;

/** The layout width of each variant, the viewports of `.storybook/preview.tsx`. */
const WIDTHS = { Desktop: 1280, Mobile: 390 } as const;

// The drawer sits `--drawer-inset` (8 px) inside the edge it is anchored to; the rest is slack
// for sub-pixel rounding.
const EDGE_PX = 16;

// Long enough for the drawer's entrance and for the stubbed reads a page takes as it mounts.
const TIMEOUT_MS = 5000;

const LIVE = { timeout: TIMEOUT_MS };

/** The account drawer, by the label `FluentAccountDrawer` gives it. */
const DRAWER = '[role="dialog"][aria-label="Connected account"]';

function variantOf(context: Context): keyof typeof WIDTHS {
  return context.name.endsWith(" · Mobile") ? "Mobile" : "Desktop";
}

/**
 * Waits for the account drawer and checks it is open where the widget puts it: a bottom sheet
 * with a swipe handle at 390 px, a side panel against the right edge at 1280 px.
 */
async function expectDrawerOpen(context: Context): Promise<HTMLElement> {
  const variant = variantOf(context);
  expect(window.innerWidth).toBe(WIDTHS[variant]);
  // By its label attribute: on a page the drawer's accessible name is the page's title.
  let drawer = document.body;
  await waitFor(() => {
    const found = document.querySelector<HTMLElement>(DRAWER);
    expect(found).not.toBeNull();
    drawer = found as HTMLElement;
  }, LIVE);
  await waitFor(() => {
    expect(drawer).toBeVisible();
    const box = drawer.getBoundingClientRect();
    const handle = drawer.querySelector('[data-slot="drawer-swipe-handle"]');
    if (variant === "Mobile") {
      expect(handle).not.toBeNull();
      expect(Math.abs(window.innerHeight - box.bottom)).toBeLessThanOrEqual(EDGE_PX);
    } else {
      expect(handle).toBeNull();
      expect(Math.abs(window.innerWidth - box.right)).toBeLessThanOrEqual(EDGE_PX);
      expect(box.left).toBeGreaterThan(window.innerWidth / 2);
    }
  }, LIVE);
  return drawer;
}

/** The title in the drawer's header, which only a page has; `null` on the wallet menu. */
function pageTitle(drawer: HTMLElement): string | null {
  return drawer.querySelector('[data-slot="drawer-title"]')?.textContent ?? null;
}

async function expectPage(drawer: HTMLElement, title: string): Promise<void> {
  await waitFor(() => expect(pageTitle(drawer)).toBe(title), LIVE);
}

/** The wallet menu: the account header in place of a page title, `panel` selected. */
async function expectWalletMenu(drawer: HTMLElement, panel: "Tokens" | "Activity"): Promise<void> {
  await waitFor(() => {
    expect(pageTitle(drawer)).toBeNull();
    expect(within(drawer).getByLabelText("Account actions")).toBeVisible();
    expect(within(drawer).getByRole("tab", { name: panel })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }, LIVE);
}

/** The rows of the selected panel's list that open a page. */
function activityRows(drawer: HTMLElement): HTMLElement[] {
  return within(within(drawer).getByRole("tabpanel"))
    .queryAllByRole("listitem")
    .flatMap((row) => within(row).queryAllByRole("button").slice(0, 1));
}

async function expectActivityRows(drawer: HTMLElement): Promise<HTMLElement[]> {
  let rows: HTMLElement[] = [];
  await waitFor(() => {
    rows = activityRows(drawer);
    expect(rows.length).toBeGreaterThan(0);
  }, LIVE);
  return rows;
}

async function expectBridgeForm(drawer: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(within(drawer).getByLabelText(/^Amount to deposit in /)).toBeEnabled();
  }, LIVE);
  expect(within(drawer).queryByText("Bridging is not available here")).toBeNull();
}

/** Opens the Send page from the wallet menu's Send button. */
async function openSend(context: Context, drawer: HTMLElement): Promise<void> {
  const send = within(drawer).getByRole("button", { name: "Send" });
  await waitFor(() => expect(send).toBeEnabled(), LIVE);
  await context.userEvent.click(send);
  await expectPage(drawer, "Send");
}

/** Types the fixture recipient and `amount` into the Send form; returns the token's symbol. */
async function fillSend(context: Context, drawer: HTMLElement, amount: string): Promise<string> {
  const amountField = await within(drawer).findByLabelText(/^Amount of \S+ to send$/, {}, LIVE);
  const symbol = /^Amount of (\S+) to send$/.exec(amountField.getAttribute("aria-label") ?? "");
  const recipient = within(drawer).getByLabelText("Recipient address");
  await context.userEvent.clear(recipient);
  await context.userEvent.type(recipient, COUNTERPARTY);
  await context.userEvent.clear(amountField);
  await context.userEvent.type(amountField, amount);
  expect(symbol?.[1]).toBeTruthy();
  return symbol?.[1] ?? "";
}

/**
 * Waits for the Send form's estimated network fee to read as a figure, `≈ <amount> <symbol>`,
 * which it does once the stubbed chain answers the estimate; `—` means the estimate is idle,
 * failed, or has no fee token.
 */
async function expectEstimatedFee(drawer: HTMLElement): Promise<void> {
  await waitFor(() => {
    // `SummaryRow`: the label's span, then a span whose first child holds the value.
    const label = within(drawer).getByText("Est. network fee");
    const value = label.parentElement?.lastElementChild?.firstElementChild;
    expect(value?.textContent ?? "").toMatch(/^≈ /);
  }, LIVE);
}

/** The Send form's submit button, `Send <symbol>`. */
function submitButton(drawer: HTMLElement): HTMLElement {
  return within(drawer).getByRole("button", { name: /^Send \S+$/ });
}

/** Submits an amount the form accepts against the stubbed balance, and waits for its Review. */
async function submitSend(context: Context, drawer: HTMLElement): Promise<void> {
  const submit = submitButton(drawer);
  await waitFor(() => expect(submit).toBeEnabled(), LIVE);
  // The form checks the amount against the chosen token's balance; no message means it is below.
  expect(within(drawer).queryByText(/Amount exceeds your \S+ balance\./)).toBeNull();
  await context.userEvent.click(submit);
  await expectPage(drawer, "Confirm transaction");
}

/** Chooses `item` in the account header's menu. */
async function chooseAccountAction(context: Context, drawer: HTMLElement, item: string) {
  await context.userEvent.click(within(drawer).getByLabelText("Account actions"));
  await context.userEvent.click(await screen.findByRole("option", { name: item }, LIVE));
}

async function back(context: Context, drawer: HTMLElement): Promise<void> {
  await context.userEvent.click(within(drawer).getByRole("button", { name: "Back" }));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A walk: the screen its story starts on, the `Playground`'s args when it starts there, its play. */
export type AccountWalk = {
  from: AccountState | "Playground";
  args?: Record<string, unknown>;
  play: Play;
};

/** A walk that clicks nothing and checks `state` as it loads. */
function opensOn(state: AccountState, check: (drawer: HTMLElement) => Promise<void>): AccountWalk {
  return {
    from: state,
    play: async (context) => {
      await check(await expectDrawerOpen(context));
    },
  };
}

/** The walks, by the name between `Walk: ` and ` · Desktop` or ` · Mobile` in their stories. */
export const ACCOUNT_WALKS: Record<string, AccountWalk> = {
  "Opens on Tokens": opensOn("Tokens", (drawer) => expectWalletMenu(drawer, "Tokens")),
  "Opens on Send": opensOn("Send", async (drawer) => {
    await expectPage(drawer, "Send");
    expect(within(drawer).getByRole("region", { name: "Send tokens" })).toBeVisible();
  }),
  "Opens on Review": opensOn("Review", async (drawer) => {
    await expectPage(drawer, "Confirm transaction");
    expect(within(drawer).getByRole("button", { name: "Confirm and sign" })).toBeVisible();
  }),
  "Opens on Transfer": opensOn("Transfer", (drawer) => expectPage(drawer, "Transfer")),
  "Opens on Activity": opensOn("Activity", async (drawer) => {
    await expectWalletMenu(drawer, "Activity");
    await expectActivityRows(drawer);
  }),
  "Opens on Bridge": opensOn("Bridge", async (drawer) => {
    await expectPage(drawer, "Bridge");
    await expectBridgeForm(drawer);
  }),
  "Opens on Settings": opensOn("Settings", (drawer) => expectPage(drawer, "Settings")),

  "Send, Review and Transfer": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await expectWalletMenu(drawer, "Tokens");
      await openSend(context, drawer);
      await fillSend(context, drawer, "0.01");
      await submitSend(context, drawer);
      // The Review's X is its cancel: it returns to the page the Review was opened from.
      await context.userEvent.click(within(drawer).getByRole("button", { name: "Close" }));
      await expectPage(drawer, "Send");
      const symbol = await fillSend(context, drawer, "0.01");
      await submitSend(context, drawer);
      await context.userEvent.click(
        within(drawer).getByRole("button", { name: "Confirm and sign" }),
      );
      await expectPage(drawer, "Transfer");
      await waitFor(() => {
        expect(within(drawer).getByTitle(`0.01 ${symbol}`)).toBeVisible();
        expect(within(drawer).getByText("Pending")).toBeVisible();
        expect(within(drawer).getByText(formatAddress(COUNTERPARTY))).toBeVisible();
      }, LIVE);
    },
  },

  "Send fee estimate": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await openSend(context, drawer);
      // Below every fixture balance, whichever token the form starts on.
      await fillSend(context, drawer, "0.01");
      await expectEstimatedFee(drawer);
      expect(pageTitle(drawer)).toBe("Send");
    },
  },

  "Send above the balance": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await openSend(context, drawer);
      // Above every fixture balance, whichever token the form starts on.
      await fillSend(context, drawer, "1000000");
      await waitFor(() => {
        expect(within(drawer).getByText(/Amount exceeds your \S+ balance\./)).toBeVisible();
      }, LIVE);
      expect(submitButton(drawer)).toBeDisabled();
      expect(pageTitle(drawer)).toBe("Send");
    },
  },

  "Activity row and Back": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await expectWalletMenu(drawer, "Tokens");
      await context.userEvent.click(within(drawer).getByRole("tab", { name: "Activity" }));
      await expectWalletMenu(drawer, "Activity");
      const [first] = await expectActivityRows(drawer);
      await context.userEvent.click(first as HTMLElement);
      await expectPage(drawer, "Transfer");
      await back(context, drawer);
      await expectWalletMenu(drawer, "Activity");
    },
  },

  "Bridge and Back": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await expectWalletMenu(drawer, "Tokens");
      await context.userEvent.click(within(drawer).getByRole("button", { name: "Bridge" }));
      await expectPage(drawer, "Bridge");
      await expectBridgeForm(drawer);
      await back(context, drawer);
      await expectWalletMenu(drawer, "Tokens");
    },
  },

  "Settings and Back": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await expectWalletMenu(drawer, "Tokens");
      await chooseAccountAction(context, drawer, "Settings");
      await expectPage(drawer, "Settings");
      await back(context, drawer);
      await expectWalletMenu(drawer, "Tokens");
    },
  },

  "Close on a page and reopen": {
    from: "Tokens",
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await chooseAccountAction(context, drawer, "Settings");
      await expectPage(drawer, "Settings");
      await context.userEvent.keyboard("{Escape}");
      await waitFor(() => {
        expect(document.querySelector(DRAWER)).toBeNull();
      }, LIVE);
      await context.userEvent.click(
        within(context.canvasElement).getByRole("button", {
          name: new RegExp(escapeRegExp(formatAddress(FLUENT_ID))),
        }),
      );
      await expectWalletMenu(await expectDrawerOpen(context), "Tokens");
    },
  },

  "External wallet in the header": {
    from: "Playground",
    args: { account: "Fluent ID with External wallet" },
    play: async (context) => {
      const drawer = await expectDrawerOpen(context);
      await waitFor(() => {
        expect(within(drawer).getByLabelText("Account actions")).toHaveTextContent(
          formatAddress(FLUENT_ID),
        );
      }, LIVE);
    },
  },
};
