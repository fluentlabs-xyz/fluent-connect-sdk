import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * Puts a wrapper between the widget and its own `core/sessionGrantManifest`: every export is the
 * real one, and `isSessionGrantReadyForChain` gets the table of `src/sessionTrustFixture.ts` as its
 * third argument. Only this page is built with it: the SDK has no setting for another table.
 */
function sessionTrustFixture(): Plugin {
  const wrapper = "\0session-trust-fixture";
  const real = fileURLToPath(
    new URL("../../packages/connect/src/core/sessionGrantManifest.ts", import.meta.url),
  );
  const fixture = fileURLToPath(new URL("./src/sessionTrustFixture.ts", import.meta.url));
  return {
    name: "session-trust-fixture",
    enforce: "pre",
    resolveId: (source) => (source.endsWith("/sessionGrantManifest") ? wrapper : null),
    load: (id) =>
      id === wrapper
        ? `import { isSessionGrantReadyForChain as isReady } from ${JSON.stringify(real)};
import { trustTable } from ${JSON.stringify(fixture)};
export * from ${JSON.stringify(real)};
export const isSessionGrantReadyForChain = (grant, metadata) =>
  isReady(grant, metadata, trustTable);`
        : null,
  };
}

/*
 * Packages resolve to their source, as in the other demos, and the stylesheet to the
 * built `dist/fluent-connect.css`, the file integrators install: build
 * `@fluent.xyz/connect` first. The port is free to choose: nothing here reaches
 * Privy, so the 5173 origin allow-list never applies.
 */
export default defineConfig({
  plugins: [sessionTrustFixture(), react()],
  resolve: {
    dedupe: ["@privy-io/react-auth"],
    alias: {
      "@fluent.xyz/connect-sdk": fileURLToPath(
        new URL("../../packages/connect-sdk/src/index.ts", import.meta.url),
      ),
      "@fluent.xyz/connect/styles.css": fileURLToPath(
        new URL("../../packages/connect/dist/fluent-connect.css", import.meta.url),
      ),
      "@fluent.xyz/connect": fileURLToPath(
        new URL("../../packages/connect/src/index.ts", import.meta.url),
      ),
      "@fluent.xyz/registry": fileURLToPath(
        new URL("../../packages/registry/src/index.ts", import.meta.url),
      ),
    },
  },
  server: { port: 5190, strictPort: true },
  preview: { port: 5190, strictPort: true },
});
