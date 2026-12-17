import { defineWorkspace } from "vitest/config";

export default defineWorkspace([
  "packages/connect",
  "packages/connect-sdk",
  "packages/registry",
  "apps/sponsorship-demo",
  "apps/chess",
  "apps/paymaster-transfer",
  "apps/auth-demo",
]);
