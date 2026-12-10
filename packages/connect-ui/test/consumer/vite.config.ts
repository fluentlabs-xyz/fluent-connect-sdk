import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Writes `dist/bundle-modules.json`, every module the production build read, so the harness can
 * check the bundle's inputs rather than its minified text.
 */
function bundleModules(): Plugin {
  return {
    name: "connect-ui-consumer-bundle-modules",
    apply: "build",
    generateBundle() {
      const ids = [...this.getModuleIds()].filter((id) => !id.startsWith("\0")).sort();
      this.emitFile({
        type: "asset",
        fileName: "bundle-modules.json",
        source: `${JSON.stringify(ids, null, 2)}\n`,
      });
    },
  };
}

// No resolve.alias: the package comes from the installed tarball only.
export default defineConfig({
  plugins: [react(), bundleModules()],
  build: {
    // Fonts and images stay files, so the browser test sees each one load from this origin.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
