import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

const PORT = 5190;

// `bddgen` writes one Playwright spec per feature file into the directory this returns.
const testDir = defineBddConfig({
  features: "e2e/features/*.feature",
  steps: ["e2e/fixtures.ts", "e2e/steps/*.steps.ts"],
});

export default defineConfig({
  testDir,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // CI serves the production build `turbo run test:e2e` made first; locally the dev server
    // keeps a second run fast.
    command: process.env.CI ? "pnpm preview" : "pnpm dev",
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
