import type { Page } from "@playwright/test";
import { Given, Then, When, expect, openDrawer } from "../fixtures";

const sendForm = (page: Page) => page.getByLabel("Send tokens");

Given("the Send form is open", async ({ page }) => {
  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: "Send", exact: true }).click();
  await expect(sendForm(page)).toBeVisible();
});

When("they enter the recipient {string}", async ({ page }, recipient: string) => {
  await sendForm(page).getByLabel("Recipient address").fill(recipient);
});

When("they enter the amount {string}", async ({ page }, amount: string) => {
  await sendForm(page).getByLabel("Amount of ETH to send").fill(amount);
});

Then("the Send form says {string}", async ({ page }, message: string) => {
  await expect(sendForm(page).getByText(message)).toBeVisible();
});

Then("the {string} button is disabled", async ({ page }, name: string) => {
  await expect(sendForm(page).getByRole("button", { name })).toBeDisabled();
});

Then("the {string} button is enabled", async ({ page }, name: string) => {
  await expect(sendForm(page).getByRole("button", { name })).toBeEnabled();
});
