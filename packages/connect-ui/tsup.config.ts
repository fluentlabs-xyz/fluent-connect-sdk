import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: false,
  // The brand image ships inside the JavaScript, so the package has no asset a bundler must copy.
  loader: { ".svg": "dataurl" },
});
