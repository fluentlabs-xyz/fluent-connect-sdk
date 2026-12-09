/**
 * What the consumer fixture (`test/consumer`) renders and where it lives, for the browser test:
 * its paths, and the UI copy its scenarios pass to the package's components.
 */
import { join } from "node:path";

import { PACKAGE_ROOT, TARBALL_NAME } from "../harness.ts";

/** The committed consumer App, copied out of the repository before every run. */
export const CONSUMER_FIXTURE = join(PACKAGE_ROOT, "test", "consumer");

/** Where the fixture's `package.json` expects the tarball, relative to the consumer. */
export const VENDORED_TARBALL = join("vendor", TARBALL_NAME);

/** The Auth methods the connect scenario offers, in order; passkey is disabled. */
export const METHODS = ["Continue with Google", "Continue with X", "Continue with passkey"];

export const CONNECT = {
  emailLabel: "Email address",
  status: "Choose how to continue",
  pendingStatus: "Waiting for Google",
  error: "Login failed. Try again.",
  child: "Connect with other wallets",
};

export const REVIEW = {
  title: "Allow this app",
  eyebrow: "Session key",
  confirmLabel: "Allow",
  defaultTitle: "Sign this message",
  defaultConfirmLabel: "Confirm and sign",
  account: "0x1234...5678",
  body: "Review body: two calls to the vault",
  footnote: "You can revoke it in settings.",
};

export const FIELD = {
  label: "Recovery email",
  error: "Enter a valid email",
};

/** The bundle module ids' owning package: the last `node_modules/<name>` segment of a path. */
export function packageOfModule(id: string): string | undefined {
  const parts = id.split("/node_modules/");
  if (parts.length < 2) return undefined;
  const rest = parts[parts.length - 1] ?? "";
  const segments = rest.split("/");
  return rest.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
}
