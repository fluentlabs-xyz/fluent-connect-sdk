import type { DataTable } from "playwright-bdd";
import { FLUENT_ID_LABEL, Then, When, drawerOf, expect, openDrawer } from "../fixtures";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

When("they open the account drawer", async ({ page }) => {
  await openDrawer(page);
});

When("they open {string} from the account drawer", async ({ page }, action: string) => {
  const drawer = await openDrawer(page);
  await drawer.getByRole("button", { name: action, exact: true }).click();
});

When("they go back", async ({ page }) => {
  await drawerOf(page).getByRole("button", { name: "Back" }).click();
});

Then("the token balances are:", async ({ page }, table: DataTable) => {
  const balances = drawerOf(page).getByLabel("Token balances");
  for (const { token, usd, balance } of table.hashes()) {
    // No `$` between the symbol and the figures, so they are this token's row and not a later one.
    const row = new RegExp(
      `${escapeRegExp(token)}[^$]*${escapeRegExp(usd)}\\s+${escapeRegExp(balance)}(?![\\d.,])`,
    );
    // biome-ignore lint/performance/useDomNodeTextContent: textContent runs a row's cells together, and the pattern tells the figures apart by the space between them
    await expect.poll(() => balances.innerText(), `the ${token} row`).toMatch(row);
  }
});

Then("a Deposit of ETH can be entered", async ({ page }) => {
  await expect(drawerOf(page).getByLabel("Amount to deposit in ETH")).toBeVisible();
});

Then("the Deposit goes to their Fluent ID", async ({ page }) => {
  const drawer = drawerOf(page);
  await expect(drawer.getByText("Deposit to")).toBeVisible();
  await expect(drawer.getByRole("link", { name: FLUENT_ID_LABEL })).toBeVisible();
});

Then("they are asked to connect a wallet", async ({ page }) => {
  await expect(drawerOf(page).getByRole("button", { name: "Connect a wallet" })).toBeVisible();
});

Then("the account drawer offers {string}", async ({ page }, action: string) => {
  await expect(drawerOf(page).getByRole("button", { name: action, exact: true })).toBeVisible();
});
