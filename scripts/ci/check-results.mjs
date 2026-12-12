// The protected check (24) must fail when any parallel required job fails or is skipped.
const checks = [
  "LINT_RESULT",
  "NODE22_RESULT",
  "NODE_RESULT",
  "STORIES_RESULT",
  "SESSION_KEYS_RESULT",
  "CONNECT_UI_RESULT",
  "E2E_RESULT",
  "PACKAGE_RESULT",
];

for (const name of checks) {
  const result = process.env[name];
  console.log(`${name}: ${result ?? "missing"}`);
  if (result !== "success") process.exitCode = 1;
}
