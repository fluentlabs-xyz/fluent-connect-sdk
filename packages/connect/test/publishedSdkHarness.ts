/**
 * Installs the projects of `test/fixtures/published-sdk` from npm and builds them, outside any
 * workspace, with Node and the package manager only; no browser.
 *
 * The projects apply the setup `skills/fluent-connect-sdk/references/wallet-login.md` documents
 * to the published `@fluent.xyz/connect` at the version it pins: a clean React + Vite +
 * TypeScript starter with Wallet login, an existing React + Vite project and an existing Next.js
 * App Router project that gained Wallet login, and an existing Vite project that keeps its Direct
 * login. They form one pnpm workspace with its own lockfile, which the harness copies into the OS
 * temp directory, installs frozen and builds with each project's own `build` script.
 *
 * The default export is the global setup of `apps/e2e-harness/playwright.published.config.ts`:
 * it hands the copy to the scenarios in `WORK_VARIABLE`, with each build's record beside it in
 * `setup.json`, and its teardown removes the copy.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The environment variable that carries the copy's directory to the scenarios. */
export const WORK_VARIABLE = "FLUENT_PUBLISHED_SDK_WORK";
export const FIXTURES = fileURLToPath(new URL("fixtures/published-sdk", import.meta.url));
export const REFERENCE = fileURLToPath(
  new URL("../../../skills/fluent-connect-sdk/references/wallet-login.md", import.meta.url),
);
export const PROJECTS = ["starter", "existing-vite", "existing-next", "direct-login"] as const;
export type Project = (typeof PROJECTS)[number];

const INSTALL_TIMEOUT_MS = 600_000;
export const BUILD_TIMEOUT_MS = 300_000;

export type RunResult = { code: number | null; output: string };
export type SetupRecord = { builds: Record<Project, RunResult> };

/** Runs `command` in `cwd` and resolves with its exit code and its merged output. */
export function run(
  command: string,
  args: string[],
  cwd: string,
  timeout = BUILD_TIMEOUT_MS,
): Promise<RunResult> {
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, CI: "1", NO_COLOR: "1", NEXT_TELEMETRY_DISABLED: "1" },
      timeout,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
    child.on("error", (error) => done({ code: null, output: `${output}\n${error.message}` }));
  });
}

/** Every file under `root` but installed and built output, by path, with its SHA-256. */
export function fileHashes(root: string): Map<string, string> {
  const hashes = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", ".next"].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        hashes.set(
          relative(root, path).split(sep).join("/"),
          createHash("sha256").update(readFileSync(path)).digest("hex"),
        );
    }
  };
  walk(root);
  return hashes;
}

/** The projects' directory of the copy, and what the setup recorded of their builds. */
export function readSetup(): { projects: string; record: SetupRecord } {
  const work = process.env[WORK_VARIABLE];
  if (!work) throw new Error(`${WORK_VARIABLE} is unset: run playwright.published.config.ts`);
  return {
    projects: join(work, "projects"),
    record: JSON.parse(readFileSync(join(work, "setup.json"), "utf8")) as SetupRecord,
  };
}

/**
 * The global setup of the published-SDK browser scenarios. A build that fails is recorded for the
 * scenario that reads it; an install that fails fails the run.
 *
 * @throws An `Error` with the install's output when the frozen install does not exit 0.
 */
export default async function publishedSdkSetup(): Promise<() => Promise<void>> {
  const work = mkdtempSync(join(tmpdir(), "published-sdk-"));
  const projects = join(work, "projects");
  const remove = async () => rmSync(work, { recursive: true, force: true });
  cpSync(FIXTURES, projects, { recursive: true });
  const install = await run("pnpm", ["install", "--frozen-lockfile"], projects, INSTALL_TIMEOUT_MS);
  if (install.code !== 0) {
    await remove();
    throw new Error(`the frozen install failed:\n${install.output.slice(-4000)}`);
  }
  const builds = {} as Record<Project, RunResult>;
  for (const project of PROJECTS) {
    builds[project] = await run("pnpm", ["run", "build"], join(projects, project));
  }
  writeFileSync(join(work, "setup.json"), JSON.stringify({ builds } satisfies SetupRecord));
  process.env[WORK_VARIABLE] = work;
  return remove;
}
