import type { Page } from "@playwright/test";
import { Given, Then, When, chooseFromAccountMenu, drawerOf, expect } from "../fixtures";

const quickSign = (page: Page) => drawerOf(page).getByRole("switch");
const gasToken = (page: Page) => drawerOf(page).locator("#gas-payment");

Given("User settings that have Quick sign off", async ({ network }) => {
  network.settings.quick_sign = false;
});

Given("Settings is open", async ({ page }) => {
  await chooseFromAccountMenu(page, "Settings");
});

When("they open Settings", async ({ page }) => {
  await chooseFromAccountMenu(page, "Settings");
});

When("they turn Quick sign off", async ({ page }) => {
  // The switch is disabled until User settings have loaded.
  await expect(quickSign(page)).toBeEnabled();
  await expect(quickSign(page)).toBeChecked();
  await quickSign(page).click();
});

When("they choose {string} as the Gas token", async ({ page }, symbol: string) => {
  await expect(gasToken(page)).toBeEnabled();
  await gasToken(page).click();
  await page.getByRole("option", { name: new RegExp(symbol) }).click();
});

Then("Quick sign is off", async ({ page }) => {
  await expect(quickSign(page)).not.toBeChecked();
});

Then("the Gas token shown is {string}", async ({ page }, symbol: string) => {
  await expect(gasToken(page)).toContainText(symbol);
});

Then("the one change saved to User settings is:", async ({ network }, change: string) => {
  await expect
    .poll(() => network.callsTo("PATCH", "/me/settings").map((call) => call.body))
    .toEqual([JSON.parse(change)]);
});
