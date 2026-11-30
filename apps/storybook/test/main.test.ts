/**
 * The Storybook config of `.storybook/main.ts` and the README that documents it: the UI opens
 * with no "What's new" notification and no onboarding checklist, the MCP, a11y and docs addons are
 * declared and loaded, and the README states the story conventions, says how an agent connects
 * to the MCP server and describes the component page each sidebar entry opens.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import config from "../.storybook/main";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README = readFileSync(path.join(APP_DIR, "README.md"), "utf8");
const MANIFEST = JSON.parse(readFileSync(path.join(APP_DIR, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

/** Storybook's packages move in lockstep, so each addon is pinned to the version of `storybook`. */
const STORYBOOK_VERSION = "10.6.9";

/** A preset field of `main.ts` as the plain object this config sets, else empty. */
function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** An entry of `addons` is a package name or an object naming it. */
function addonNames(): string[] {
  return (config.addons ?? []).map((addon) => (typeof addon === "string" ? addon : addon.name));
}

/** The `addons` entries that load a package: its name, or a path that ends in it. */
function listed(pkg: string): string[] {
  const [scope, name] = pkg.split("/");
  const asPath = new RegExp(`[\\\\/]${scope}[\\\\/]${name}[\\\\/]?$`);
  return addonNames().filter((entry) => entry === pkg || asPath.test(entry));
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
  it("is declared in the app's package file at the Storybook version", () => {
    const declared = { ...MANIFEST.dependencies, ...MANIFEST.devDependencies };

    expect(declared["@storybook/addon-mcp"]).toBe(STORYBOOK_VERSION);
  });

  it("is listed in the addons, by its package name or a path to the package", () => {
    expect(listed("@storybook/addon-mcp")).toHaveLength(1);
  });
});

describe("the a11y and docs addons", () => {
  const addons = ["@storybook/addon-a11y", "@storybook/addon-docs"];

  it("are declared in the app's package file at the Storybook version", () => {
    const declared = { ...MANIFEST.dependencies, ...MANIFEST.devDependencies };

    expect(addons.map((pkg) => [pkg, declared[pkg]])).toEqual(
      addons.map((pkg) => [pkg, STORYBOOK_VERSION]),
    );
  });

  it("are each listed once in the addons, by package name or a path to the package", () => {
    expect(addons.map((pkg) => [pkg, listed(pkg).length])).toEqual(addons.map((pkg) => [pkg, 1]));
  });
});

describe("the story conventions in the README", () => {
  it("state the <Group>/<Component> title, the AllStates story, the Desktop and Mobile widths and the stubs", () => {
    const stated = {
      title: README.includes("`<Group>/<Component>`"),
      allStates: README.includes("`AllStates`"),
      desktop: /· Desktop[^\n]*\b1280 px/.test(README),
      mobile: /· Mobile[^\n]*\b390 px/.test(README),
      stubs: README.includes("`parameters.stubs`"),
    };

    expect(stated).toEqual({
      title: true,
      allStates: true,
      desktop: true,
      mobile: true,
      stubs: true,
    });
  });
});

describe("the MCP connection in the README", () => {
  it("gives the claude mcp add command and says the dev server must be running", () => {
    expect(README).toContain("claude mcp add --transport http storybook http://localhost:6006/mcp");
    expect(README).toMatch(/^.*(MCP.*dev server|dev server.*MCP).*$/m);
  });
});

describe("the component page in the README", () => {
  it("has a section saying the sidebar entry opens it and naming its gallery, Playground with Controls and props table in order", () => {
    const section =
      /^## The component page\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(README)?.[1] ?? "";
    const at = (word: string) => section.indexOf(word);

    expect(section, "a `## The component page` section").not.toBe("");
    expect(
      ["gallery", "Playground", "Controls", "props table"].map((word) => [word, at(word) >= 0]),
    ).toEqual([
      ["gallery", true],
      ["Playground", true],
      ["Controls", true],
      ["props table", true],
    ]);
    expect(at("gallery") < at("Playground") && at("Playground") < at("props table")).toBe(true);
    expect(section, "the sidebar entry that opens the page").toMatch(/\bsidebar\b/);
  });
});
