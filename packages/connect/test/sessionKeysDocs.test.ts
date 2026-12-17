// @vitest-environment node
/**
 * What the shipped session key guide, `docs/session-keys-stage-2a.md`, tells a builder about the
 * opt-in: how to turn it on, how the wallet login and its callback work and what they need, what
 * happens when the key is lost or the tab is private, how renewal and logout fail, what session
 * execution signs, asks for and refuses, and that execution is not complete on this path. The package README links to the guide without naming
 * the experimental options itself, `docs/experimental.md` lists those options, and
 * `docs/errors.md` names the codes the opt-in adds. Each case reads the files as text; a missing
 * file fails as an assertion. Nothing is faked.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { PACKAGE_ROOT, REPO_ROOT } from "./docsText";

const GUIDE = "docs/session-keys-stage-2a.md";

/** The file's text, or `""` when it does not exist, so that each case fails on its assertion. */
function readShipped(relative: string): string {
  const file = path.join(PACKAGE_ROOT, relative);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/** The `##` sections of a Markdown text, by heading. */
function sections(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const parts = text.split(/^## /m).slice(1);
  for (const part of parts) {
    const [heading, ...body] = part.split("\n");
    found.set(heading.trim(), body.join("\n"));
  }
  return found;
}

/** The bodies of every section whose heading matches `pattern`, joined, or `""`. */
function section(text: string, pattern: RegExp): string {
  return [...sections(text)]
    .filter(([heading]) => pattern.test(heading))
    .map(([, body]) => body)
    .join("\n");
}

describe(GUIDE, () => {
  const guide = readShipped(GUIDE);

  it("exists and is shipped with the package docs", () => {
    expect(existsSync(path.join(PACKAGE_ROOT, GUIDE))).toBe(true);
  });

  it("says the opt-in is a 0.9.x opt-in and that the 0.10.0 default is deferred", () => {
    expect(guide).toContain("0.9.x opt-in");
    expect(guide).toContain("0.10.0 default is deferred");
  });

  it("has a section on turning the opt-in on, naming its three options", () => {
    const body = section(guide, /opt-in/i);
    for (const option of ["sessionKeys", "redirectUri", "walletLoginUrl"]) {
      expect(body).toContain(option);
    }
    expect(body).toMatch(/testnet/i);
  });

  it("has a section on the wallet redirect login, naming its query", () => {
    const body = section(guide, /redirect/i);
    for (const field of ["app_id", "method", "redirect_uri", "state", "code_challenge", "S256"]) {
      expect(body).toContain(field);
    }
    expect(body).toContain("sessionStorage");
  });

  it("has a section on the callback prerequisites, naming the exact registration", () => {
    const body = section(guide, /callback prerequisites/i);
    expect(body).toMatch(/exact/i);
    expect(body).toContain("redirectUri");
    expect(body).toMatch(/origin/i);
    expect(body).toContain("/auth/token");
  });

  it("has a section on key loss, naming consent_required and the new key", () => {
    const body = section(guide, /key loss/i);
    expect(body).toContain("consent_required");
    expect(body).toMatch(/new key/i);
    expect(body).toMatch(/evict/i);
  });

  it("has a section on private tabs and refused storage, naming unsupported_host", () => {
    const body = section(guide, /private/i);
    expect(body).toContain("unsupported_host");
    expect(body).toMatch(/IndexedDB/);
  });

  it("has a section on renewal and logout failures", () => {
    const body = section(guide, /(refresh|renewal).*logout|logout.*(refresh|renewal)/i);
    expect(body).toContain("/auth/refresh");
    expect(body).toContain("disconnect()");
    expect(body).toMatch(/revok/i);
    expect(body).toMatch(/fail/i);
  });

  it("has a section on the incomplete execution gate, naming consent_required", () => {
    const body = section(guide, /execution/i);
    expect(body).toContain("consent_required");
    for (const call of ["createBatchOp", "signMessage", "signTypedData"]) {
      expect(body).toContain(call);
    }
  });

  it("says the execute() that asked for consent executes, and no longer to call it again", () => {
    const body = section(guide, /execution gate/i);
    for (const term of ["requestConsent()", "signal", "AbortSignal", "out_of_policy"]) {
      expect(body).toContain(term);
    }
    expect(body).toMatch(/same `execute\(\)`[^.]*resolves with the result/);
    for (const doc of [guide, readShipped("docs/errors.md"), readShipped("docs/experimental.md")]) {
      expect(doc).not.toMatch(/the next `?execute\(\)`? (uses|executes) (it|the grant)/i);
      expect(doc).not.toMatch(/Call `execute\(\)` again from a click/);
    }
  });
});

describe(`${GUIDE}: consent and the Session grant`, () => {
  const guide = readShipped(GUIDE);
  const consent = section(guide, /consent/i);
  const grant = section(guide, /grant/i);

  it("has a section on the consent window, with the version-1 messages of its A.4 contract", () => {
    for (const term of [
      "/consent",
      "window.open",
      "ready",
      "consent_request",
      "granted",
      "refused",
      "4001",
      "targetOrigin",
      "app_id",
      "chain_id",
      "account",
      "session_pubkey",
    ]) {
      expect(consent).toContain(term);
    }
    expect(consent).toMatch(/"?v"?: 1\b/);
  });

  it("names every field of the A.5 grant and how the SDK verifies it", () => {
    for (const field of [
      "app_id",
      "app_origin",
      "chain_id",
      "account",
      "session_pubkey",
      "revision",
      "policy",
      "permission_id",
      "enable_signature",
      "init_code",
      "action",
      "validity",
      "NOT_FOR_VALIDATE_SIG",
      "module_manifest",
    ]) {
      expect(grant).toContain(field);
    }
  });

  it("names every window and error path, with what the App shows", () => {
    for (const term of [
      "user_rejected",
      "window_blocked",
      "Click to continue",
      "opener_lost",
      "same-origin-allow-popups",
      "unsupported_host",
      "Open in browser",
    ]) {
      expect(consent).toContain(term);
    }
  });

  it("has a section on recovering a grant, naming its lookup and the logout's deletion", () => {
    const recovery = section(guide, /recover/i);
    expect(recovery).toContain("GET /me/grant");
    expect(recovery).toContain("chain_id");
    expect(recovery).toContain("pubkey");
    expect(recovery).toContain("DELETE /me/grant");
    expect(recovery).toContain("consent_required");
  });

  it("says which calls a grant executes and which are refused: the partial-execution boundary", () => {
    const body = section(guide, /execution/i);
    expect(body).toMatch(/grant/i);
    expect(body).toContain("consent_required");
    expect(body).toContain('confirmation: "silent"');
  });

  it("has a section on the testnet configuration consent needs", () => {
    const body = section(guide, /testnet/i);
    for (const term of [
      "20994",
      "/wallet/apps/",
      "policy_revision",
      "module_manifest",
      "paymaster",
    ]) {
      expect(body).toContain(term);
    }
  });

  it("docs/errors.md has a row for window_blocked and for opener_lost", () => {
    const errors = readShipped("docs/errors.md");
    expect(errors).toMatch(/^\| `window_blocked` \|/m);
    expect(errors).toMatch(/^\| `opener_lost` \|/m);
    expect(errors).toContain("same-origin-allow-popups");
  });
});

describe(`${GUIDE}: session execution`, () => {
  const guide = readShipped(GUIDE);

  it("documents the session execution contract: the envelope the session key signs", () => {
    const body = section(guide, /signature envelope/i);
    for (const term of [
      "authenticatorData",
      "37",
      "0x05",
      "clientDataJSON",
      '{"type":"webauthn.get","challenge":"',
      "23",
      "low `s`",
      "usePrecompiled",
    ]) {
      expect(body).toContain(term);
    }
  });

  it("documents the session execution contract: the five gas limits and their ceilings", () => {
    const body = section(guide, /gas/i);
    for (const term of [
      "callGasLimit",
      "verificationGasLimit",
      "preVerificationGas",
      "paymasterVerificationGasLimit",
      "paymasterPostOpGasLimit",
      "2,500,000",
      "2,000,000",
      "600,000",
      "POST /paymaster/{app_id}",
    ]) {
      expect(body).toContain(term);
    }
    expect(body).toMatch(/stub/i);
    expect(body).toMatch(/2,500,000 is provisional/);
    expect(body).toMatch(/replaced by a value measured on a real new account/);
  });

  it("documents the session execution contract: every refusal, its cause and what the App does", () => {
    const body = section(guide, /execution refusals/i);
    for (const term of [
      "consent_required",
      "out_of_policy",
      "budget_exhausted",
      "request_failed",
      "service_refused",
      "rate_limited",
      "call gas estimate unavailable",
      "session_nonce_conflict",
      "cause",
      "rpcCode",
      "dataCode",
    ]) {
      expect(body).toContain(term);
    }
    const errors = readShipped("docs/errors.md");
    expect(errors).toMatch(/^\| `out_of_policy` \|/m);
    expect(errors).toMatch(/^\| `budget_exhausted` \|/m);
  });

  it("documents the demo's exact App, calls and lifetime", () => {
    const body = section(guide, /demo/i);
    for (const term of [
      "app_8908941315934a06b738c6804ce26132",
      "http://localhost:5173/",
      "20994",
      "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E",
      "transfer(account, 0)",
      "0xcd78874E6625557C3C50891969ac1040DE26E097",
      "deposit(0, account)",
      "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
      "86400",
    ]) {
      expect(body).toContain(term);
    }
  });

  it("documents what stays partial or deferred", () => {
    const body = section(guide, /deferred/i);
    expect(body).toContain("Stage 2b");
    expect(body).toContain("0.10.0 default is deferred");
    expect(body).toMatch(/redirect/i);
    expect(body).toMatch(/messages/i);
    expect(body).toMatch(
      /trusts the nine reviewed modules of chain `20994` and of no other\s+chain/,
    );
    expect(guide).not.toMatch(/table[^.]*\bempty\b|trusts no module/i);
  });

  it("documents the 2026-12-15 testnet result: what it covered and what it left uncovered", () => {
    expect(guide).not.toMatch(/pending integration|real integration is pending/i);
    expect(guide).toContain("A testnet procedure ran on 2026-12-15");
    const body = section(guide, /testnet result/i);
    const [covered = "", uncovered = ""] = body.split(/^Uncovered:$/m);
    for (const term of [
      "2026-12-15",
      "`20994`",
      "`2ce6831f`",
      "#266 and #267",
      "`b4ccd12e`",
      "`session_gas_limit_exceeded`",
      "2,000,000",
      "block 45339463",
      "block 45339473",
      "blocks 45339658 and 45339664",
      "**A lost consent answer.**",
      "block 45339942",
      "**A lost Session key.**",
      "`out_of_policy`",
      "explicit permission",
      "**Logout.**",
      "**Login again.**",
      "**A 15-minute grant.**",
      "same instant",
      "block 45347746",
      "**Expiry.**",
      "**Inclusion windows.**",
      "iOS Simulator",
      "block 45354468, status 1",
      "factory path did not run",
    ]) {
      expect(covered).toContain(term);
    }
    for (const term of [
      "**A new account's first operation.**",
      "2,500,000",
      "**A real iPhone.**",
      "**Ending a grant without logging out.**",
      "no public API",
      "**Live consent refusals.**",
      "fakes only",
      "**Service session expiry in real time.**",
    ]) {
      expect(uncovered).toContain(term);
    }
    expect(body).toMatch(/offline fixtures?/i);
    expect(body).toMatch(/not (a )?chain (proof|receipt)/i);
    // The one 32-byte hash is the recorded iOS receipt; any other would read as an unsent operation.
    expect(guide.match(/0x[0-9a-f]{64}/gi)).toEqual([
      "0xf4bc98cf653d565b19d7870d88ef1ccbde89eebdb97e33bb8ebf56510c27b121",
    ]);
  });
});

describe("the documents beside the guide", () => {
  it("README.md links to the session key guide and names none of its options", () => {
    const readme = readShipped("README.md");
    expect(readme).toContain("session-keys-stage-2a.md");
    for (const option of ["sessionKeys", "redirectUri", "walletLoginUrl"]) {
      expect(readme).not.toContain(option);
    }
  });

  it("docs/experimental.md lists the three opt-in options", () => {
    const experimental = readShipped("docs/experimental.md");
    for (const option of ["sessionKeys", "redirectUri", "walletLoginUrl"]) {
      expect(experimental).toContain(option);
    }
  });

  it("docs/errors.md names consent_required and unsupported_host", () => {
    const errors = readShipped("docs/errors.md");
    expect(errors).toContain("consent_required");
    expect(errors).toContain("unsupported_host");
  });
});

describe("the documents that state privyClientId's requirement", () => {
  it("ADR 0009 does not keep privyClientId's type required", () => {
    const adrFile = path.join(REPO_ROOT, "docs/adr/0009-opt-in-wallet-login.md");
    const adr = existsSync(adrFile) ? readFileSync(adrFile, "utf8") : "";
    expect(adr).toContain("privyClientId");
    expect(adr).not.toMatch(/type stays required/);
  });

  it("docs/configuration.md says privyClientId may be left out with sessionKeys on", () => {
    const configuration = readShipped("docs/configuration.md");
    const paragraph = configuration
      .split(/\n\n/)
      .find((part) => part.startsWith("**`privyClientId`**"));
    expect(paragraph ?? "").toContain("sessionKeys");
    expect(configuration).toContain("session-keys-stage-2a.md");
    expect(configuration).not.toContain(
      "Only `appId`, `privyClientId` and `network` are required;",
    );
  });
});

/** The runner's scenario groups, read from its `MANIFEST` literal without running it. */
function runnerGroups(): string[] {
  const runner = readShipped("test/browser/sessionKeys.runner.mjs");
  const manifest = runner.match(/export const MANIFEST = \{([\s\S]*?)\n\};/)?.[1] ?? "";
  return [...manifest.matchAll(/^ {2}"?([a-z-]+)"?: \[/gm)].map((match) => match[1] ?? "");
}

/** The `- name:` steps of a workflow job, in order, each as its own text. */
function workflowSteps(workflow: string): string[] {
  return workflow.split(/\n(?= {6}- )/).slice(1);
}

describe("the session key browser scenarios", () => {
  const manifest = JSON.parse(readShipped("package.json") || "{}") as {
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const script = manifest.scripts?.["test:session-keys-browser"] ?? "";

  it("are the six groups the runner's manifest names", () => {
    expect(runnerGroups()).toEqual([
      "durable",
      "isolation",
      "login",
      "credentials",
      "fail-closed",
      "matrix",
    ]);
  });

  it("run every group from the package's test:session-keys-browser script, failing on any", () => {
    expect(script).toContain("test/browser/sessionKeys.runner.mjs");
    for (const group of runnerGroups()) {
      expect(script).toMatch(new RegExp(`--group ${group}(?![\\w-])`));
    }
    // A group's failure, or a required skip it reports as exit 1, must fail the script.
    expect(script).not.toMatch(/\|\||;|\btrue\b|--passWithNoTests/);
  });

  it("pin playwright 1.65.1 and vite 6.4.3 as the package's own dev dependencies", () => {
    expect(manifest.devDependencies?.playwright).toBe("1.65.1");
    expect(manifest.devDependencies?.vite).toBe("6.4.3");
  });

  it("run in CI after the build, with Chromium installed, and cannot be skipped by an error", () => {
    const workflowFile = path.join(REPO_ROOT, ".github/workflows/ci.yml");
    const steps = workflowSteps(existsSync(workflowFile) ? readFileSync(workflowFile, "utf8") : "");
    const at = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step));
    const build = at(/run: pnpm exec turbo run build/);
    const install = at(/playwright install[^\n]*chromium/);
    const browser = at(/run: pnpm --filter @fluent\.xyz\/connect run test:session-keys-browser/);
    expect(browser).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(build);
    expect(browser).toBeGreaterThan(install);
    expect(steps[browser]).not.toContain("continue-on-error");
  });

  it("are not Vitest files: the package's Vitest config excludes test/browser", () => {
    expect(readShipped("vitest.config.ts")).toMatch(/exclude:[^\n]*"test\/browser\/\*\*"/);
  });
});
