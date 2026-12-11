import { defineConfig } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

// The installed-SDK scenarios: an external App on the packed SDK, served by the global setup on a
// free port, so this run starts no dev server and shares no port with `playwright.config.ts`.
// `bddgen` writes their specs outside `.features-gen/`, where that config would collect them too.
const testDir = defineBddConfig({
  features: "e2e/features/presentation/*.feature",
  steps: ["e2e/fixtures.ts", "e2e/steps/presentation/*.steps.ts"],
  outputDir: ".cache/features-gen-presentation",
});

export default defineConfig({
  testDir,
  // Staging, packing, installing and building the App take minutes, once for the whole run.
  globalSetup: "../../packages/connect/test/presentationArtifactHarness.ts",
  timeout: 90_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never", outputFolder: "playwright-report/presentation" }]]
    : "list",
  outputDir: "test-results/presentation",
  use: {
    browserName: "chromium",
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
