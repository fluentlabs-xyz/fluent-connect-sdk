import type { StorybookConfig } from "@storybook/react-vite";

/** The Storybook of the widget's components; Vite reads `../vite.config.ts` for its aliases. */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  framework: "@storybook/react-vite",
  core: { disableTelemetry: true },
};

export default config;
