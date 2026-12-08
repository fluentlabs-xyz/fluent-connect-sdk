// Builds the Recovery tool into `src/recovery/tool.generated.ts`: one module whose default
// export is the whole HTML page, with the script of `src/recovery/main.ts` and the widget's Latin
// Inter inside it. The widget imports that module only when a person asks for the tool, so the
// page is in the package a builder installed and comes from no host. The file is not committed:
// `prepare` writes it on every install, for the demos that read `src` with no `dist`, and
// `build:js` writes it again before tsup.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "tsup";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path));

const outDir = mkdtempSync(join(tmpdir(), "fluent-recovery-tool-"));
let script;
try {
  await build({
    config: false,
    entry: { recovery: join(root, "src/recovery/main.ts") },
    outDir,
    format: ["iife"],
    platform: "browser",
    target: "es2022",
    minify: true,
    // The saved page runs from disk with no module to load: viem goes inside it.
    noExternal: [/.*/],
    dts: false,
    sourcemap: false,
    clean: false,
    silent: true,
  });
  script = readFileSync(join(outDir, "recovery.global.js"), "utf8");
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

const font = read("src/styles/fonts/inter-latin-wght-normal.woff2").toString("base64");
const html = read("src/recovery/template.html")
  .toString("utf8")
  // A function as the replacement: `$` in the script or the font is not a pattern.
  .replace(
    "/* RECOVERY_FONT */",
    () =>
      `@font-face { font-family: "Fluent Inter"; font-weight: 100 900; font-display: swap; src: url(data:font/woff2;base64,${font}) format("woff2-variations"); }`,
  )
  .replace("/* RECOVERY_SCRIPT */", () => script.replace(/<\/script/gi, "<\\/script"));

if (html.includes("RECOVERY_FONT") || html.includes("/* RECOVERY_SCRIPT */")) {
  throw new Error("The Recovery tool template lost a placeholder");
}

writeFileSync(
  join(root, "src/recovery/tool.generated.ts"),
  `/** The Recovery tool: one self-contained HTML page. */\nexport default ${JSON.stringify(html)};\n`,
);
