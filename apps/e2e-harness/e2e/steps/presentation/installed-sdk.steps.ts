import type { Locator, Page } from "@playwright/test";
import { ORIGIN_VARIABLE } from "../../../../../packages/connect/test/presentationArtifactHarness";
import { EMAIL, FLUENT_ID_LABEL, Given, LOGIN_CODE, Then, When, expect } from "../../fixtures";

// Steps of `features/presentation/installed-sdk.feature`, run by `playwright.presentation.config.ts`
// against the external App its global setup built from the packed SDK and serves. A scenario reads
// only what the page's public API settled, from the App's own record (`window.__consumer.log()`).

const MESSAGE = "Sign in to the presentation consumer";
/** Upper bound of a wait on a page condition, not a sleep. */
const WAIT = { timeout: 10_000 };
const MAGENTA = "rgb(255, 0, 255)";

/** The two widths the Storybook reference states are drawn at. */
const VIEWPORTS: Record<string, { width: number; height: number; dialog: number; review: number }> =
  {
    desktop: { width: 1280, height: 800, dialog: 384, review: 520 },
    mobile: { width: 390, height: 844, dialog: 358, review: 342 },
  };

type HostStyles = Awaited<ReturnType<typeof hostStyles>>;
type ShadowHost = Awaited<ReturnType<typeof shadowHost>>;

/** What a scenario records about its page between steps. */
type Scenario = {
  origin: string;
  requests: Array<{ url: string; type: string }>;
  failures: Array<{ url: string; type: string; error: string }>;
  pageErrors: string[];
  hostBefore?: HostStyles;
  shadowBefore?: ShadowHost;
  tabOrder?: string[];
};

const records = new WeakMap<Page, Scenario>();

function recordOf(page: Page): Scenario {
  const record = records.get(page);
  if (!record) throw new Error("no App was opened in this scenario");
  return record;
}

function origin(): string {
  const value = process.env[ORIGIN_VARIABLE];
  if (!value) throw new Error(`${ORIGIN_VARIABLE} is unset: run playwright.presentation.config.ts`);
  return value;
}

const signInDialog = (page: Page) => page.locator("[role=dialog][data-slot=dialog-content]");
const review = (page: Page) => page.getByRole("dialog", { name: "Confirm Fluent signature" });
const drawer = (page: Page) => page.locator("[data-slot=drawer-popup]");
const accountMenu = (page: Page) => drawer(page).getByRole("combobox", { name: "Account actions" });
const gasToken = (page: Page) => drawer(page).locator("#gas-payment");
const toast = (page: Page) => page.getByText("Invalid code. Please try again.");

/** Opens the App at `path` with Quick sign off, recording its requests and errors. */
async function openApp(page: Page, network: { settings: { quick_sign: boolean } }, path: string) {
  network.settings.quick_sign = false;
  const record: Scenario = { origin: origin(), requests: [], failures: [], pageErrors: [] };
  records.set(page, record);
  page.on("request", (request) =>
    record.requests.push({ url: request.url(), type: request.resourceType() }),
  );
  page.on("requestfailed", (request) =>
    record.failures.push({
      url: request.url(),
      type: request.resourceType(),
      error: request.failure()?.errorText ?? "",
    }),
  );
  page.on("pageerror", (error) => record.pageErrors.push(String(error)));
  await page.goto(`${record.origin}${path}`);
  await page.waitForFunction("window.__consumerReady === true", undefined, { timeout: 15_000 });
}

/** What a host's rules give its own text, link and button, read from the computed styles. */
async function hostStyles(page: Page) {
  return page.evaluate(() => {
    const pick = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        color: style.color,
        fontFamily: style.fontFamily,
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderTopLeftRadius,
        textTransform: style.textTransform,
        textDecoration: style.textDecorationLine,
      };
    };
    return {
      root: getComputedStyle(document.documentElement).fontSize,
      body: pick("body"),
      text: pick("#host-probe"),
      link: pick("#host-probe a"),
      button: pick("#host-button"),
    };
  });
}

/** The shadow-root App's own button styles, the widget roots inside it and its focused element. */
async function shadowHost(page: Page) {
  return page.evaluate(() => {
    const shadow = document.getElementById("shadow-host")?.shadowRoot;
    const button = shadow?.querySelector("#host-button");
    const style = button ? getComputedStyle(button) : null;
    return {
      button: style && {
        fontFamily: style.fontFamily,
        backgroundColor: style.backgroundColor,
        textTransform: style.textTransform,
      },
      widgetRoots: shadow?.querySelectorAll(".fluent-root").length ?? -1,
      focused: shadow?.activeElement?.textContent ?? null,
    };
  });
}

/** The page's settlements of `name`, read from the App's own record. */
async function settled(
  page: Page,
  name: string,
): Promise<Array<{ name: string; detail?: unknown }>> {
  const log = (await page.evaluate("window.__consumer.log()")) as Array<{
    name: string;
    detail?: unknown;
  }>;
  return log.filter((entry) => entry.name.startsWith(`${name}:`));
}

/** Resolves once the App's record holds `count` settlements of `name`, or at least `count`. */
async function settles(page: Page, name: string, count: number, atLeast = false): Promise<void> {
  await page.waitForFunction(
    ({ name, count, atLeast }) => {
      const consumer = (window as unknown as { __consumer: { log(): Array<{ name: string }> } })
        .__consumer;
      const length = consumer.log().filter((entry) => entry.name.startsWith(`${name}:`)).length;
      return atLeast ? length >= count : length === count;
    },
    { name, count, atLeast },
    WAIT,
  );
}

/** Resolves once the focused element is inside the element `locator` finds. */
async function focusInside(page: Page, locator: Locator): Promise<void> {
  await page.waitForFunction(
    (node) => node.contains(document.activeElement),
    await locator.elementHandle(),
    WAIT,
  );
}

/** Whether the widget's top-layer dialog is open. */
function topLayerOpen(page: Page) {
  return page.evaluate(() =>
    Boolean(document.querySelector<HTMLDialogElement>("dialog[data-fluent-top-layer]")?.open),
  );
}

/** Where a widget overlay sits: under the widget's root, in its layers, in the document. */
function layered(node: Element) {
  return {
    inRoot: Boolean(node.closest(".fluent-root")),
    inWidgetLayer: Boolean(
      node.closest("[data-fluent-portal-root], dialog[data-fluent-top-layer]"),
    ),
    inDocument: node.getRootNode() === document,
  };
}

/**
 * Resolves once every font face the page has started loading has settled, no finite animation is
 * still running on the page and `locator`'s box has held still across two animation frames, so
 * geometry is read from the settled layout in its final type.
 */
async function layoutSettled(locator: Locator): Promise<void> {
  await locator.evaluate(async (node) => {
    await document.fonts.ready;
    const running = () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)),
        );
    for (let pending = running(); pending.length > 0; pending = running()) {
      await Promise.all(pending.map((animation) => animation.finished.catch(() => undefined)));
    }
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    let last = "";
    for (;;) {
      await frame();
      const rect = node.getBoundingClientRect();
      const now = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (now === last) return;
      last = now;
    }
  });
}

/** `actual` within two pixels of `expected`, the rounding a renderer may move a box by. */
function near(actual: number, expected: number, what: string): void {
  expect(Math.abs(actual - expected), `${what}: ${actual} against ${expected}`).toBeLessThanOrEqual(
    2,
  );
}

async function signedInBySmartAccount(page: Page): Promise<void> {
  await page
    .locator('[data-testid=account][data-account-type="smart"]')
    .waitFor({ timeout: 30_000 });
  await signInDialog(page).waitFor({ state: "hidden" });
}

async function connectByEmail(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open connect" }).click();
  const dialog = signInDialog(page);
  await dialog.getByRole("button", { name: "Continue with email" }).click();
  await dialog.getByLabel("Email address").fill(EMAIL);
  await dialog.getByRole("button", { name: "Send code" }).click();
  await dialog.getByText(`Enter the code sent to ${EMAIL}.`).waitFor();
  await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await page
    .locator('[data-testid=account][data-account-type="smart"]')
    .waitFor({ timeout: 30_000 });
  await page.locator('[data-testid=account][data-signing-mode="prompt"]').waitFor();
  await signInDialog(page).waitFor({ state: "hidden" });
}

async function mount(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Mount widget" }).click();
  await page.getByRole("button", { name: "Open connect" }).waitFor({ timeout: 15_000 });
}

// The App and its widget.

Given("an App on the installed SDK", async ({ page, network }) => {
  await openApp(page, network, "/");
});

Given("an App inside its own shadow root on the installed SDK", async ({ page, network }) => {
  await openApp(page, network, "/?shadow");
});

Given("an App on the installed SDK, {word} width", async ({ page, network }, name: string) => {
  const viewport = VIEWPORTS[name];
  if (!viewport) throw new Error(`no reference viewport named ${name}`);
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await openApp(page, network, "/");
});

Given(
  "an App on the installed SDK, with the person signed in by email",
  async ({ page, network }) => {
    await openApp(page, network, "/");
    await mount(page);
    await connectByEmail(page);
  },
);

When("the App mounts the widget", async ({ page }) => {
  await mount(page);
});

When("the App unmounts the widget", async ({ page }) => {
  await page.getByRole("button", { name: "Unmount widget" }).click();
  await page.getByRole("button", { name: "Mount widget" }).waitFor();
});

When("they press Escape", async ({ page }) => {
  await page.keyboard.press("Escape");
});

Then("the page reported no error", async ({ page }) => {
  expect(recordOf(page).pageErrors).toEqual([]);
});

Then("the widget leaves nothing on the page", async ({ page }) => {
  expect(
    await page.evaluate(() => ({
      roots: document.querySelectorAll(".fluent-root").length,
      portals: document.querySelectorAll("[data-fluent-portal-root]").length,
      topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
      toasts: document.querySelectorAll("[data-fluent-toast-layer]").length,
    })),
  ).toEqual({ roots: 0, portals: 0, topLayers: 0, toasts: 0 });
});

Then("focus returns to {string}", async ({ page }, control: string) => {
  await page.waitForFunction((text) => document.activeElement?.textContent === text, control, WAIT);
});

// Connect.

When("the person opens Connect", async ({ page }) => {
  await page.getByRole("button", { name: "Open connect" }).click();
  await signInDialog(page).waitFor();
});

When("the person double-clicks Open connect", async ({ page }) => {
  await page.getByRole("button", { name: "Open connect" }).dblclick();
  await signInDialog(page).waitFor();
});

Then("one sign-in dialog is open", async ({ page }) => {
  expect(await signInDialog(page).count()).toBe(1);
});

Then("the sign-in dialog is closed", async ({ page }) => {
  await signInDialog(page).waitFor({ state: "hidden" });
});

Then("the sign-in dialog shows one presentation connect view", async ({ page }) => {
  expect(await signInDialog(page).locator('[data-slot="connect-view"]').count()).toBe(1);
});

When("they choose email and press Escape", async ({ page }) => {
  await signInDialog(page).getByRole("button", { name: "Continue with email" }).click();
  await page.keyboard.press("Escape");
});

Then(
  "Connect is the presentation connect view, its three sign-in methods first",
  async ({ page }) => {
    const dialog = signInDialog(page);
    expect(await page.getByRole("dialog", { name: "Sign in" }).count(), "dialog name").toBe(1);
    expect(await dialog.locator('[data-slot="connect-view"]').count(), "the connect view").toBe(1);
    const labels = await dialog.getByRole("button").allTextContents();
    expect(labels.slice(0, 3)).toEqual([
      "Continue with X",
      "Continue with Google",
      "Continue with email",
    ]);
    const slots = await dialog
      .locator('button:not([data-slot="dialog-close"])')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-slot")));
    expect(slots.filter((slot) => slot !== "button")).toEqual([]);
  },
);

Then("focus is inside the sign-in dialog", async ({ page }) => {
  await focusInside(page, signInDialog(page));
});

When("they ask for a code by email from the keyboard", async ({ page }) => {
  const dialog = signInDialog(page);
  await dialog.getByRole("button", { name: "Continue with email" }).click();
  const email = dialog.getByLabel("Email address");
  await expect(email, "the email screen did not focus its input").toBeFocused(WAIT);
  await email.pressSequentially(EMAIL);
  await page.keyboard.press("Enter");
  await dialog.getByText(`Enter the code sent to ${EMAIL}.`).waitFor();
});

When("they ask for a code by email", async ({ page }) => {
  const dialog = signInDialog(page);
  await dialog.getByRole("button", { name: "Continue with email" }).click();
  await dialog.getByLabel("Email address").fill(EMAIL);
  await dialog.getByRole("button", { name: "Send code" }).click();
});

When("they enter the wrong code", async ({ page }) => {
  const dialog = signInDialog(page);
  await dialog.getByLabel("Verification code").fill("000000");
  await dialog.getByRole("button", { name: "Sign in" }).click();
});

When("they enter the right code", async ({ page }) => {
  const dialog = signInDialog(page);
  await dialog.getByLabel("Verification code").fill(LOGIN_CODE);
  await dialog.getByRole("button", { name: "Sign in" }).click();
});

When("they sign in by email", async ({ page }) => {
  await connectByEmail(page);
});

Then("the wrong code is refused and they can enter the code again", async ({ page }) => {
  await page
    .getByRole("region", { name: "Notifications" })
    .getByText("Invalid code. Please try again.")
    .waitFor();
  expect(await signInDialog(page).getByLabel("Verification code").isVisible()).toBe(true);
});

Then("the refusal's toast is inside the sign-in dialog", async ({ page }) => {
  await toast(page).waitFor();
  expect(
    await toast(page).evaluate((node) =>
      Boolean(node.closest("[role=dialog][data-slot=dialog-content]")),
    ),
  ).toBe(true);
});

Then("the refusal's toast is under the widget's root", async ({ page }) => {
  expect(await toast(page).evaluate((node) => Boolean(node.closest(".fluent-root")))).toBe(true);
});

Then("they are signed in with a smart account", async ({ page }) => {
  await signedInBySmartAccount(page);
});

// Signatures.

When("the App asks for a message signature", async ({ page }) => {
  await page.getByRole("button", { name: "Sign message" }).click();
});

When("the App asks for a typed-data signature", async ({ page }) => {
  await page.getByRole("button", { name: "Sign typed data" }).click();
});

When("they refuse it with Cancel", async ({ page }) => {
  await review(page).getByRole("button", { name: "Cancel" }).click();
  await review(page).waitFor({ state: "hidden" });
});

Then(
  "the Review shows the message request in the widget's top layer, nothing settled yet",
  async ({ page }) => {
    const dialog = review(page);
    await dialog.waitFor();
    expect(await dialog.getByText("Fluent signature review").count()).toBe(1);
    expect(await dialog.getByRole("heading", { name: "Sign message" }).count()).toBe(1);
    expect(await dialog.getByText(FLUENT_ID_LABEL).count()).toBe(1);
    expect(await dialog.getByText(recordOf(page).origin).count()).toBe(1);
    expect(await dialog.getByRole("document", { name: "Message" }).textContent()).toBe(MESSAGE);
    expect(
      await dialog.evaluate((node) => Boolean(node.closest("dialog[data-fluent-top-layer]"))),
    ).toBe(true);
    expect(await topLayerOpen(page)).toBe(true);
    expect(await settled(page, "signMessage")).toEqual([]);
  },
);

When("they refuse it with Cancel, then with Close, then on the backdrop", async ({ page }) => {
  const dialog = review(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Sign message" }).click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Sign message" }).click();
  await dialog.waitFor();
  // The backdrop around the panel is a pointer shortcut for Cancel.
  await page.mouse.click(4, 4);
  await dialog.waitFor({ state: "hidden" });
});

Then(
  "the App's three message requests are refused and the top layer is closed",
  async ({ page }) => {
    const rejected = { name: "FluentReviewRejectedError", code: "signature_review_rejected" };
    await settles(page, "signMessage", 3);
    expect(await settled(page, "signMessage")).toEqual([
      { name: "signMessage:rejected", detail: rejected },
      { name: "signMessage:rejected", detail: rejected },
      { name: "signMessage:rejected", detail: rejected },
    ]);
    expect(await topLayerOpen(page)).toBe(false);
  },
);

When("they confirm a message request from the keyboard", async ({ page }) => {
  // Enter on the focused button is a trusted activation.
  await page.getByRole("button", { name: "Sign message" }).click();
  await review(page).getByRole("button", { name: "Confirm and sign" }).focus();
  await page.keyboard.press("Enter");
  await review(page).waitFor({ state: "hidden" });
});

When("they confirm another by double-clicking Confirm and sign", async ({ page }) => {
  // The second click finds no Review to confirm again.
  await page.getByRole("button", { name: "Sign message" }).click();
  await review(page).getByRole("button", { name: "Confirm and sign" }).dblclick();
  await review(page).waitFor({ state: "hidden" });
});

Then("the App's two confirmed message requests are signed", async ({ page }) => {
  await settles(page, "signMessage", 5, true);
  const confirmed = (await settled(page, "signMessage")).slice(3);
  expect(confirmed.map((entry) => entry.name)).toEqual([
    "signMessage:resolved",
    "signMessage:resolved",
  ]);
  for (const entry of confirmed) expect(String(entry.detail)).toMatch(/^0x[0-9a-f]+$/i);
});

Then("the Review shows the typed-data request, nothing settled yet", async ({ page }) => {
  const dialog = review(page);
  await dialog.waitFor();
  expect(await dialog.getByRole("heading", { name: "Sign typed data" }).count()).toBe(1);
  expect(await dialog.getByText("Order", { exact: true }).count()).toBe(1);
  expect(await settled(page, "signTypedData")).toEqual([]);
});

When("they confirm it", async ({ page }) => {
  await review(page).getByRole("button", { name: "Confirm and sign" }).click();
  await review(page).waitFor({ state: "hidden" });
});

Then("the typed-data request is signed and no message request settles again", async ({ page }) => {
  await settles(page, "signTypedData", 1);
  const typed = await settled(page, "signTypedData");
  expect(typed[0]?.name).toBe("signTypedData:resolved");
  // The typed-data request was asked and settled after the double click: a second
  // confirmation from it would have settled by now, so the five stand.
  expect((await settled(page, "signMessage")).length).toBe(5);
  expect(await topLayerOpen(page)).toBe(false);
});

Then("focus is on an element still in the page", async ({ page }) => {
  expect(
    await page.evaluate(() => document.activeElement?.isConnected ?? true),
    "focus was left on a removed element",
  ).toBe(true);
});

Then("the Review is labelled and sits in the widget's one top layer", async ({ page }) => {
  const dialog = review(page);
  await dialog.waitFor();
  expect(
    await dialog.evaluate((node) => ({
      label: node.getAttribute("aria-label"),
      labelledBy: node.getAttribute("aria-labelledby"),
      inTopLayer: Boolean(node.closest("dialog[data-fluent-top-layer]")),
      inRoot: Boolean(node.closest(".fluent-root")),
      portalRoots: document.querySelectorAll("[data-fluent-portal-root]").length,
      topLayers: document.querySelectorAll("dialog[data-fluent-top-layer]").length,
    })),
  ).toEqual({
    label: "Confirm Fluent signature",
    labelledBy: null,
    inTopLayer: true,
    inRoot: true,
    portalRoots: 1,
    topLayers: 1,
  });
});

Then(
  "no script, stylesheet or font came from a host the page did not already use",
  async ({ page }) => {
    // The bundled wallet modal reaches its own hosts, which the fake network aborts; nothing
    // else, and no script, stylesheet or font, leaves the page's origin.
    const record = recordOf(page);
    const foreign = record.requests
      .filter((request) => ["script", "stylesheet", "font"].includes(request.type))
      .map((request) => new URL(request.url).host)
      .filter((host) => !record.origin.endsWith(host));
    expect([...new Set(foreign)].filter((host) => host !== "fonts.reown.com")).toEqual([]);
  },
);

// The host's styles and the widget's fonts.

Then("the App's own styles are in place", async ({ page }) => {
  const before = await hostStyles(page);
  expect(before.root).toBe("10px");
  expect(before.button?.backgroundColor).toBe(MAGENTA);
  recordOf(page).hostBefore = before;
});

for (const text of [
  "the App's own styles are unchanged",
  "the App's document styles are unchanged",
]) {
  Then(text, async ({ page }) => {
    const before = recordOf(page).hostBefore;
    expect(before, "the App's styles were not read first").toBeDefined();
    expect(await hostStyles(page)).toEqual(before);
  });
}

Then("the widget draws its sign-in methods in its own font and colours", async ({ page }) => {
  const email = signInDialog(page).getByRole("button", { name: "Continue with email" });
  expect(await email.evaluate((node) => getComputedStyle(node).fontFamily)).toContain(
    "Fluent Inter",
  );
  expect(await email.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe(MAGENTA);
});

async function loadedFaces(page: Page) {
  return page.evaluate(async () =>
    (await document.fonts.load('16px "Fluent Inter"', "aā")).map((face) => face.status),
  );
}

function originPattern(page: Page) {
  return new RegExp(`^${recordOf(page).origin.replaceAll(".", "\\.")}/`);
}

Then("the widget's two font faces load from the App's origin", async ({ page }) => {
  expect(await loadedFaces(page)).toEqual(["loaded", "loaded"]);
  const origin = originPattern(page);
  const record = recordOf(page);
  // The widget's own faces; a wallet vendor's modal may fetch its fonts from its own host.
  const interRequests = record.requests.filter((request) => request.url.includes("inter-latin"));
  expect(interRequests.map((request) => request.type)).toEqual(["font", "font"]);
  for (const request of interRequests) expect(request.url, "font origin").toMatch(origin);
  expect(record.failures.filter((failure) => origin.test(failure.url))).toEqual([]);
});

Then("the widget's font faces load, each from the App's origin", async ({ page }) => {
  expect(await loadedFaces(page)).toEqual(["loaded", "loaded"]);
  const origin = originPattern(page);
  const interRequests = recordOf(page).requests.filter((request) =>
    request.url.includes("inter-latin"),
  );
  expect(interRequests.length).toBeGreaterThan(0);
  for (const request of interRequests) expect(request.url, "font origin").toMatch(origin);
});

// The account drawer and its nested overlays.

When("the person opens their account", async ({ page }) => {
  await page.getByRole("button", { name: "Open account" }).click();
});

Then("the account drawer is in the widget's layers, with focus inside it", async ({ page }) => {
  await drawer(page).waitFor();
  await focusInside(page, drawer(page));
  expect(await drawer(page).evaluate(layered)).toEqual({
    inRoot: true,
    inWidgetLayer: true,
    inDocument: true,
  });
});

When("they open the account menu", async ({ page }) => {
  await accountMenu(page).click();
});

Then("its Settings option is in the widget's layers over the drawer", async ({ page }) => {
  const settings = page.getByRole("option", { name: "Settings" });
  await settings.waitFor();
  expect(await settings.evaluate(layered)).toEqual({
    inRoot: true,
    inWidgetLayer: true,
    inDocument: true,
  });
});

Then("the account menu closes alone, giving focus back to it", async ({ page }) => {
  await page.getByRole("option", { name: "Settings" }).waitFor({ state: "hidden" });
  expect(await drawer(page).isVisible()).toBe(true);
  await expect(accountMenu(page), "focus did not return to the account menu").toBeFocused(WAIT);
});

When("they open Settings and its Gas token list", async ({ page }) => {
  await accountMenu(page).click();
  await page.getByRole("option", { name: "Settings" }).click();
  await expect(gasToken(page), "the Gas token control stayed disabled").toBeEnabled(WAIT);
  await gasToken(page).click();
});

Then("the Gas token list is in the widget's layers over the drawer", async ({ page }) => {
  const options = page.getByRole("listbox");
  await options.waitFor();
  expect(await options.evaluate(layered)).toEqual({
    inRoot: true,
    inWidgetLayer: true,
    inDocument: true,
  });
});

Then("the Gas token list closes alone, giving focus back to its control", async ({ page }) => {
  await page.getByRole("listbox").waitFor({ state: "hidden" });
  expect(await drawer(page).isVisible()).toBe(true);
  await expect(gasToken(page), "focus did not return to the Gas token control").toBeFocused(WAIT);
});

Then("the account drawer is closed", async ({ page }) => {
  await drawer(page).waitFor({ state: "hidden" });
});

Then("the account drawer is in the document", async ({ page }) => {
  await drawer(page).waitFor();
  expect(await drawer(page).evaluate((node) => node.getRootNode() === document)).toBe(true);
});

// An App inside its own shadow root.

Then("the App renders only inside its shadow root", async ({ page }) => {
  const before = await shadowHost(page);
  expect(before.button?.backgroundColor).toBe(MAGENTA);
  const record = recordOf(page);
  record.shadowBefore = before;
  record.hostBefore = await hostStyles(page);
  expect(
    await page.evaluate(() => document.getElementById("root")?.childElementCount),
    "the App rendered outside its shadow root",
  ).toBe(0);
});

Then(
  "the sign-in dialog is in the document, under the widget's root and in its own font",
  async ({ page }) => {
    const dialog = signInDialog(page);
    expect(
      await dialog.evaluate((node) => ({
        inDocument: node.getRootNode() === document,
        inRoot: Boolean(node.closest(".fluent-root")),
        views: node.querySelectorAll('[data-slot="connect-view"]').length,
        font: getComputedStyle(node).fontFamily.includes("Fluent Inter"),
      })),
    ).toEqual({ inDocument: true, inRoot: true, views: 1, font: true });
    expect(
      await dialog
        .getByRole("button", { name: "Continue with email" })
        .evaluate((node) => getComputedStyle(node).backgroundColor),
    ).not.toBe(MAGENTA);
  },
);

Then("focus returns into the shadow root's {string}", async ({ page }, control: string) => {
  await page.waitForFunction(
    (text) =>
      document.getElementById("shadow-host")?.shadowRoot?.activeElement?.textContent === text,
    control,
    WAIT,
  );
});

Then("the Review is in the document's top layer", async ({ page }) => {
  const dialog = review(page);
  await dialog.waitFor();
  expect(
    await dialog.evaluate((node) => ({
      inDocument: node.getRootNode() === document,
      inTopLayer: Boolean(node.closest("dialog[data-fluent-top-layer]")),
    })),
  ).toEqual({ inDocument: true, inTopLayer: true });
});

Then("the App's message request is refused once", async ({ page }) => {
  await settles(page, "signMessage", 1);
  expect((await settled(page, "signMessage"))[0]?.name).toBe("signMessage:rejected");
});

Then("the shadow root keeps its own styles and holds no widget root", async ({ page }) => {
  const before = recordOf(page).shadowBefore;
  expect(before, "the shadow root's styles were not read first").toBeDefined();
  const after = await shadowHost(page);
  expect(after.button).toEqual(before?.button);
  expect(after.widgetRoots).toBe(0);
});

// The reference appearance.

Then("the sign-in dialog is drawn to the {word} reference", async ({ page }, name: string) => {
  const viewport = VIEWPORTS[name];
  if (!viewport) throw new Error(`no reference viewport named ${name}`);
  const dialog = signInDialog(page);
  await layoutSettled(dialog);
  const facts = await dialog.evaluate((node) => {
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        : { x: Number.NaN, y: Number.NaN, width: Number.NaN, height: Number.NaN };
    };
    const byText = (text: string) =>
      [...node.querySelectorAll("*")].find(
        (element) => element.children.length === 0 && element.textContent === text,
      );
    const button = (text: string) =>
      [...node.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);
    const badge = byText("Recommended");
    const panel = badge?.parentElement;
    const ring = panel ? getComputedStyle(panel, "::before") : undefined;
    const methods = ["Continue with X", "Continue with Google", "Continue with email"].map(
      (text) => {
        const element = button(text);
        const style = element ? getComputedStyle(element) : undefined;
        const icon = element?.querySelector("svg");
        return {
          text,
          box: box(element),
          background: style?.backgroundColor,
          color: style?.color,
          // The icon leads the label: drawn, and wholly left of the button's centre.
          icon: icon
            ? box(icon).width > 0 &&
              box(icon).x + box(icon).width < box(element).x + box(element).width / 2
            : false,
          inPanel: Boolean(panel && element && panel.contains(element)),
        };
      },
    );
    const footer = [...node.querySelectorAll("p")].find((element) =>
      element.textContent?.startsWith("Gasless transactions"),
    );
    const consent = [...node.querySelectorAll("p")].find((element) =>
      element.textContent?.startsWith("By continuing"),
    );
    const consentStyle = consent ? getComputedStyle(consent) : undefined;
    // The reference face, from `widget-base.css` and the consent line's `text-[10px]`; never
    // read from the page, so a change to the line's type cannot move its own expectation.
    const referenceFont = '400 10px "Fluent Inter"';
    // The consent line's width on one line, laid out by the page itself: a hidden copy that may
    // not wrap, removed at once.
    const unwrapped = consent?.cloneNode(true) as HTMLElement | undefined;
    if (unwrapped && consent) {
      Object.assign(unwrapped.style, {
        position: "absolute",
        visibility: "hidden",
        whiteSpace: "nowrap",
        width: "max-content",
        margin: "0",
      });
      consent.after(unwrapped);
    }
    const consentUnwrapped = unwrapped?.getBoundingClientRect().width ?? Number.NaN;
    unwrapped?.remove();
    // The same text in the reference face, measured from the font's advances without the page.
    const context = document.createElement("canvas").getContext("2d");
    if (context) context.font = referenceFont;
    const consentAdvance = context?.measureText(consent?.textContent ?? "").width ?? Number.NaN;
    const wallet = button("Connect with other wallets");
    return {
      dialog: box(node),
      radius: getComputedStyle(node).borderTopLeftRadius,
      background: getComputedStyle(node).backgroundColor,
      font: getComputedStyle(node).fontFamily,
      title: box([...node.querySelectorAll("h2")].find((h) => h.textContent === "Sign in")),
      badges: [...node.querySelectorAll("*")].filter(
        (element) => element.children.length === 0 && element.textContent === "Recommended",
      ).length,
      badge: box(badge),
      panel: box(panel),
      ring: ring ? ring.maskImage || ring.getPropertyValue("-webkit-mask-image") : "none",
      methods,
      footer: box(footer),
      footerInPanel: Boolean(panel && footer && panel.contains(footer)),
      consent: {
        box: box(consent),
        type: consentStyle && {
          fontWeight: consentStyle.fontWeight,
          fontStyle: consentStyle.fontStyle,
          fontSize: consentStyle.fontSize,
          lineHeight: consentStyle.lineHeight,
          letterSpacing: consentStyle.letterSpacing,
          wordSpacing: consentStyle.wordSpacing,
          textTransform: consentStyle.textTransform,
          fontFeatureSettings: consentStyle.fontFeatureSettings,
          fontVariationSettings: consentStyle.fontVariationSettings,
        },
        family: consentStyle?.fontFamily,
        loaded:
          Boolean(consent) &&
          document.fonts.check(referenceFont, consent?.textContent ?? "") &&
          [...document.fonts].some(
            (face) =>
              face.family.replaceAll('"', "") === "Fluent Inter" && face.status === "loaded",
          ),
        unwrapped: consentUnwrapped,
        advance: consentAdvance,
      },
      links: ["Terms of Use", "Privacy Policy"].map((text) => {
        const link = [...node.querySelectorAll("a")].find((a) => a.textContent === text);
        return { text, inPanel: Boolean(panel && link && panel.contains(link)) };
      }),
      wallet: box(wallet),
      walletBackground: wallet ? getComputedStyle(wallet).backgroundColor : undefined,
    };
  });

  // The dialog: its width per viewport, centred, rounded and black.
  near(facts.dialog.width, viewport.dialog, "dialog width");
  near(facts.dialog.x, (viewport.width - viewport.dialog) / 2, "dialog left");
  expect(facts.dialog.y + facts.dialog.height).toBeLessThanOrEqual(viewport.height);
  expect(facts.radius).toBe("24px");
  expect(facts.background).toBe("oklch(0 0 0)");
  expect(facts.font).toContain("Fluent Inter");

  // The title sits above the panel; one Recommended badge astride the panel's top edge.
  expect(facts.title.height).toBeGreaterThan(0);
  expect(facts.title.y + facts.title.height).toBeLessThanOrEqual(facts.badge.y);
  expect(facts.badges).toBe(1);
  near(facts.badge.width, 104, "badge width");
  near(
    facts.badge.x + facts.badge.width / 2,
    facts.panel.x + facts.panel.width / 2,
    "badge centre",
  );
  near(facts.badge.y + facts.badge.height / 2, facts.panel.y, "badge across the top edge");
  near(facts.panel.x - facts.dialog.x, 26, "panel inset");
  near(facts.panel.width, viewport.dialog - 52, "panel width");
  // The consent line spans the panel in the reference type, on one line when its text fits and
  // balanced over two when not. On mobile the fit depends on the renderer: its text is within a
  // pixel of the panel's width, and renderers round glyph advances differently.
  expect(facts.consent.loaded, "the consent line's Inter is loaded").toBe(true);
  expect(facts.consent.family).toMatch(/^"Fluent Inter",/);
  expect(facts.consent.type).toEqual({
    fontWeight: "400",
    fontStyle: "normal",
    fontSize: "10px",
    lineHeight: "16px",
    letterSpacing: "normal",
    wordSpacing: "0px",
    textTransform: "none",
    fontFeatureSettings: "normal",
    fontVariationSettings: "normal",
  });
  near(facts.consent.box.width, facts.panel.width, "consent width");
  expect(
    Math.abs(facts.consent.unwrapped - facts.consent.advance),
    `consent line laid out ${facts.consent.unwrapped} against the reference face ${facts.consent.advance}`,
  ).toBeLessThanOrEqual(1);
  expect(facts.consent.unwrapped).toBeLessThanOrEqual(2 * facts.consent.box.width);
  const consentLines = facts.consent.unwrapped <= facts.consent.box.width ? 1 : 2;
  near(facts.consent.box.height, 16 * consentLines, "consent height");
  // 208px with the consent on one line, each further line 16px more.
  near(facts.panel.height, 192 + 16 * consentLines, "panel height");
  // The ring: the gradient border masked open behind the badge.
  expect(facts.ring).toContain("calc(50% - 60px)");
  expect(facts.ring).toContain("calc(50% + 60px)");

  // The methods: X emphasised in white, the others on the translucent button colour, each with
  // its icon on the left, stacked inside the panel.
  const [x, google, email] = facts.methods;
  expect(x?.background).toBe("rgb(255, 255, 255)");
  expect(x?.color).toBe("oklch(0.205 0 0)");
  for (const method of [google, email]) {
    expect(method?.background, method?.text).toBe(google?.background);
    expect(method?.background, method?.text).not.toBe(x?.background);
    expect(method?.color, method?.text).toBe("oklch(0.985 0 0)");
  }
  for (const [index, method] of facts.methods.entries()) {
    expect(method.inPanel, method.text).toBe(true);
    expect(method.icon, `${method.text} has its icon`).toBe(true);
    near(method.box.height, 40, `${method.text} height`);
    near(method.box.width, facts.panel.width - 40, `${method.text} width`);
    near(method.box.y, facts.panel.y + 20 + index * 48, `${method.text} top`);
  }
  // The footer and the legal links inside the panel, under the methods; the wallet row outside
  // it, under the panel, without a fill.
  expect(facts.footerInPanel).toBe(true);
  expect(facts.footer.y).toBeGreaterThanOrEqual((email?.box.y ?? 0) + 40);
  expect(facts.links).toEqual([
    { text: "Terms of Use", inPanel: true },
    { text: "Privacy Policy", inPanel: true },
  ]);
  expect(facts.wallet.y).toBeGreaterThanOrEqual(facts.panel.y + facts.panel.height);
  expect(facts.walletBackground).toBe("rgba(0, 0, 0, 0)");
});

When("they walk the sign-in dialog with Tab", async ({ page }) => {
  const order: string[] = [];
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""));
  }
  recordOf(page).tabOrder = order;
});

Then(
  "focus visits the methods, the links, the wallet row and Close, in that order",
  async ({ page }) => {
    expect(recordOf(page).tabOrder).toEqual([
      "Continue with X",
      "Continue with Google",
      "Continue with email",
      "Terms of Use",
      "Privacy Policy",
      "Connect with other wallets",
      "Close",
    ]);
  },
);

Then(
  "every control of the sign-in dialog is drawn by the Presentation package",
  async ({ page }) => {
    const dialog = signInDialog(page);
    expect(await dialog.locator('[data-slot="connect-view"]').count(), "the connect view").toBe(1);
    const slots = await dialog
      .locator('button:not([data-slot="dialog-close"])')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-slot")));
    expect(
      slots.filter((slot) => slot !== "button"),
      "controls not drawn by the package",
    ).toEqual([]);
  },
);

Then("the Review is drawn to the {word} reference", async ({ page }, name: string) => {
  const viewport = VIEWPORTS[name];
  if (!viewport) throw new Error(`no reference viewport named ${name}`);
  const dialog = review(page);
  await dialog.waitFor();
  await layoutSettled(dialog);
  const box = await dialog.boundingBox();
  expect(box, "the Review has no box").not.toBeNull();
  near(box?.width ?? Number.NaN, viewport.review, "Review width");
  near(box?.x ?? Number.NaN, (viewport.width - viewport.review) / 2, "Review left");
  expect((box?.y ?? Number.NaN) + (box?.height ?? Number.NaN)).toBeLessThanOrEqual(viewport.height);
});
