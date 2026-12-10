import { expect, type Page } from "@playwright/test";
import { createBdd, test as base } from "playwright-bdd";
import { FakeNetwork } from "./fakeNetwork";

export const EMAIL = "e2e@fluent.test";
/** The code `apps/e2e-harness/src/fakePrivy.tsx` accepts. */
export const LOGIN_CODE = "123456";
/** `SMART_ACCOUNT` of `fakeNetwork.ts`, as the widget shortens it. */
export const FLUENT_ID_LABEL = "0x092A...334A";

type Fixtures = {
  /** Installed before the scenario's first step, whether or not a step asks for it. */
  network: FakeNetwork;
};

export const test = base.extend<Fixtures>({
  network: [
    async ({ page }, use) => {
      const network = new FakeNetwork(page);
      await network.install();
      await use(network);
      expect(network.unhandled, "requests to hosts the test does not fake").toEqual([]);
    },
    { auto: true },
  ],
});

export const { Given, When, Then } = createBdd(test);

/** Found by its slot: a sub-page such as Send renames the dialog after its own title. */
export function drawerOf(page: Page) {
  return page.locator("[data-slot=drawer-popup]");
}

/** Found by its slot: the sign-in dialog's accessible name follows its step. */
export function signInDialogOf(page: Page) {
  return page.locator("[role=dialog][data-slot=dialog-content]");
}

/** Opens the drawer from the connect button, signed in. */
export async function openDrawer(page: Page) {
  await page.getByRole("button", { name: FLUENT_ID_LABEL }).click();
  const drawer = drawerOf(page);
  await expect(drawer).toBeVisible();
  return drawer;
}

/** Opens the drawer and picks `option` from its account menu. */
export async function chooseFromAccountMenu(page: Page, option: string) {
  const drawer = await openDrawer(page);
  await drawer.getByRole("combobox", { name: "Account actions" }).click();
  await page.getByRole("option", { name: option }).click();
  return drawer;
}

export { expect };
