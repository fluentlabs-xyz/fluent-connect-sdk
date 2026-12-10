import type { Page } from "@playwright/test";
import {
  EMAIL,
  FLUENT_ID_LABEL,
  Given,
  LOGIN_CODE,
  Then,
  When,
  chooseFromAccountMenu,
  expect,
  signInDialogOf,
} from "../fixtures";

Given("the person is signed out", async ({ page }) => {
  await page.goto("/");
});

// A step and not a fixture: a fixture would load the page before an earlier Given has changed
// what the fake network answers.
Given("the person is signed in", async ({ page }) => {
  await page.goto(`/?signedInAs=${encodeURIComponent(EMAIL)}`);
  await expect(page.getByRole("button", { name: FLUENT_ID_LABEL })).toBeVisible();
});

When("they ask for a code at their email address", async ({ page }) => {
  await page.getByRole("button", { name: "Connect Wallet" }).click();
  const dialog = signInDialogOf(page);
  await dialog.getByRole("button", { name: "Continue with email" }).click();
  await dialog.getByLabel("Email address").fill(EMAIL);
  await dialog.getByRole("button", { name: "Send code" }).click();
  await expect(dialog.getByText(`Enter the code sent to ${EMAIL}.`)).toBeVisible();
});

async function enterCode(page: Page, code: string) {
  const dialog = signInDialogOf(page);
  await dialog.getByLabel("Verification code").fill(code);
  await dialog.getByRole("button", { name: "Sign in" }).click();
}

When("they enter the code they were sent", async ({ page }) => {
  await enterCode(page, LOGIN_CODE);
});

When("they enter the code {string}", async ({ page }, code: string) => {
  await enterCode(page, code);
});

When("they choose {string} from the account menu", async ({ page }, option: string) => {
  await chooseFromAccountMenu(page, option);
});

Then("the connect button shows their Fluent ID", async ({ page }) => {
  await expect(page.getByRole("button", { name: FLUENT_ID_LABEL })).toBeVisible();
});

Then("the connect button offers to connect", async ({ page }) => {
  await expect(page.getByRole("button", { name: "Connect Wallet" })).toBeVisible();
});

Then("the sign-in dialog is closed", async ({ page }) => {
  await expect(signInDialogOf(page)).toBeHidden();
});

Then("the sign-in dialog still asks for the code", async ({ page }) => {
  await expect(signInDialogOf(page).getByLabel("Verification code")).toBeVisible();
});

Then("they are notified {string}", async ({ page }, message: string) => {
  const notifications = page.getByRole("region", { name: "Notifications" });
  await expect(notifications.getByText(message)).toBeVisible();
});

// A Fluent ID that never asked for an Auth token holds no refresh credential to revoke.
Then("the service is not asked to revoke an Auth token", async ({ network }) => {
  expect(network.callsTo("POST", "/auth/revoke")).toEqual([]);
});
