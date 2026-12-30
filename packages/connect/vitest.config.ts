import { configDefaults, defineConfig } from "vitest/config";

/**
 * The tests of the `Buffer` polyfill (`src/polyfills/buffer.test.ts`) delete
 * `globalThis.Buffer` and then import the SDK, and two Vitest defaults stand in the way of that;
 * both options below exist for those tests, and every other test passes with or without them.
 */
export default defineConfig({
  test: {
    /**
     * The default `forks` pool cannot run with `Buffer` deleted: it fetches every module its
     * workers load over an IPC channel whose `v8.deserialize` reads the `Buffer` global, so the
     * import under test never returns, and its error serializer dies on `val instanceof Buffer`
     * when a stand-in sits in the global's place. The `threads` pool talks to its workers over a
     * `MessagePort` and leaves the global alone.
     */
    pool: "threads",
    // The session key browser scenarios run in real Chromium through their own runner
    // (`test/browser/sessionKeys.runner.mjs`); they are not Vitest files.
    // The published-SDK projects carry their own tests, which their own install runs
    // (`test/publishedSdkHarness.ts`).
    exclude: [...configDefaults.exclude, "test/browser/**", "test/fixtures/published-sdk/**"],
    setupFiles: ["./test/jsdomPolyfills.ts"],
    server: {
      deps: {
        /**
         * `@swapper-finance/deposit-sdk@0.2.14` is an ESM package whose files import each other
         * without file extensions (`export { SwapperIframe } from "./SwapperIframe"`), which
         * Node's ESM resolver rejects. Vitest externalizes dependencies to Node by default, so
         * importing `src/index.ts` failed on that specifier: its `FluentWidget` renders
         * `FluentWidgetContent`, whose wallet menu imports the package through
         * `components/WalletMenuActionCard.tsx`. Inlining hands the package to Vite, which
         * resolves it the way every consumer's bundler does.
         */
        inline: ["@swapper-finance/deposit-sdk"],
      },
    },
  },
});
