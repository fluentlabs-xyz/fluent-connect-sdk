// @vitest-environment node
/**
 * The Fluent package for coding agents, as Claude Code, Codex and Pi install it from the
 * repository root: each client's manifest resolves to the one setup skill at one version and
 * declares one dev Connect MCP, and the Claude Code scout keeps a read-only tool list. What the
 * real clients make of an install is `agentPackages.fork.test.ts`.
 *
 * Fakes: the `pi` object handed to `pi/extension.js`, recording `registerMcpServer` as
 * `@earendil-works/pi-coding-agent@1.5.0` calls it.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { REPO_ROOT } from "./docsText";

const DEV_MCP_NAME = "fluent-connect-dev";
const DEV_MCP_URL = "https://dashboard.fluent-connect.dev.gblend.xyz/mcp";
const SETUP_SKILL = "skills/fluent-connect-sdk/SKILL.md";

type McpServer = { url?: string; [key: string]: unknown };
type McpServers = Record<string, McpServer>;

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function readRepoJson<T>(relative: string): T {
  return readJson<T>(path.join(REPO_ROOT, relative));
}

/** The `SKILL.md` files under each skill directory, relative to the repository root, sorted. */
function skillFiles(root: string, skillDirs: string[]): string[] {
  return skillDirs
    .flatMap((dir) =>
      readdirSync(path.join(root, dir), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(root, dir, entry.name, "SKILL.md")),
    )
    .map((file) => path.relative(REPO_ROOT, file))
    .sort();
}

/** A frontmatter value of a Markdown file, by its key, at any indentation. */
function frontmatterValue(file: string, key: string): string | undefined {
  const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
  const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
  return frontmatter.match(new RegExp(`^\\s*${key}: (.+)$`, "m"))?.[1];
}

/** A plugin's root from a marketplace entry whose source is a path from the repository root. */
function pluginRoot(source: string | { source: string; path: string }): string {
  return path.join(REPO_ROOT, typeof source === "string" ? source : source.path);
}

const claudeMarketplace = readRepoJson<{
  name: string;
  plugins: Array<{ name: string; source: string }>;
}>(".claude-plugin/marketplace.json");
const codexMarketplace = readRepoJson<{
  name: string;
  plugins: Array<{ name: string; source: { source: string; path: string } }>;
}>(".agents/plugins/marketplace.json");

function claudePlugin() {
  const [entry] = claudeMarketplace.plugins;
  const root = pluginRoot(entry.source);
  const manifest = readJson<{
    name: string;
    version: string;
    skills?: string | string[];
    mcpServers: McpServers;
  }>(path.join(root, ".claude-plugin/plugin.json"));
  // Claude Code scans `skills/` and adds the directories the manifest lists.
  const skillDirs = ["skills", ...[manifest.skills ?? []].flat()];
  return { entry, root, manifest, skills: skillFiles(root, [...new Set(skillDirs)]) };
}

function codexPlugin() {
  const [entry] = codexMarketplace.plugins;
  const root = pluginRoot(entry.source);
  const manifest = readJson<{
    name: string;
    version: string;
    skills: string;
    mcpServers: McpServers;
  }>(path.join(root, ".codex-plugin/plugin.json"));
  return { entry, root, manifest, skills: skillFiles(root, [manifest.skills]) };
}

const piManifest = readRepoJson<{
  version: string;
  pi: { skills: string[]; extensions: string[] };
}>("package.json");

/** The servers the Pi package's extensions register when Pi loads them. */
async function piRegisteredServers(): Promise<McpServers> {
  const registered: McpServers = {};
  const pi = {
    registerMcpServer(name: string, config: McpServer) {
      registered[name] = config;
    },
  };
  for (const extension of piManifest.pi.extensions) {
    const module = await import(pathToFileURL(path.join(REPO_ROOT, extension)).href);
    module.default(pi);
  }
  return registered;
}

describe("the coding-agent packages", () => {
  it("resolve the Claude Code, Codex and Pi manifests to the one setup skill at one version", () => {
    const claude = claudePlugin();
    const codex = codexPlugin();
    const piSkills = skillFiles(REPO_ROOT, piManifest.pi.skills);

    expect(claude.entry.name).toBe(claude.manifest.name);
    expect(codex.entry.name).toBe(codex.manifest.name);
    expect(claude.skills).toEqual([SETUP_SKILL]);
    expect(codex.skills).toEqual([SETUP_SKILL]);
    expect(piSkills).toEqual([SETUP_SKILL]);

    const skillVersion = frontmatterValue(SETUP_SKILL, "version");
    expect(skillVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect([claude.manifest.version, codex.manifest.version, piManifest.version]).toEqual([
      skillVersion,
      skillVersion,
      skillVersion,
    ]);
  });

  it("declare the dev Connect MCP under the name and URL the guide adds by hand", async () => {
    const devMcp = { [DEV_MCP_NAME]: expect.objectContaining({ url: DEV_MCP_URL }) };
    expect(claudePlugin().manifest.mcpServers).toEqual(devMcp);
    expect(codexPlugin().manifest.mcpServers).toEqual(devMcp);
    expect(await piRegisteredServers()).toEqual(devMcp);

    const guide = readFileSync(path.join(REPO_ROOT, "docs/agent-onboarding.md"), "utf8");
    const manualAdds = guide.match(/`(?:claude|codex|pi) mcp add [^`]+`/g) ?? [];
    expect(manualAdds).toHaveLength(3);
    for (const command of manualAdds) {
      expect(command).toContain(` ${DEV_MCP_NAME} `);
      expect(command).toContain(DEV_MCP_URL);
    }
  });

  it("ship a Claude Code scout on haiku with only local read-only tools", () => {
    const scout = "agents/scout.md";
    expect(frontmatterValue(scout, "model")).toBe("haiku");
    expect(frontmatterValue(scout, "tools")?.split(/,\s*/)).toEqual(["Read", "Grep", "Glob"]);
    expect(frontmatterValue(scout, "disallowedTools")).toBeUndefined();
  });
});
