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
      // The widget's source reads wagmi's context and the stories provide it, so both load the
      // copy `packages/connect` installs: pnpm keeps one copy per set of peers, and this app's
      // set is not that package's.
      wagmi: source("connect/node_modules/wagmi"),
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
      // Directory aliases for the widget's product components and the types their props take.
      "@fluent.xyz/connect/internal/components": source("connect/src/components"),
      "@fluent.xyz/connect/internal/bridge": source("connect/src/bridge"),
      "@fluent.xyz/connect/internal/widget": source("connect/src/widget"),
      "@fluent.xyz/connect/internal/core": source("connect/src/core"),
      "@fluent.xyz/connect/internal/hooks": source("connect/src/hooks"),
      "@fluent.xyz/connect/internal/utils": source("connect/src/utils"),
      "@fluent.xyz/connect-sdk": source("connect-sdk/src/index.ts"),
      "@fluent.xyz/registry": source("registry/src/index.ts"),
    },
  },
});
