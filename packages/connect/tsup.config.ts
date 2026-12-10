import { defineConfig, type Options } from "tsup";
import { fileURLToPath } from "node:url";

const connectSdkEntry = fileURLToPath(new URL("../connect-sdk/src/index.ts", import.meta.url));
const registryEntry = fileURLToPath(new URL("../registry/src/index.ts", import.meta.url));

const external = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "@privy-io/react-auth",
  "@zerodev/sdk",
  "@zerodev/ecdsa-validator",
  "@zerodev/permissions",
  "@zerodev/permissions/policies",
  "@reown/appkit",
  "@reown/appkit-adapter-wagmi",
  "@swapper-finance/deposit-sdk",
  "@tanstack/react-query",
  "wagmi",
  "viem",
  "radix-ui",
  "@base-ui/react",
  "lucide-react",
  "posthog-js",
];

/** The source specifier of the Buffer polyfill, and the dist file it must point at. */
const POLYFILL_SPECIFIER = /^\.\/polyfills\/buffer$/;
const POLYFILL_DIST_SPECIFIER = "./polyfills/buffer.js";

/**
 * Keeps `src/polyfills/buffer.ts` a separate dist file that `dist/index.js` imports for its
 * side effect, instead of inlining its code into the entry bundle.
 *
 * Inlined, the top-level `globalThis.Buffer` assignment sits inside a bundle the package
 * declares side-effect-free, and a consumer's production tree-shaking is free to drop it —
 * which is the bug the polyfill exists to fix: a host app with no `Buffer` polyfill of its own
 * cannot sign with a Privy embedded wallet. Marking the import external keeps
 * it a live `import "./polyfills/buffer.js"` in the output; the second entry below builds
 * the file it resolves to, and `sideEffects` in `package.json` protects that file.
 */
const livePolyfillImport: NonNullable<Options["esbuildPlugins"]>[number] = {
  name: "fluent-live-polyfill-import",
  setup(build) {
    build.onResolve({ filter: POLYFILL_SPECIFIER }, () => ({
      path: POLYFILL_DIST_SPECIFIER,
      external: true,
    }));
  },
};

/** The source specifier of the Recovery tool's page, and the dist file it must point at. */
const RECOVERY_TOOL_SPECIFIER = /\/recovery\/tool\.generated$/;
const RECOVERY_TOOL_DIST_SPECIFIER = "./recovery/tool.generated.js";

/**
 * Keeps the Recovery tool's page a separate dist file behind a live `import()`: with
 * `splitting` off, esbuild would inline its 380 KB into both entries, and every App would load a
 * page a person asks for once. The fourth entry below builds the file the import resolves to.
 */
const lazyRecoveryToolImport: NonNullable<Options["esbuildPlugins"]>[number] = {
  name: "fluent-lazy-recovery-tool-import",
  setup(build) {
    build.onResolve({ filter: RECOVERY_TOOL_SPECIFIER }, (args) =>
      // The entry itself resolves normally; only the import of it stays live.
      args.kind === "entry-point"
        ? undefined
        : { path: RECOVERY_TOOL_DIST_SPECIFIER, external: true },
    );
  },
};

const isWatch = process.env.npm_lifecycle_event === "dev" || process.argv.includes("--watch");

export default defineConfig({
  // Two entries and no shared chunk: `dist/internal.js` carries its own copy of what it shares
  // with `dist/index.js` (ADR 0008). Nothing the Internal entry reaches keeps mutable module
  // state, so the copies cannot disagree, and the polyfill import stays the first statement of
  // `dist/index.js`.
  entry: [
    "src/index.ts",
    "src/internal.ts",
    "src/polyfills/buffer.ts",
    "src/recovery/tool.generated.ts",
  ],
  format: ["esm"],
  // Marks the public entries as client modules for React Server Components. A script
  // rather than tsup's `banner`: the tree-shaking pass below re-emits every chunk through
  // Rollup, which strips module-level directives — see the script's header.
  onSuccess: "node ./scripts/add-use-client.mjs",
  dts: !isWatch,
  clean: !isWatch,
  sourcemap: true,
  treeshake: true,
  splitting: false,
  external,
  // The Presentation package is bundled from its built entry, resolved by name: the published
  // tarball declares it as a devDependency only, so an App installs no second copy (ADR 0012).
  noExternal: ["@fluent.xyz/connect-sdk", "@fluent.xyz/registry", "@fluent.xyz/connect-ui"],
  esbuildPlugins: [livePolyfillImport, lazyRecoveryToolImport],
  esbuildOptions(options) {
    options.alias = {
      ...(options.alias ?? {}),
      "@fluent.xyz/connect-sdk": connectSdkEntry,
      "@fluent.xyz/registry": registryEntry,
    };
    options.loader = {
      ...(options.loader ?? {}),
      ".svg": "dataurl",
      ".png": "dataurl",
    };
  },
});
