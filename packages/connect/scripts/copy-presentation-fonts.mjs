// Copies the Presentation package's fonts beside the SDK's built stylesheet. `globals.css` inlines
// `@fluent.xyz/connect-ui/styles.css`, whose `@font-face` rules load `url(./fonts/...)`, and the
// Tailwind CLI does not rewrite those URLs, so they resolve against `dist/fluent-connect.css`:
// the files must sit in `dist/fonts`. They are taken from the directory beside the package's
// built stylesheet, the one its own URLs point at, never from its source.
import { cpSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const stylesheet = require.resolve("@fluent.xyz/connect-ui/styles.css");
const fonts = join(dirname(stylesheet), "fonts");
if (!existsSync(fonts)) {
  throw new Error(`${fonts} is missing: build @fluent.xyz/connect-ui before the SDK's stylesheet`);
}
cpSync(fonts, fileURLToPath(new URL("../dist/fonts", import.meta.url)), { recursive: true });
