import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config";

/*
 * The stories as browser tests, run by the `test:stories` script: each story renders in headless
 * Chromium with the project annotations of `.storybook/preview.tsx`, runs its `play` function and
 * the Accessibility addon's axe-core check. The `test` script keeps `vitest.config.ts`, a jsdom
 * run that starts no browser.
 */
export default mergeConfig(
  viteConfig,
  defineConfig({
    plugins: [
      storybookTest({ configDir: fileURLToPath(new URL("./.storybook", import.meta.url)) }),
    ],
    test: {
      name: "storybook",
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: "chromium" }],
      },
      coverage: {
        provider: "v8",
        // The primitives live outside this app, in `packages/connect`.
        allowExternal: true,
        include: [
          fileURLToPath(new URL("./src/**", import.meta.url)),
          fileURLToPath(new URL("../../packages/connect/src/components/ui/**", import.meta.url)),
        ],
        // `json-summary` writes `coverage/coverage-summary.json`, the file CI and the README name.
        reporter: ["text-summary", "json-summary", "html"],
      },
    },
  }),
);
