/**
 * The history CI's checkout leaves behind, measured with real Git: `packages/connect-ui`'s
 * artifact step reads the provenance sources at their upstream commit (`provenance.json`), so the
 * CI artifact job's `actions/checkout` must fetch all history (`fetch-depth: 0`). The checkout's `fetch-depth`, read from the
 * actual `ci.yml`, drives a fetch of this repository's `HEAD` over `file://` into an empty
 * repository, the way the action fetches a commit; each recorded source digest is then read
 * back from that fetch. A depth-1 fetch of the same commit is the negative control.
 *
 * The workflow simulator (`test/workflow.ts`) ignores history depth, which is why this suite
 * fetches for real. Fakes: none.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { REPO_ROOT, readWorkflow, type WorkflowStep } from "./test/workflow.ts";

/** The commit `@fluent.xyz/connect-ui` is derived from. */
const UPSTREAM_COMMIT = "36ca5d50d433ec4049107a967b1c612992df8d05";

/** The pinned checkout action every CI job uses. */
const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";

type Provenance = {
  upstream?: { commit?: string };
  files?: Array<{ source?: string; sha256?: string }>;
};

const provenance = JSON.parse(
  readFileSync(join(REPO_ROOT, "packages", "connect-ui", "provenance.json"), "utf8"),
) as Provenance;

const scratch = mkdtempSync(join(tmpdir(), "ci-provenance-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function git(args: string[], cwd: string) {
  const result = spawnSync("git", args, { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  return {
    status: result.status,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: `${result.stderr?.toString() ?? ""}${result.error ? result.error.message : ""}`,
  };
}

function head(): string {
  const result = git(["rev-parse", "HEAD"], REPO_ROOT);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.toString().trim();
}

function ciSteps(): WorkflowStep[] {
  return readWorkflow("ci.yml").jobs?.["connect-ui"]?.steps ?? [];
}

function checkoutStep(): WorkflowStep {
  const step = ciSteps().find((candidate) => candidate.uses?.split("@")[0] === "actions/checkout");
  expect(step, "the CI job has no actions/checkout step").toBeDefined();
  return step as WorkflowStep;
}

/**
 * The history depth `actions/checkout` fetches for a step: its `fetch-depth` input, 1 when the
 * input is absent, and 0 for all history.
 */
function fetchDepth(step: WorkflowStep): number {
  const raw = step.with?.["fetch-depth"];
  const depth = raw === undefined ? 1 : Number(raw);
  expect(Number.isInteger(depth) && depth >= 0, `fetch-depth ${String(raw)} is not a depth`).toBe(
    true,
  );
  return depth;
}

/** Fetches this repository's `HEAD` into a new empty repository at `depth`, 0 being all history. */
function fetchHead(name: string, depth: number): string {
  const dir = join(scratch, name);
  const init = git(["init", "-q", dir], scratch);
  expect(init.status, init.stderr).toBe(0);
  const args = ["fetch", "-q", "--no-tags"];
  if (depth > 0) args.push(`--depth=${depth}`);
  args.push(pathToFileURL(REPO_ROOT).href, `+${head()}:refs/remotes/origin/checkout`);
  const fetched = git(args, dir);
  expect(fetched.status, fetched.stderr).toBe(0);
  return dir;
}

function hasCommit(dir: string, commit: string): boolean {
  return git(["cat-file", "-e", `${commit}^{commit}`], dir).status === 0;
}

/** Each provenance source whose bytes at the upstream commit miss, or differ from, its digest. */
function digestMismatches(dir: string): string[] {
  const mismatches: string[] = [];
  for (const file of provenance.files ?? []) {
    const shown = git(["show", `${UPSTREAM_COMMIT}:${file.source}`], dir);
    if (shown.status !== 0) {
      mismatches.push(`${file.source}: unreadable at ${UPSTREAM_COMMIT}: ${shown.stderr.trim()}`);
      continue;
    }
    const digest = createHash("sha256").update(shown.stdout).digest("hex");
    if (digest !== file.sha256) mismatches.push(`${file.source}: ${digest} != ${file.sha256}`);
  }
  return mismatches;
}

describe("provenance record", () => {
  it("names the upstream commit and a digest for every derived source", () => {
    expect(provenance.upstream?.commit).toBe(UPSTREAM_COMMIT);
    expect((provenance.files ?? []).length).toBeGreaterThan(0);
    for (const file of provenance.files ?? []) {
      expect(file.source).toMatch(/^packages\//);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("CI checkout", () => {
  it("starts the artifact job with a pinned full-history checkout", () => {
    const steps = ciSteps();
    expect(
      steps.filter((candidate) => candidate.uses?.split("@")[0] === "actions/checkout"),
    ).toHaveLength(1);
    expect(steps[0]?.uses).toBe(CHECKOUT);
    expect(steps[0]?.with).toEqual({ "fetch-depth": 0 });
  });

  it("starts the release tests with a pinned full-history checkout", () => {
    const steps = readWorkflow("ci.yml").jobs?.["package-and-release"]?.steps ?? [];
    expect(steps[0]?.uses).toBe(CHECKOUT);
    expect(steps[0]?.with).toEqual({ "fetch-depth": 0 });
  });

  it("runs the artifact and consumer checks after the full-history checkout", () => {
    const commands = ciSteps()
      .map((step) => step.run)
      .filter((run): run is string => typeof run === "string");
    expect(commands).toContain("pnpm --filter @fluent.xyz/connect-ui run test:artifact");
    expect(commands).toContain("pnpm --filter @fluent.xyz/connect-ui run test:consumer-browser");
  });

  it("fetches all history, so the upstream commit is in the checkout", () => {
    const dir = fetchHead("ci-depth", fetchDepth(checkoutStep()));
    expect(
      git(["rev-parse", "--is-shallow-repository"], dir).stdout.toString().trim(),
      "CI's checkout is shallow",
    ).toBe("false");
    expect(hasCommit(dir, UPSTREAM_COMMIT), `${UPSTREAM_COMMIT} is not in CI's checkout`).toBe(
      true,
    );
  });

  it("leaves every provenance source readable at the upstream commit with its recorded digest", () => {
    const dir = fetchHead("ci-depth-digests", fetchDepth(checkoutStep()));
    expect(digestMismatches(dir)).toEqual([]);
  });
});

describe("history fixtures", () => {
  it("a depth-1 fetch of HEAD is shallow and lacks the upstream commit", () => {
    const dir = fetchHead("depth-1", 1);
    expect(git(["rev-parse", "--is-shallow-repository"], dir).stdout.toString().trim()).toBe(
      "true",
    );
    expect(hasCommit(dir, head())).toBe(true);
    expect(hasCommit(dir, UPSTREAM_COMMIT)).toBe(false);
    expect(digestMismatches(dir).length).toBe((provenance.files ?? []).length);
  });

  it("an all-history fetch of HEAD carries the upstream commit and every recorded digest", () => {
    const dir = fetchHead("all-history", 0);
    expect(git(["rev-parse", "--is-shallow-repository"], dir).stdout.toString().trim()).toBe(
      "false",
    );
    expect(hasCommit(dir, UPSTREAM_COMMIT)).toBe(true);
    expect(digestMismatches(dir)).toEqual([]);
  });
});
