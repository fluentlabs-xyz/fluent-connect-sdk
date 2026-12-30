/**
 * CI runs the release-safe verification commands on pull requests into main or a milestone
 * branch and on pushes to main.
 *
 * Fakes: the registry, Git tags and Releases, and deployment approvals (`test/fakes.ts`).
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A, createWorld, LATEST } from "./test/fixtures.ts";
import { REPO_ROOT, runEvent, type WorkflowEvent } from "./test/workflow.ts";

const events: Array<[string, WorkflowEvent]> = [
  ["pull request", { name: "pull_request", ref: "refs/heads/main", sha: A }],
  ["push", { name: "push", ref: "refs/heads/main", sha: A }],
  [
    "pull request into a milestone branch",
    { name: "pull_request", ref: "refs/heads/milestone/session-keys/phase-1", sha: A },
  ],
];

const required = [
  "lint",
  "check (22)",
  "node (24)",
  "stories",
  "session-keys",
  "connect-ui",
  "e2e",
  "package-and-release",
  "check (24)",
];

async function observe(event: WorkflowEvent, failingCommand?: string) {
  const world = createWorld({ version: LATEST });
  if (failingCommand) world.failingCommands.add(failingCommand);
  const runs = await runEvent(world, event);
  expect(runs.map((run) => run.workflow)).toEqual(["ci.yml"]);
  return { world, run: runs[0] };
}

function runGate(changed?: { name: string; result: string | undefined }) {
  const env = { ...process.env };
  for (const name of [
    "LINT_RESULT",
    "NODE22_RESULT",
    "NODE_RESULT",
    "STORIES_RESULT",
    "SESSION_KEYS_RESULT",
    "CONNECT_UI_RESULT",
    "E2E_RESULT",
    "PACKAGE_RESULT",
  ]) {
    env[name] = name === changed?.name ? changed.result : "success";
  }
  return spawnSync(process.execPath, [join(REPO_ROOT, "scripts/ci/check-results.mjs")], {
    env,
    encoding: "utf8",
  });
}

describe("CI", () => {
  it.each(events)("runs every required job on a %s", async (_, event) => {
    const { world, run } = await observe(event);
    expect(run?.conclusion).toBe("success");
    expect(run?.jobs.map((job) => [job.name, job.result])).toEqual(
      required.map((name) => [name, "success"]),
    );
    for (const job of run?.jobs ?? []) {
      expect(job.unsupported).toEqual([]);
      expect(job.environment).toBeNull();
    }
    expect(world.trace).toEqual([]);
    expect(run?.approvals).toEqual([]);
    expect(run?.jobs.find((job) => job.name === "check (24)")?.log).toContain(
      "LINT_RESULT: success",
    );

    const commands = (name: string) =>
      run?.jobs.find((job) => job.name === name)?.commands.map((command) => command.command);
    expect(commands("check (22)")).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm exec turbo run build --concurrency=4",
      "pnpm exec turbo run typecheck",
      "pnpm exec turbo run test",
    ]);
    expect(commands("node (24)")).toEqual(commands("check (22)"));
    expect(commands("stories")).toContain(
      "pnpm --filter app-storybook run test:stories -- --coverage",
    );
    expect(commands("session-keys")).toContain(
      "pnpm --filter @fluent.xyz/connect run test:session-keys-browser 2>&1 | tee session-key-browser.log",
    );
    expect(commands("connect-ui")).toEqual(
      expect.arrayContaining([
        "pnpm --filter @fluent.xyz/connect-ui run lint:pack",
        "pnpm --filter @fluent.xyz/connect-ui run test:artifact",
        "pnpm --filter @fluent.xyz/connect-ui run test:consumer-browser",
      ]),
    );
    expect(commands("e2e")).toContain("pnpm exec turbo run test:e2e --filter=app-e2e-harness");
    expect(commands("package-and-release")).toEqual(
      expect.arrayContaining([
        "pnpm --filter @fluent.xyz/connect run lint:pack",
        "pnpm run test:release",
      ]),
    );
  });

  it("accepts the actual gate script when every required result succeeds", () => {
    const result = runGate();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("PACKAGE_RESULT: success");
  });

  it("rejects every failed, skipped, cancelled, or missing required result", () => {
    for (const name of [
      "LINT_RESULT",
      "NODE22_RESULT",
      "NODE_RESULT",
      "STORIES_RESULT",
      "SESSION_KEYS_RESULT",
      "CONNECT_UI_RESULT",
      "E2E_RESULT",
      "PACKAGE_RESULT",
    ]) {
      for (const result of ["failure", "skipped", "cancelled", undefined]) {
        const run = runGate({ name, result });
        expect(run.status, `${name}: ${result ?? "missing"}`).toBe(1);
        expect(run.stdout).toContain(`${name}: ${result ?? "missing"}`);
      }
    }
  });

  it.each([
    ["lint", "pnpm run lint"],
    ["Node 24", "pnpm exec turbo run typecheck"],
    ["stories", "pnpm --filter app-storybook run test:stories -- --coverage"],
    [
      "session keys",
      "pnpm --filter @fluent.xyz/connect run test:session-keys-browser 2>&1 | tee session-key-browser.log",
    ],
    ["connect-ui", "pnpm --filter @fluent.xyz/connect-ui run test:artifact"],
    ["e2e", "pnpm exec turbo run test:e2e --filter=app-e2e-harness"],
    ["release tooling", "pnpm run test:release"],
  ])("fails the protected check when %s fails", async (_, command) => {
    const { run } = await observe(events[0]?.[1] as WorkflowEvent, command);
    expect(run?.conclusion).toBe("failure");
    expect(run?.jobs.find((job) => job.name === "check (24)")?.result).toBe("failure");
  });
});
