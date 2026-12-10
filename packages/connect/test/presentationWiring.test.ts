// @vitest-environment node
/**
 * The widget renders its Connect and Review presentation through `@fluent.xyz/connect-ui`, the
 * Presentation package, reached by its package name and bundled into this package's build.
 *
 * `MIGRATION` below is the consumer and implementation map: each module that now forwards to or
 * composes the Presentation package, the legacy callers that keep importing it by its old path,
 * the duplicate sources the adoption deleted, and the sources the reference check keeps because
 * an unrelated reader still needs them. `docs/connect-ui.md` restates the map for a reader, and a
 * case below holds the two in step. Every case reads the repository as text or asks Turbo for its
 * task graph; nothing is faked.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const SDK_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = join(SDK_ROOT, "..", "..");
const UI_NAME = "@fluent.xyz/connect-ui";
const UI_ROOT = join(REPO_ROOT, "packages", "connect-ui");

/** The consumer and implementation map of the adoption, paths relative to the repository. */
const MIGRATION = {
  /** Private modules whose whole implementation is now the Presentation package's component. */
  forwarding: {
    "packages/connect/src/components/ui/button.tsx": "FluentButton",
    "packages/connect/src/components/ui/label.tsx": "FluentLabel",
    "packages/connect/src/components/ui/spinner.tsx": "FluentSpinner",
    "packages/connect/src/components/ReviewDialog.tsx": "FluentReviewDialog",
  },
  /** Private modules that compose Presentation package components with widget-owned content. */
  composition: {
    "packages/connect/src/components/ConnectBranches.tsx": ["FluentConnectView"],
    "packages/connect/src/components/InlineConnectModal.tsx": ["FluentConnectView", "FluentField"],
  },
  /** Duplicate sources the adoption deleted; the Presentation package ships their originals. */
  deleted: [
    "packages/connect/src/styles/fonts.css",
    "packages/connect/src/styles/widget-base.css",
    "packages/connect/src/styles/fonts/inter-latin-ext-wght-normal.woff2",
  ],
  /**
   * Sources kept although the Presentation package ships a copy: an unrelated reader needs each.
   * The Recovery tool's build inlines the Latin Inter face into its page, and the brand image is
   * imported by `assets/brandAssets.ts` for the Account avatar.
   */
  retained: {
    "packages/connect/src/styles/fonts/inter-latin-wght-normal.woff2":
      "packages/connect/scripts/build-recovery-tool.mjs",
    "packages/connect/src/styles/fonts/LICENSE-Inter.txt":
      "packages/connect/scripts/build-recovery-tool.mjs",
    "packages/connect/src/assets/brand/fluent-logo.svg":
      "packages/connect/src/assets/brandAssets.ts",
  },
} as const;

/** Each legacy module path and the callers that import it, every one of which stays. */
const CALLERS: Record<string, string[]> = {
  "ui/button": [
    "apps/storybook/src/bridging/BridgeWalletPicker.stories.tsx",
    "apps/storybook/src/bridging/SwapperOnRampDialog.stories.tsx",
    "apps/storybook/src/primitives/Button.stories.tsx",
    "apps/storybook/src/primitives/Dialog.stories.tsx",
    "apps/storybook/src/primitives/Drawer.stories.tsx",
    "apps/storybook/src/primitives/Tooltip.stories.tsx",
    "apps/widget-preview/src/BridgePreview.tsx",
    "apps/widget-preview/src/Customize.tsx",
    "packages/connect/src/bridge/BridgeForm.tsx",
    "packages/connect/src/bridge/BridgeWithdrawForm.tsx",
    "packages/connect/src/components/AddTokenForm.tsx",
    "packages/connect/src/components/DepositSwapActivityDetail.tsx",
    "packages/connect/src/components/Icon.test.tsx",
    "packages/connect/src/components/PrivateKeyExportPage.tsx",
    "packages/connect/src/components/SendTokenForm.tsx",
    "packages/connect/src/components/TransactionReviewScreen.tsx",
    "packages/connect/src/components/WalletMenuActionCard.tsx",
    "packages/connect/src/components/WalletMenuActivity.tsx",
    "packages/connect/src/components/ui/dialog.tsx",
    "packages/connect/src/components/ui/toast.tsx",
    "packages/connect/src/widget/components/SafeWaitNotice.tsx",
  ],
  "ui/label": [
    "apps/storybook/src/primitives/Label.stories.tsx",
    "apps/widget-preview/src/Customize.tsx",
    "packages/connect/src/components/ui/field.tsx",
  ],
  "ui/spinner": [
    "apps/storybook/src/primitives/Spinner.stories.tsx",
    "packages/connect/src/bridge/BridgeForm.tsx",
    "packages/connect/src/bridge/BridgeHistory.tsx",
    "packages/connect/src/bridge/BridgeWithdrawForm.tsx",
    "packages/connect/src/components/DepositSwapActivityDetail.tsx",
    "packages/connect/src/components/SendTokenForm.tsx",
    "packages/connect/src/components/SentTransferDetail.tsx",
    "packages/connect/src/components/WalletMenuActionCard.tsx",
    "packages/connect/src/components/WalletMenuActivity.tsx",
    "packages/connect/src/widget/components/SafeWaitNotice.tsx",
  ],
  ReviewDialog: [
    "apps/storybook/src/review/ReviewDialog.stories.tsx",
    "packages/connect/src/components/Icon.test.tsx",
    "packages/connect/src/components/SignatureReviewModal.tsx",
  ],
  ConnectBranches: [
    "apps/storybook/src/connect/FluentBranch.stories.tsx",
    "packages/connect/src/components/InlineConnectModal.tsx",
  ],
  InlineConnectModal: [
    "apps/storybook/src/connect/InlineConnectModal.stories.tsx",
    "packages/connect/src/widget/FluentWidgetContent.tsx",
  ],
};

/** Where each legacy module of `CALLERS` lives, without its extension. */
const LEGACY_PATHS: Record<string, string> = {
  "ui/button": "packages/connect/src/components/ui/button",
  "ui/label": "packages/connect/src/components/ui/label",
  "ui/spinner": "packages/connect/src/components/ui/spinner",
  ReviewDialog: "packages/connect/src/components/ReviewDialog",
  ConnectBranches: "packages/connect/src/components/ConnectBranches",
  InlineConnectModal: "packages/connect/src/components/InlineConnectModal",
};

/** Widget presentation the adoption does not replace; each keeps its own implementation. */
const UNRELATED = [
  "packages/connect/src/components/ui/field.tsx",
  "packages/connect/src/components/ui/dialog.tsx",
  "packages/connect/src/components/ui/drawer.tsx",
  "packages/connect/src/components/ui/toast.tsx",
  "packages/connect/src/components/TransactionReviewScreen.tsx",
  "packages/connect/src/components/SignatureReviewModal.tsx",
  "packages/connect/src/widget/portalContainer.tsx",
  "packages/connect/src/assets/brandAssets.ts",
];

/** The demos that read the widget's source and so need their own build edge to the package. */
const SOURCE_DEMOS = ["app-sdk-showcase", "app-storybook", "app-widget-preview"];

const read = (relative: string) => readFileSync(join(REPO_ROOT, relative), "utf8");
const exists = (relative: string) => existsSync(join(REPO_ROOT, relative));

/** Tracked and new files under `paths`, without the ones deleted from the working tree. */
function files(...paths: string[]): string[] {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...paths],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  return [...new Set(listed.split("\n").filter(Boolean))].filter(exists);
}

const isTest = (path: string) => /(^|\/)(test|e2e)\//.test(path) || /\.test\.tsx?$/.test(path);
const isSource = (path: string) => /\.(ts|tsx|mts|mjs|js|css|json)$/.test(path);

/** The module specifiers a source file imports or re-exports. */
function specifiers(text: string): string[] {
  return [
    ...text.matchAll(/\b(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g),
    ...text.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...text.matchAll(/@import\s+["']([^"']+)["']/g),
  ].map((match) => match[1] ?? "");
}

/** The names a source file imports from `module`. */
function importedNames(text: string, module: string): string[] {
  const escaped = module.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const pattern = new RegExp(
    `import\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*["']${escaped}["']`,
    "g",
  );
  return [...text.matchAll(pattern)].flatMap((match) =>
    (match[1] ?? "")
      .split(",")
      .map(
        (part) =>
          part
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)[0] ?? "",
      )
      .filter(Boolean),
  );
}

describe("the SDK reaches the Presentation package by its name", () => {
  it("declares it as a workspace devDependency only, so its build orders before the SDK's", () => {
    const manifest = JSON.parse(read("packages/connect/package.json"));
    expect(manifest.devDependencies?.[UI_NAME]).toBe("workspace:*");
    expect(manifest.dependencies?.[UI_NAME]).toBeUndefined();
    expect(manifest.peerDependencies?.[UI_NAME]).toBeUndefined();
    expect(manifest.optionalDependencies?.[UI_NAME]).toBeUndefined();
  });

  it("links the package name into the SDK's own dependencies, to the workspace package", () => {
    // The SDK's own link, the one its build, its tests and its type check resolve the name through.
    const link = join(SDK_ROOT, "node_modules", "@fluent.xyz", "connect-ui");
    expect(existsSync(link), `${link} is missing: install after declaring the dependency`).toBe(
      true,
    );
    expect(realpathSync(link)).toBe(realpathSync(UI_ROOT));
  });

  it("bundles the package's built entry and aliases none of its source", () => {
    const config = read("packages/connect/tsup.config.ts");
    const noExternal = config.match(/noExternal:\s*\[([^\]]*)\]/)?.[1] ?? "";
    expect(noExternal).toContain(`"${UI_NAME}"`);
    const external = config.match(/const external = \[([^\]]*)\]/)?.[1] ?? "";
    expect(external).not.toContain(UI_NAME);
    expect(config).not.toMatch(/connect-ui\/src/);
    expect(config).not.toMatch(/["']@fluent\.xyz\/connect-ui["']\s*:/);
  });
});

describe("the consumer and implementation map", () => {
  it("forwards each legacy primitive and the Review frame to the package's component", () => {
    for (const [path, component] of Object.entries(MIGRATION.forwarding)) {
      expect(exists(path), `${path} must stay: its callers import it by that path`).toBe(true);
      const text = read(path);
      expect(importedNames(text, UI_NAME), path).toContain(component);
    }
  });

  it("composes the Connect presentation from the package's components", () => {
    for (const [path, components] of Object.entries(MIGRATION.composition)) {
      const names = importedNames(read(path), UI_NAME);
      for (const component of components) expect(names, path).toContain(component);
    }
  });

  it("keeps no second implementation of the migrated presentation in the SDK", () => {
    const button = read("packages/connect/src/components/ui/button.tsx");
    expect(button).not.toMatch(/class-variance-authority|cva\(|linkVariants/);
    expect(read("packages/connect/src/components/ui/label.tsx")).not.toMatch(/<label\b/);
    expect(read("packages/connect/src/components/ui/spinner.tsx")).not.toMatch(/Loader2Icon/);

    const review = read("packages/connect/src/components/ReviewDialog.tsx");
    expect(review).not.toMatch(/role="dialog"|role="presentation"|Signing account|<Button\b/);

    const branches = read("packages/connect/src/components/ConnectBranches.tsx");
    expect(branches).not.toMatch(/Recommended|before:\[mask|bg-\[linear-gradient|via-white\/15/);

    const modal = read("packages/connect/src/components/InlineConnectModal.tsx");
    expect(modal).not.toMatch(/buttonVariants|<button\b|<input\b|<Label\b/);
    expect(specifiers(modal)).not.toContain("./ui/label");
    expect(specifiers(modal)).not.toContain("../assets/brand/fluent-logo.svg");

    // Each style of the package's components lives in one place: the package's source.
    const sdkSources = files("packages/connect/src").filter((path) => !isTest(path));
    for (const marker of ["group/button inline-flex", "before:[mask:linear-gradient(to_right"]) {
      const owners = sdkSources.filter((path) => read(path).includes(marker));
      expect(owners, `SDK sources holding "${marker}"`).toEqual([]);
    }
  });

  it("names no buttonVariants anywhere in the SDK's or the demos' source", () => {
    const sources = files("packages/connect/src", "apps").filter(
      (path) => !isTest(path) && isSource(path),
    );
    expect(sources.filter((path) => read(path).includes("buttonVariants"))).toEqual([]);
  });

  it("imports the package only in the mapped modules and the SDK stylesheet", () => {
    const allowed = new Set<string>([
      ...Object.keys(MIGRATION.forwarding),
      ...Object.keys(MIGRATION.composition),
      "packages/connect/src/styles/globals.css",
    ]);
    const sources = files(
      "packages/connect/src",
      "packages/connect-sdk",
      "packages/registry",
      "apps",
    )
      .filter((path) => !isTest(path) && isSource(path) && !path.endsWith("package.json"))
      .filter((path) => specifiers(read(path)).some((spec) => spec.startsWith(UI_NAME)));
    expect(sources.filter((path) => !allowed.has(path))).toEqual([]);
    for (const path of allowed) {
      if (!path.endsWith(".css")) {
        expect(
          specifiers(read(path)).filter((s) => s.startsWith(UI_NAME)),
          path,
        ).toEqual([UI_NAME]);
      }
    }
  });

  it("reaches no source path of the package, in code or in any build or alias configuration", () => {
    const sources = files(
      "packages/connect",
      "packages/connect-sdk",
      "packages/registry",
      "apps",
    ).filter((path) => !isTest(path) && isSource(path));
    const offenders = sources.filter((path) =>
      /connect-ui\/src|\.\.\/connect-ui\//.test(read(path)),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps every legacy caller on its old import path", () => {
    for (const [module, callers] of Object.entries(CALLERS)) {
      for (const caller of callers) {
        expect(exists(caller), `${caller} was deleted`).toBe(true);
        const target = LEGACY_PATHS[module];
        const reaches = specifiers(read(caller)).some((spec) =>
          spec.startsWith(".")
            ? normalize(join(dirname(caller), spec)).replace(/\.tsx?$/, "") === target
            : spec.endsWith(`/${module}`),
        );
        expect(reaches, `${caller} no longer imports ${module}`).toBe(true);
      }
    }
  });

  it("deletes the duplicate sources and leaves no reference to them", () => {
    for (const path of MIGRATION.deleted) expect(exists(path), `${path} still exists`).toBe(false);
    const sources = files("packages/connect", "apps").filter(
      (path) => !isTest(path) && isSource(path) && !path.endsWith(".md"),
    );
    // The retained Latin face is read by its own file path; the font directory as a whole, the
    // Latin Extended face and the two stylesheets have no reader left.
    const offenders = sources.filter((path) =>
      /widget-base\.css|["'/]fonts\.css|styles\/fonts\/inter-latin-ext|src\/styles\/fonts["']/.test(
        read(path),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps each retained source its unrelated reader still needs", () => {
    for (const [path, reader] of Object.entries(MIGRATION.retained)) {
      expect(exists(path), `${path} was deleted although ${reader} reads it`).toBe(true);
      expect(exists(reader)).toBe(true);
    }
    expect(read("packages/connect/scripts/build-recovery-tool.mjs")).toContain(
      "src/styles/fonts/inter-latin-wght-normal.woff2",
    );
    expect(read("packages/connect/src/assets/brandAssets.ts")).toContain("brand/fluent-logo.svg");
  });

  it("deletes no unrelated widget presentation", () => {
    for (const path of UNRELATED) expect(exists(path), `${path} was deleted`).toBe(true);
    // The compound field is the SDK's own fieldset family, not the package's labelled input.
    expect(read("packages/connect/src/components/ui/field.tsx")).toMatch(/<fieldset\b/);
  });

  it("is restated in docs/connect-ui.md", () => {
    const guide = read("docs/connect-ui.md");
    const start = guide.split("\n").findIndex((line) => line.trim() === "## SDK widget adoption");
    expect(start, 'docs/connect-ui.md has no "## SDK widget adoption" section').not.toBe(-1);
    const rest = guide.split("\n").slice(start + 1);
    const end = rest.findIndex((line) => /^##\s/.test(line));
    const section = rest.slice(0, end === -1 ? undefined : end).join("\n");
    const paths = [
      ...Object.keys(MIGRATION.forwarding),
      ...Object.keys(MIGRATION.composition),
      ...MIGRATION.deleted,
      ...Object.keys(MIGRATION.retained),
    ];
    for (const path of paths) expect(section, `the section does not name ${path}`).toContain(path);
    for (const component of Object.values(MIGRATION.forwarding))
      expect(section).toContain(component);
  });
});

describe("the SDK stylesheet", () => {
  it("composes the package's compiled stylesheet by its public entry, before the SDK's own rules", () => {
    const globals = read("packages/connect/src/styles/globals.css");
    const imports = specifiers(globals);
    expect(imports).toContain(`${UI_NAME}/styles.css`);
    expect(imports).not.toContain("./fonts.css");
    expect(imports).not.toContain("./widget-base.css");
    const ui = globals.indexOf(`"${UI_NAME}/styles.css"`);
    expect(ui).toBeGreaterThan(-1);
    expect(ui).toBeLessThan(globals.indexOf("@layer base {"));
    expect(ui).toBeLessThan(globals.indexOf("@tailwind utilities"));
  });

  it("ships the package's fonts beside the built stylesheet", () => {
    const manifest = JSON.parse(read("packages/connect/package.json"));
    const scripts = Object.values(manifest.scripts as Record<string, string>).join("\n");
    expect(scripts).toContain("copy-presentation-fonts.mjs");
    expect(scripts).not.toContain("src/styles/fonts");
  });
});

describe("the build graph", () => {
  let tasks: Array<{ taskId: string; dependencies: string[] }> = [];
  const byId = (id: string) => tasks.find((task) => task.taskId === id);
  /** Whether `id` reaches `target` through its dependencies. */
  const reaches = (id: string, target: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const task = byId(id);
    return Boolean(task?.dependencies.some((dep) => dep === target || reaches(dep, target, seen)));
  };

  beforeAll(() => {
    const json = execFileSync(
      "pnpm",
      ["exec", "turbo", "run", "build", "typecheck", "--dry=json"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    tasks = (JSON.parse(json) as { tasks: typeof tasks }).tasks;
  }, 120_000);

  it("builds the package before the SDK", () => {
    expect(byId("@fluent.xyz/connect#build")?.dependencies).toContain(`${UI_NAME}#build`);
  });

  it("builds the package before each demo that reads the widget's source", () => {
    for (const demo of SOURCE_DEMOS) {
      for (const task of ["build", "typecheck"]) {
        expect(byId(`${demo}#${task}`)?.dependencies, `${demo}#${task}`).toContain(
          `${UI_NAME}#build`,
        );
      }
    }
  });

  it("builds the package before every other demo's build and typecheck, through the SDK", () => {
    const demos = tasks
      .map((task) => task.taskId)
      .filter((id) => id.startsWith("app-") && /#(build|typecheck)$/.test(id));
    expect(demos.length).toBeGreaterThanOrEqual(20);
    expect(demos.filter((id) => !reaches(id, `${UI_NAME}#build`))).toEqual([]);
  });

  it("keeps the package's own graph free of the SDK", () => {
    const own = byId(`${UI_NAME}#build`);
    expect(own).toBeDefined();
    expect(own?.dependencies.filter((dep) => dep.startsWith("@fluent.xyz/"))).toEqual([]);
  });
});

/**
 * The controller modules that settle a signature: they ask for it, hold its Review open and resolve
 * or refuse it. The presentation only draws the Review and hands its events back.
 */
const SIGNING_AUTHORITY = [
  "packages/connect/src/widget/signRequest.ts",
  "packages/connect/src/widget/hooks/useSignatureReview.ts",
  "packages/connect/src/widget/hooks/useReviewPrompt.ts",
  "packages/connect/src/widget/reviewRejected.ts",
];

/** The modules the adoption made the Presentation package's: forwarding and composing. */
const PRESENTATION = [...Object.keys(MIGRATION.forwarding), ...Object.keys(MIGRATION.composition)];

/** Code without its comments, so a comment never counts as a dependency or a read. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** The repository path, without extension, a relative specifier of `from` names. */
const target = (from: string, spec: string) =>
  normalize(join(dirname(from), spec)).replace(/\.(tsx?|mjs|js)$/, "");

/**
 * Every way `sources` let the presentation take a share of the controller's signing authority, or
 * the authority depend on the presentation. A controller module may change in any other way.
 */
function boundaryDrift(sources: Record<string, string>): string[] {
  const drift: string[] = [];
  const authority = new Set(SIGNING_AUTHORITY.map((path) => path.replace(/\.tsx?$/, "")));
  const presentation = new Set(PRESENTATION.map((path) => path.replace(/\.tsx?$/, "")));
  for (const path of PRESENTATION) {
    const text = code(sources[path] ?? "");
    for (const spec of specifiers(text).filter((spec) => spec.startsWith("."))) {
      if (authority.has(target(path, spec))) drift.push(`${path} imports ${target(path, spec)}`);
    }
    if (
      /\bisTrusted\b|userActivation|FluentReviewRejectedError|signature_review_rejected/.test(text)
    ) {
      drift.push(`${path} judges an activation or settles a Review itself`);
    }
  }
  // The Review frame hands the controller's own handlers to the package's dialog, unwrapped.
  const frame = code(sources["packages/connect/src/components/ReviewDialog.tsx"] ?? "");
  for (const handler of ["onConfirm={onConfirm}", "onCancel={onCancel}"]) {
    if (!frame.includes(handler)) drift.push(`the Review frame does not pass ${handler}`);
  }
  for (const path of SIGNING_AUTHORITY) {
    for (const spec of specifiers(code(sources[path] ?? ""))) {
      if (
        spec.startsWith(UI_NAME) ||
        (spec.startsWith(".") && presentation.has(target(path, spec)))
      ) {
        drift.push(`${path} depends on the presentation through ${spec}`);
      }
    }
  }
  return drift;
}

/**
 * The regression suites that prove the controller's behaviour and its public locks. Each runs in
 * the normal test tasks: Vitest collects the first group, and the SDK's `test:session-keys-browser`
 * runs the browser scenarios through their runners. A suite may change and new ones may join; none
 * may stop running.
 */
const REGRESSIONS = {
  vitest: [
    "packages/connect/src/index.types.test.ts",
    "packages/connect/src/widget/FluentWidgetContent.test.tsx",
    "packages/connect/src/widget/FluentWidget.directLogin.test.tsx",
    "packages/connect/src/widget/FluentWidget.directLoginTimeout.test.tsx",
    "packages/connect/src/widget/FluentWidget.externalWalletTrigger.test.tsx",
    "packages/connect/src/widget/FluentWidget.fluentId.test.tsx",
    "packages/connect/src/widget/FluentWidget.fluentIdBesideWallet.test.tsx",
    "packages/connect/src/widget/FluentWidget.oauthRedirect.test.tsx",
    "packages/connect/src/widget/FluentWidget.quickSign.test.tsx",
    "packages/connect/src/widget/FluentWidget.renderBridge.test.tsx",
    "packages/connect/src/widget/FluentWidget.sessionKeysCompatibility.test.tsx",
    "packages/connect/src/widget/FluentWidget.signerPreparation.test.tsx",
    "packages/connect/src/widget/hooks/useReviewPrompt.test.ts",
    "packages/connect/src/widget/signRequest.signingMode.test.ts",
    "packages/connect/src/widget/reviewRejected.test.ts",
    "packages/connect/src/widget/portalContainer.test.tsx",
    "packages/connect/src/widget/topLayerElevator.test.ts",
    "packages/connect/src/widget/walletModalHost.test.ts",
    "packages/connect/test/closure.test.ts",
    "packages/connect/test/entryImport.node.test.ts",
    "packages/connect/test/exports.test.ts",
    "packages/connect/test/vendorMarkers.test.ts",
    "packages/connect/test/themeIsolation.node.test.ts",
  ],
  browser: {
    "packages/connect/test/browser/sessionKeys.browser.test.ts":
      "packages/connect/test/browser/sessionKeys.runner.mjs",
    "packages/connect/test/browser/sessionKeys.lifecycle.test.ts":
      "packages/connect/test/browser/sessionKeys.lifecycle.runner.mjs",
  },
};

/** Every regression suite of `REGRESSIONS` that `sources` no longer run in full. */
function unrunRegressions(
  sources: Record<string, string | undefined>,
  vitestConfig: string,
  scripts: string,
): string[] {
  const unrun: string[] = [];
  const skipped = /\b(describe|it|test)\.(skip|only|todo)\b/;
  for (const path of REGRESSIONS.vitest) {
    const text = sources[path];
    const name = path.split("/").at(-1) ?? path;
    if (text === undefined) unrun.push(`${path} is missing`);
    else if (skipped.test(code(text))) unrun.push(`${path} skips or narrows its cases`);
    else if (!/\.test\.tsx?$/.test(path) || path.includes("/test/browser/")) {
      unrun.push(`${path} is not a file Vitest collects`);
    } else if (vitestConfig.includes(name))
      unrun.push(`${path} is named by the Vitest configuration`);
  }
  for (const [path, runner] of Object.entries(REGRESSIONS.browser)) {
    const text = sources[path];
    const name = path.split("/").at(-1) ?? path;
    if (text === undefined) unrun.push(`${path} is missing`);
    else if (skipped.test(code(text))) unrun.push(`${path} skips or narrows its cases`);
    if (!sources[runner]?.includes(`"/${name}"`)) unrun.push(`${runner} does not load ${name}`);
    if (!scripts.includes(runner.replace("packages/connect/", ""))) {
      unrun.push(`no script of the SDK runs ${runner}`);
    }
  }
  return unrun;
}

describe("the controller keeps its authority and its regressions", () => {
  const sourcesOf = (paths: string[]) =>
    Object.fromEntries(paths.map((path) => [path, exists(path) ? read(path) : undefined]));
  const boundarySources = () =>
    sourcesOf([...PRESENTATION, ...SIGNING_AUTHORITY]) as Record<string, string>;
  const regressionSources = () =>
    sourcesOf([
      ...REGRESSIONS.vitest,
      ...Object.keys(REGRESSIONS.browser),
      ...Object.values(REGRESSIONS.browser),
    ]);
  const vitestConfig = () => read("packages/connect/vitest.config.ts");
  const scripts = () =>
    Object.values(
      JSON.parse(read("packages/connect/package.json")).scripts as Record<string, string>,
    ).join("\n");

  it("keeps signing authority in the controller and the presentation out of it", () => {
    for (const path of [...PRESENTATION, ...SIGNING_AUTHORITY])
      expect(exists(path), path).toBe(true);
    expect(boundaryDrift(boundarySources())).toEqual([]);
  });

  it("refuses presentation that takes a share of signing authority, and nothing else", () => {
    const sources = boundarySources();
    const changed = (path: string, change: (text: string) => string) =>
      boundaryDrift({ ...sources, [path]: change(sources[path] ?? "") });
    const review = "packages/connect/src/components/ReviewDialog.tsx";
    const button = "packages/connect/src/components/ui/button.tsx";
    const modal = "packages/connect/src/components/InlineConnectModal.tsx";
    const signRequest = "packages/connect/src/widget/signRequest.ts";
    const prompt = "packages/connect/src/widget/hooks/useReviewPrompt.ts";

    // A comment or an unrelated change in a controller module is not drift.
    expect(changed(signRequest, (text) => `// A note for the next reader.\n${text}`)).toEqual([]);
    expect(changed(prompt, (text) => `${text}\nexport const unrelated = 1;\n`)).toEqual([]);
    // Nor is a comment in the frame that names the event a caller may inspect.
    expect(
      changed(review, (text) => `// The caller may read nativeEvent.isTrusted.\n${text}`),
    ).toEqual([]);

    expect(
      changed(
        review,
        (text) =>
          `import { useSignatureReview } from "../widget/hooks/useSignatureReview";\n${text}`,
      ),
    ).toEqual([`${review} imports packages/connect/src/widget/hooks/useSignatureReview`]);
    expect(
      changed(
        modal,
        (text) => `import { createFluentSignApi } from "../widget/signRequest";\n${text}`,
      ),
    ).toEqual([`${modal} imports packages/connect/src/widget/signRequest`]);
    expect(
      changed(button, (text) => `${text}\nconst trusted = (event: Event) => event.isTrusted;\n`),
    ).toEqual([`${button} judges an activation or settles a Review itself`]);
    expect(
      changed(review, (text) =>
        text.replace(
          "onConfirm={onConfirm}",
          "onConfirm={(event) => event.nativeEvent.isTrusted && onConfirm(event)}",
        ),
      ),
    ).toEqual([
      `${review} judges an activation or settles a Review itself`,
      "the Review frame does not pass onConfirm={onConfirm}",
    ]);
    expect(
      changed(review, (text) => text.replace("onCancel={onCancel}", "onCancel={() => undefined}")),
    ).toEqual(["the Review frame does not pass onCancel={onCancel}"]);
    expect(
      changed(signRequest, (text) => `import { FluentButton } from "${UI_NAME}";\n${text}`),
    ).toEqual([`${signRequest} depends on the presentation through ${UI_NAME}`]);
    expect(
      changed(
        prompt,
        (text) => `import { ReviewDialog } from "../../components/ReviewDialog";\n${text}`,
      ),
    ).toEqual([`${prompt} depends on the presentation through ../../components/ReviewDialog`]);
  });

  it("runs every regression suite of the controller and its public locks", () => {
    expect(unrunRegressions(regressionSources(), vitestConfig(), scripts())).toEqual([]);
  });

  it("refuses a regression suite that stops running, and accepts one that changes or joins", () => {
    const sources = regressionSources();
    const config = vitestConfig();
    const all = scripts();
    const quickSign = "packages/connect/src/widget/FluentWidget.quickSign.test.tsx";
    const runner = "packages/connect/test/browser/sessionKeys.runner.mjs";

    expect(
      unrunRegressions(
        { ...sources, [quickSign]: `// A new note.\n${sources[quickSign]}` },
        config,
        all,
      ),
    ).toEqual([]);
    expect(
      unrunRegressions(
        { ...sources, "packages/connect/src/widget/later.test.ts": "it()" },
        config,
        all,
      ),
    ).toEqual([]);

    expect(unrunRegressions({ ...sources, [quickSign]: undefined }, config, all)).toEqual([
      `${quickSign} is missing`,
    ]);
    expect(
      unrunRegressions(
        {
          ...sources,
          [quickSign]: (sources[quickSign] ?? "").replace("describe(", "describe.skip("),
        },
        config,
        all,
      ),
    ).toEqual([`${quickSign} skips or narrows its cases`]);
    expect(
      unrunRegressions(
        sources,
        config.replace(
          '"test/browser/**"',
          '"test/browser/**", "**/FluentWidget.quickSign.test.tsx"',
        ),
        all,
      ),
    ).toEqual([`${quickSign} is named by the Vitest configuration`]);
    expect(
      unrunRegressions(
        {
          ...sources,
          [runner]: (sources[runner] ?? "").replaceAll(
            '"/sessionKeys.browser.test.ts"',
            '"/other.ts"',
          ),
        },
        config,
        all,
      ),
    ).toEqual([`${runner} does not load sessionKeys.browser.test.ts`]);
    expect(
      unrunRegressions(sources, config, all.replaceAll("test/browser/sessionKeys.runner.mjs", "")),
    ).toEqual([`no script of the SDK runs ${runner}`]);
  });

  it("leaves settling a signature to the caller: the package reads no activation itself", () => {
    const sources = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "packages/connect-ui/src"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
      },
    )
      .split("\n")
      .filter((path) => /\.(ts|tsx)$/.test(path) && existsSync(join(REPO_ROOT, path)));
    expect(sources.length).toBeGreaterThan(0);
    const code = (path: string) =>
      readFileSync(join(REPO_ROOT, path), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
    const readers = sources.filter((path) => /\bisTrusted\b|userActivation/.test(code(path)));
    expect(readers).toEqual([]);
  });
});
