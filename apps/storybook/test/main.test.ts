/**
 * The Storybook config of `.storybook/main.ts` and the README that documents it: the UI opens
 * with no "What's new" notification and no onboarding checklist, the MCP addon is loaded, and the
 * README says how an agent connects to its server.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import config from "../.storybook/main";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README = readFileSync(path.join(APP_DIR, "README.md"), "utf8");

/** A preset field of `main.ts` as the plain object this config sets, else empty. */
function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** An entry of `addons` is a package name or an object naming it. */
function addonNames(): string[] {
  return (config.addons ?? []).map((addon) => (typeof addon === "string" ? addon : addon.name));
}

describe("the quiet UI", () => {
  it("turns off the What's new notification and both onboarding checklists", () => {
    expect(fields(config.core).disableWhatsNewNotifications).toBe(true);
    expect(fields(config.features).sidebarOnboardingChecklist).toBe(false);
    expect(fields(config.features).menuOnboardingChecklist).toBe(false);
  });

  it("is documented in the README by the names of the settings", () => {
    for (const setting of [
      "disableWhatsNewNotifications",
      "sidebarOnboardingChecklist",
      "menuOnboardingChecklist",
    ]) {
      expect(README, setting).toContain(setting);
    }
  });
});

describe("the MCP addon", () => {
  it("is listed in the addons, by its package name or a path to the package", () => {
    const listed = addonNames().filter(
      (name) =>
        name === "@storybook/addon-mcp" || /[\\/]@storybook[\\/]addon-mcp[\\/]?$/.test(name),
    );

    expect(listed).toHaveLength(1);
  });
});

describe("the MCP connection in the README", () => {
  it("gives the claude mcp add command and says the dev server must be running", () => {
    expect(README).toContain("claude mcp add --transport http storybook http://localhost:6006/mcp");
    expect(README).toMatch(/^.*(MCP.*dev server|dev server.*MCP).*$/m);
  });
});
