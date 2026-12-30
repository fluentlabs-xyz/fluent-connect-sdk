import { defineConfig } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

// The published-SDK scenarios: projects that install `@fluent.xyz/connect` from npm, installed and
// built once by the global setup, each scenario starting the servers it needs on free ports. So
// this run shares no port with `playwright.config.ts`. `bddgen` writes their specs outside
// `.features-gen/`, where that config would collect them too.
const testDir = defineBddConfig({
  features: "e2e/features/published/*.feature",
  steps: ["e2e/steps/published/*.steps.ts"],
  outputDir: ".cache/features-gen-published",
});

export default defineConfig({
  testDir,
  // Installing and building the projects take minutes, once for the whole run.
  globalSetup: "../../packages/connect/test/publishedSdkHarness.ts",
  // The scenarios share one copy of the projects, the starter's Vite config among them.
  workers: 1,
  timeout: 120_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never", outputFolder: "playwright-report/published" }]]
    : "list",
  outputDir: "test-results/published",
  use: {
    browserName: "chromium",
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
