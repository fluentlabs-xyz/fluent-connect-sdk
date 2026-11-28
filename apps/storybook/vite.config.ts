import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const source = (path: string) => fileURLToPath(new URL(`../../packages/${path}`, import.meta.url));

/*
 * Stories render the widget's components from source. The `internal/*` names are this app's
 * aliases into `packages/connect/src`, not exports of the package, as in `apps/widget-preview`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@fluent.xyz/connect/styles.css": source("connect/src/styles/globals.css"),
      // Overlays need the widget's portal root: without it base-ui portals outside the
      // widget's style scope.
      "@fluent.xyz/connect/internal/portalContainer": source(
        "connect/src/widget/portalContainer.tsx",
      ),
      "@fluent.xyz/connect/internal/widgetNetworkContext": source(
        "connect/src/widget/widgetNetworkContext.tsx",
      ),
      // Directory alias: resolves any `internal/ui/<component>` import.
      "@fluent.xyz/connect/internal/ui": source("connect/src/components/ui"),
      "@fluent.xyz/connect-sdk": source("connect-sdk/src/index.ts"),
      "@fluent.xyz/registry": source("registry/src/index.ts"),
    },
  },
});
