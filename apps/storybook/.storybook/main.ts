import type { StorybookConfig } from "@storybook/react-vite";

/** The Storybook of the widget's components; Vite reads `../vite.config.ts` for its aliases. */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  // Serves the MCP server at `/mcp` while the dev server runs.
  addons: ["@storybook/addon-mcp"],
  framework: "@storybook/react-vite",
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false, menuOnboardingChecklist: false },
};

export default config;
