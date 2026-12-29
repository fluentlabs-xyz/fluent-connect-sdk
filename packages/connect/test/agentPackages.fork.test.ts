// @vitest-environment node
/**
 * The Fluent package installed into the real Claude Code, Codex and Pi, each in a temporary home
 * that starts from a fixture of the client's own configuration file: a clean install, a repeat
 * install over the server the guide adds by hand, and an install over the same URL under another
 * name, which Codex and Pi run twice until the developer runs the command `SKILL.md` gives. Each
 * case installs the package twice. Claude Code and Codex report their servers through their own
 * MCP list; Pi's `pi mcp list` does not load extensions, so a Pi session is started through the
 * SDK of the `pi` on `PATH`, with its own MCP extension.
 *
 * Skipped unless `FLUENT_AGENT_CLIENTS_TEST=1`; the `test:agent-clients` script sets it. It needs
 * `claude`, `codex` and `pi` on `PATH`, and `claude mcp list` health-checks every server over the
 * network.
 *
 * Fakes: Pi's MCP transport (`createTransport` of `createMcpExtension`, Pi 1.5.0), which records
 * each server the session connects and fails the connection.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { REPO_ROOT } from "./docsText";

const DEV_MCP_URL = "https://dashboard.fluent-connect.dev.gblend.xyz/mcp";
const DOCS_URL = "https://docs.example.com/mcp";
const PLUGIN = "fluent-connect@fluentlabs";
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/agentClients");
// The clients copy the whole package root, so the source holds the package's files and no
// `node_modules/`.
const PACKAGE_FILES = [
  ".claude-plugin",
  ".codex-plugin",
  ".agents",
  "agents",
  "skills",
  "pi",
  "package.json",
];

let scratch = "";
let source = "";

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "agent-clients-"));
  source = path.join(scratch, "package");
  for (const file of PACKAGE_FILES) {
    cpSync(path.join(REPO_ROOT, file), path.join(source, file), { recursive: true });
  }
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs a client command in `cwd` with `env` added, and returns its standard output. */
function run(command: string, args: string[], cwd: string, env: Record<string, string>): string {
  return execFileSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 120_000,
  });
}

/** A fresh home and working directory for one case. */
function caseDirs(name: string) {
  const home = path.join(scratch, name);
  const work = path.join(home, "work");
  mkdirSync(work, { recursive: true });
  return { home, work };
}

describe.skipIf(!process.env.FLUENT_AGENT_CLIENTS_TEST)("the package in the real clients", () => {
  describe("Claude Code", () => {
    /** The servers `claude mcp list` prints, by name, with their URLs. */
    function claudeServers(work: string, env: Record<string, string>): Record<string, string> {
      const listed = run("claude", ["mcp", "list"], work, env);
      return Object.fromEntries(
        [...listed.matchAll(/^(\S+): (\S+) \(/gm)].map(([, name, url]) => [name, url]),
      );
    }

    it.each([
      ["clean", "plugin:fluent-connect:fluent-connect-dev"],
      ["repeat", "fluent-connect-dev"],
      ["alias", "existing-fluent"],
    ])(
      "runs one dev MCP entry, %s install, under %s, beside the configured servers",
      (kind, devName) => {
        const { home, work } = caseDirs(`claude-${kind}`);
        const configFile = path.join(home, ".claude.json");
        writeFileSync(configFile, readFileSync(path.join(FIXTURES, `claude-${kind}.json`)));
        // Claude Code rewrites `.claude.json` on start, so the unrelated setting sits in
        // `settings.json`, the file a plugin install also writes.
        const settingsFile = path.join(home, "settings.json");
        writeFileSync(settingsFile, JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }));
        const env = { CLAUDE_CONFIG_DIR: home };

        run("claude", ["plugin", "marketplace", "add", source], work, env);
        run("claude", ["plugin", "install", PLUGIN], work, env);
        run("claude", ["plugin", "install", PLUGIN], work, env);

        const servers = claudeServers(work, env);
        expect(Object.entries(servers).filter(([, url]) => url === DEV_MCP_URL)).toEqual([
          [devName, DEV_MCP_URL],
        ]);
        expect(servers.docs).toBe(DOCS_URL);
        expect(JSON.parse(readFileSync(settingsFile, "utf8")).permissions).toEqual({
          allow: ["Bash(ls:*)"],
        });
      },
      300_000,
    );
  });

  describe("Codex", () => {
    /** The servers `codex mcp list --json` reports, by name, with their URLs. */
    function codexServers(work: string, env: Record<string, string>): Record<string, string> {
      const listed = JSON.parse(run("codex", ["mcp", "list", "--json"], work, env)) as Array<{
        name: string;
        transport: { url?: string };
      }>;
      return Object.fromEntries(listed.map((server) => [server.name, server.transport.url ?? ""]));
    }

    /** Installs the package twice into a Codex home that starts from the `kind` fixture. */
    function install(kind: string) {
      const { home, work } = caseDirs(`codex-${kind}`);
      const configFile = path.join(home, "config.toml");
      writeFileSync(configFile, readFileSync(path.join(FIXTURES, `codex-${kind}.toml`)));
      const env = { CODEX_HOME: home };
      run("codex", ["plugin", "marketplace", "add", source], work, env);
      run("codex", ["plugin", "add", PLUGIN], work, env);
      run("codex", ["plugin", "add", PLUGIN], work, env);
      return { work, env, configFile };
    }

    const devEntries = (servers: Record<string, string>) =>
      Object.keys(servers).filter((name) => servers[name] === DEV_MCP_URL);

    it.each(["clean", "repeat"])(
      "runs one dev MCP entry, %s install, beside the configured servers",
      (kind) => {
        const { work, env, configFile } = install(kind);

        const servers = codexServers(work, env);
        expect(devEntries(servers)).toEqual(["fluent-connect-dev"]);
        expect(servers.docs).toBe(DOCS_URL);
        expect(readFileSync(configFile, "utf8")).toContain('model = "gpt-5"');
      },
      300_000,
    );

    it("keeps one dev MCP entry over the same URL under another name after the skill's command", () => {
      const { work, env, configFile } = install("alias");
      expect(devEntries(codexServers(work, env)).sort()).toEqual([
        "existing-fluent",
        "fluent-connect-dev",
      ]);

      // The command `SKILL.md` gives the developer for this duplicate.
      run("codex", ["mcp", "remove", "existing-fluent"], work, env);

      const servers = codexServers(work, env);
      expect(devEntries(servers)).toEqual(["fluent-connect-dev"]);
      expect(servers.docs).toBe(DOCS_URL);
      expect(readFileSync(configFile, "utf8")).toContain('model = "gpt-5"');
    }, 300_000);
  });

  describe("Pi", () => {
    /** The entry module of the `@earendil-works/pi-coding-agent` package the `pi` on `PATH` runs. */
    function piSdk(): string {
      let dir = path.dirname(
        realpathSync(execFileSync("which", ["pi"], { encoding: "utf8" }).trim()),
      );
      while (!existsSync(path.join(dir, "package.json")) || !dir.endsWith("pi-coding-agent")) {
        dir = path.dirname(dir);
      }
      return path.join(dir, "dist/index.js");
    }

    /**
     * The servers a Pi session started in `work` connects, by name, once every name in `expected`
     * has connected.
     */
    async function piSessionServers(home: string, work: string, expected: string[]) {
      const sdk = await import(pathToFileURL(piSdk()).href);
      const connected: string[] = [];
      const createTransport = (entry: { name: string }) => {
        connected.push(entry.name);
        throw new Error("no network in this test");
      };
      // Pi's MCP extension reads `mcp.json` from the agent directory this variable names.
      process.env.PI_CODING_AGENT_DIR = home;
      const loader = new sdk.DefaultResourceLoader({
        cwd: work,
        agentDir: home,
        extensionFactories: [sdk.createMcpExtension({ createTransport, openUrl() {} })],
      });
      await loader.reload();
      const { session } = await sdk.createAgentSession({
        resourceLoader: loader,
        settingsManager: sdk.SettingsManager.create(work, home),
        sessionManager: sdk.SessionManager.inMemory(),
      });
      try {
        await session.bindExtensions({});
        await vi.waitFor(() => expect(connected).toEqual(expect.arrayContaining(expected)), {
          timeout: 30_000,
        });
        return [...connected].sort();
      } finally {
        session.dispose();
      }
    }

    /** Installs the package twice into a Pi agent directory that starts from the `kind` fixture. */
    function install(kind: string) {
      const { home, work } = caseDirs(`pi-${kind}`);
      writeFileSync(
        path.join(home, "mcp.json"),
        readFileSync(path.join(FIXTURES, `pi-${kind}.json`)),
      );
      const env = { PI_CODING_AGENT_DIR: home };
      run("pi", ["install", source], work, env);
      run("pi", ["install", source], work, env);
      return { home, work, env };
    }

    it.each(["clean", "repeat"])(
      "runs one dev MCP entry, %s install, beside the configured servers",
      async (kind) => {
        const { home, work } = install(kind);
        const configured = Object.keys(
          JSON.parse(readFileSync(path.join(home, "mcp.json"), "utf8")).mcpServers,
        );
        const expected = [...new Set([...configured, "fluent-connect-dev"])].sort();
        expect(await piSessionServers(home, work, expected)).toEqual(expected);
      },
      300_000,
    );

    it("keeps one dev MCP entry over the same URL under another name after the skill's command", async () => {
      const { home, work, env } = install("alias");
      expect(
        await piSessionServers(home, work, ["docs", "existing-fluent", "fluent-connect-dev"]),
      ).toEqual(["docs", "existing-fluent", "fluent-connect-dev"]);

      // The command `SKILL.md` gives the developer for this duplicate.
      run("pi", ["mcp", "remove", "existing-fluent"], work, env);

      expect(await piSessionServers(home, work, ["docs", "fluent-connect-dev"])).toEqual([
        "docs",
        "fluent-connect-dev",
      ]);
    }, 300_000);
  });
});
