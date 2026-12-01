import { fileURLToPath, URL } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    // The setup file below lives outside this app, and which outside paths Vite serves by default
    // depends on the directory Vitest starts in; the repository root covers every start.
    server: { fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] } },
    test: {
      include: ["test/**/*.test.ts"],
      // The browser APIs jsdom lacks and the widget's components call, as the package's own
      // tests stub them.
      setupFiles: [
        fileURLToPath(new URL("../../packages/connect/test/jsdomPolyfills.ts", import.meta.url)),
      ],
    },
  }),
);
