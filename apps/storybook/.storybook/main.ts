import type { StorybookConfig } from "@storybook/react-vite";

/** The Storybook of the widget's components; Vite reads `../vite.config.ts` for its aliases. */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  addons: [
    // Serves the MCP server at `/mcp` while the dev server runs.
    "@storybook/addon-mcp",
    // The Accessibility panel: axe-core over the open story in the browser.
    "@storybook/addon-a11y",
    // Docs blocks and argTypes inference; no story carries `autodocs`, so the index has no Docs page.
    "@storybook/addon-docs",
    // Runs each story as a Vitest test in headless Chromium: `vitest.stories.config.ts`.
    "@storybook/addon-vitest",
  ],
  framework: "@storybook/react-vite",
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false, menuOnboardingChecklist: false },
};

export default config;
