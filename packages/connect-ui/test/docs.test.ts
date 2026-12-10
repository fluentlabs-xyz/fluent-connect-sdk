/**
 * What the repository writes about `@fluent.xyz/connect-ui`: the guide `docs/connect-ui.md`, the
 * package README, its ADRs and the contributor and release documents that name the second
 * published package, including how the SDK widget consumes it from the same repository while an
 * external consumer pins its tarball. Each case reads the files as text.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { isFile, PACKAGE_NAME, PACKAGE_ROOT, REPO_ROOT, VALUE_EXPORTS } from "./harness.ts";

const GUIDE = "docs/connect-ui.md";
const ADR = "docs/adr/0010-the-wallet-presentation-package-is-independent.md";
const ADOPTION_ADR = "docs/adr/0012-the-sdk-widget-consumes-the-presentation-package.md";

/** The guide's `##` sections, by heading. */
const SECTIONS = [
  "Package contract",
  "Installation",
  "CSS and provider setup",
  "Compatibility and updates",
  "Build, pack and verify",
  "Publication handoff",
  "SDK widget adoption",
];

function read(relative: string): string {
  const path = join(REPO_ROOT, relative);
  assert.ok(isFile(path), `${relative} does not exist`);
  return readFileSync(path, "utf8");
}

/** Lower-cased text with every run of whitespace, line breaks included, as one space. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ").toLowerCase();
}

/** The body of the `## <heading>` section, up to the next `##` heading. */
function section(text: string, heading: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  assert.notEqual(start, -1, `${GUIDE} has no "## ${heading}" section`);
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

test("docs: the guide has the seven sections a consumer and a maintainer need", () => {
  const guide = read(GUIDE);
  for (const heading of SECTIONS) section(guide, heading);
});

test("docs: the guide states that publication is a user action", () => {
  assert.ok(flat(read(GUIDE)).includes("publication is a user action"));
});

test("docs: the guide requires the exact version and integrity before UI_BASE consumption", () => {
  assert.ok(flat(read(GUIDE)).includes("exact version and integrity before ui_base consumption"));
});

test("docs: the package contract section names every root export", () => {
  const contract = section(read(GUIDE), "Package contract");
  for (const name of VALUE_EXPORTS) {
    assert.ok(contract.includes(name), `the Package contract section does not name ${name}`);
    assert.ok(contract.includes(`${name}Props`), `the section does not name ${name}Props`);
  }
  assert.ok(contract.includes("confirmDisabled"));
  assert.ok(contract.includes("isTrusted"));
});

test("docs: installation pins the produced tarball by exact version and integrity", () => {
  const installation = flat(section(read(GUIDE), "Installation"));
  assert.ok(installation.includes("fluent.xyz-connect-ui-0.1.0.tgz"));
  assert.ok(installation.includes("integrity"));
  assert.ok(installation.includes("0.1.0"));
});

test("docs: the CSS and provider section imports the stylesheet and wraps in the provider", () => {
  const setup = section(read(GUIDE), "CSS and provider setup");
  assert.ok(setup.includes(`${PACKAGE_NAME}/styles.css`));
  assert.ok(setup.includes("FluentUiProvider"));
});

test("docs: the build section gives every build, pack and verification command", () => {
  const build = section(read(GUIDE), "Build, pack and verify");
  for (const script of [
    "build",
    "typecheck",
    "test",
    "lint:pack",
    "pack:pin",
    "verify:pin",
    "test:artifact",
    "test:consumer-browser",
  ]) {
    const command = `pnpm --filter ${PACKAGE_NAME} run ${script}`;
    assert.ok(build.includes(command), `the build section does not give ${command}`);
  }
});

test("docs: the README says the package is internal and carries no compatibility promise", () => {
  const readme = join(PACKAGE_ROOT, "README.md");
  assert.ok(isFile(readme), "packages/connect-ui/README.md does not exist");
  const text = flat(readFileSync(readme, "utf8"));
  assert.ok(text.includes("internal fluent package"));
  assert.ok(text.includes("no compatibility promise"));
});

test("docs: the ADR of the independent presentation package exists", () => {
  const adr = read(ADR);
  assert.match(adr.split("\n")[0] ?? "", /^# /);
  assert.ok(adr.includes(PACKAGE_NAME));
});

test("docs: AGENTS.md, GLOSSARY.md and RELEASING.md name the second published package", () => {
  const agents = read("AGENTS.md");
  assert.ok(agents.includes("packages/connect-ui"));
  assert.ok(agents.includes(PACKAGE_NAME));
  assert.ok(!flat(agents).includes("`packages/connect` is the only published package"));
  assert.ok(read("GLOSSARY.md").includes(PACKAGE_NAME));
  assert.ok(read("RELEASING.md").includes(PACKAGE_NAME));
});

test("docs: the adoption section gives the SDK's bundled, name-only consumption and its order", () => {
  const adoption = section(read(GUIDE), "SDK widget adoption");
  const text = flat(adoption);
  assert.ok(adoption.includes("packages/connect/package.json"));
  assert.ok(adoption.includes("workspace:*"));
  assert.ok(adoption.includes("noExternal"));
  assert.ok(adoption.includes(`${PACKAGE_NAME}/styles.css`));
  for (const demo of ["apps/sdk-showcase", "apps/storybook", "apps/widget-preview"]) {
    assert.ok(adoption.includes(demo), `the adoption section does not name ${demo}`);
  }
  assert.ok(
    text.includes("bundle"),
    "the adoption section does not say the SDK bundles the package",
  );
  assert.ok(
    text.includes("publication is a user action"),
    "the adoption section does not keep publication with the user",
  );
  assert.ok(
    adoption.includes("RELEASING.md"),
    "the adoption section does not hand the release order to the maintainers' procedure",
  );
});

test("docs: the adoption ADR supersedes only ADR 0010's no-adoption consequence", () => {
  const adr = read(ADOPTION_ADR);
  assert.match(adr.split("\n")[0] ?? "", /^# /);
  assert.ok(adr.includes(PACKAGE_NAME));
  assert.ok(adr.includes("0010"), "the adoption ADR does not name the decision it amends");
  const text = flat(adr);
  assert.ok(text.includes("bundle"));
  assert.ok(text.includes("provenance"));
  // ADR 0010 stays as recorded: the new decision lands beside it.
  assert.ok(flat(read(ADR)).includes("until a later decision moves the widget onto it"));
});

test("docs: AGENTS.md names the SDK widget as the package's one same-repository consumer", () => {
  const agents = flat(read("AGENTS.md"));
  assert.ok(!agents.includes("no other package or demo imports it"));
  assert.ok(agents.includes("adr 0012"));
  assert.ok(agents.includes("bundle"));
});

test("docs: the README tells same-repository bundling from a pinned external install", () => {
  const text = flat(readFileSync(join(PACKAGE_ROOT, "README.md"), "utf8"));
  assert.ok(text.includes("@fluent.xyz/connect"));
  assert.ok(text.includes("bundle"));
  assert.ok(text.includes("integrity"));
});
