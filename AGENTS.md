# fluent-connect-sdk

## What this repository is

An embeddable widget and SDK that gives builders a smart-account wallet experience on Fluent:
Direct login, account management, token balances and gas-sponsored execution. It is frontend
only; the HTTP service it calls is `fluent-connect-service`, a separate repository.

`GLOSSARY.md` is the glossary. Every concept this repository has is defined there, and that
definition's term is the only name for it in code, docs and UI copy. `docs/adr/` is the record of
the decisions a change must not contradict without a new ADR.

On a conflict, an ADR in `docs/adr/` wins over a rule in `docs/standards/`, and a `GLOSSARY.md`
term wins over any other word for its concept.

## Done means green

`.github/workflows/ci.yml` runs the first three on supported Node 22 and 24. The Node 24
lint job finishes before the browser and package jobs start:

```bash
pnpm exec turbo run build
pnpm exec turbo run typecheck
pnpm exec turbo run test
pnpm run lint
```

`pnpm run lint` runs `biome ci --error-on-warnings .`: it checks formatting and lint and writes no
file, and a Biome warning fails it as an error does. A `biome-ignore` comment names its rule and a
reason specific to the line it covers.
`pnpm run lint:fix` formats the repository and applies the lint fixes Biome marks safe; it never
applies an unsafe one.

On Node 24, CI also runs the widget's Gherkin scenarios in a separate browser job
(`apps/e2e-harness/README.md`):

```bash
pnpm exec turbo run test:e2e --filter=app-e2e-harness
```

One test file, once a `build` has produced the workspace packages' `dist/`:

```bash
pnpm --filter @fluent.xyz/connect exec vitest run src/core/config.test.ts
```

On Node 24, CI also runs `pnpm --filter @fluent.xyz/connect run lint:pack` (publint and
are-the-types-wrong) and `pnpm run test:release` (the release workflow and helper tests in
`scripts/release/`). A change to `packages/connect/package.json` runs the first, and a change to
`.github/workflows/` or `scripts/release/` the second. It runs
`pnpm --filter @fluent.xyz/connect-ui run lint:pack`, `test:artifact` and `test:consumer-browser`
too, the packed tarball and an external App using it in Chromium; a change to
`packages/connect-ui` runs them. Report the commands you ran and what they printed.

## Layout

- `packages/connect` is the SDK's published package, `@fluent.xyz/connect`: the widget, its hooks
  and the public entry `src/index.ts`. `src/internal.ts` is the Internal entry,
  `@fluent.xyz/connect/internal`, which promises nothing (ADR 0008).
- `packages/connect-ui` is the Presentation package, `@fluent.xyz/connect-ui`, published and
  versioned on its own with no compatibility promise (ADR 0010). The SDK widget is its one
  consumer in this repository and bundles its built entry (ADR 0012); `docs/connect-ui.md` is its
  contract, build, pin and publication handoff.
- `packages/connect-sdk` and `packages/registry` are private and bundled into it. A package
  reaches another by its package name, never through its `src` path.
- `apps/*` are demos: they import packages, and no package imports a demo.
- `skills/fluent-connect-sdk/` is the setup skill coding agents follow. The repository root is
  also its package for Claude Code (`.claude-plugin/`, with the scout in `agents/`), Codex
  (`.codex-plugin/`, `.agents/plugins/`) and Pi (the `pi` key of `package.json`, `pi/`). Each
  manifest's version, and the root `package.json` version, equal the skill's `metadata.version`;
  `packages/connect/test/agentPackages.test.ts` checks them.
- `config/*.env` holds non-secret demo config, loaded by `scripts/with-config.mjs`.
- `docs/adr/` holds the decisions, `docs/standards/` the coding rules the next section points to.
- `scripts/release/` holds the release helper that `.github/workflows/release.yml` runs, and its
  tests; `RELEASING.md` is the maintainers' procedure for versions and releases.
- `packages/connect/docs/` holds the builder guides, shipped in the package; the old one-file
  guide beside it is a stub that maps its sections there. `docs/api.md` is generated from the TSDoc by
  `pnpm --filter @fluent.xyz/connect docs:api`, and a test fails when it is stale.

## Standards

Each line below names the one file to read before writing that kind of change:

- Adding or changing a test, a fake or a fixture: `docs/standards/testing.md`.
- Adding, renaming or removing an export, a public error, a config option or a public type:
  `docs/standards/public-api.md`.
- Changing widget state, hooks, auth, session, User settings or asynchronous work in
  `packages/connect/src/widget` or `packages/connect/src/core`:
  `docs/standards/widget-runtime.md`.
- Changing behaviour a builder can observe, writing TSDoc, `README.md`, a guide in
  `packages/connect/docs/` or a comment, or adding or changing any JavaScript or TypeScript
  source line: `docs/standards/docs-and-comments.md`.

## Gotchas

- `import "./polyfills/buffer";` is the first statement of `packages/connect/src/index.ts`: the
  `Buffer` global must exist before any Privy or ZeroDev module runs. Nothing goes above it.
- `http://localhost:5173` is the only localhost origin Privy accepts for the demos, and Direct
  login happens in the App's own page, so a demo has to be served on that port and only one demo
  can run at a time.
- `@swapper-finance/deposit-sdk` stays in `server.deps.inline` in
  `packages/connect/vitest.config.ts`; Node's ESM resolver rejects its extensionless imports.
- `viem` and `@wagmi/connectors` are pinned in the root `package.json` under `pnpm.overrides`, so
  a version change belongs there and not in a package.
- Vitest runs the four projects `vitest.workspace.ts` lists; a test outside them never runs.
- `packages/connect/src/widget/kernelSignature.fork.test.ts` is skipped unless
  `FLUENT_KERNEL_SIGNATURE_TEST=1` is set; the `test:kernel-signature` script of
  `packages/connect` sets it.
- `packages/connect/test/agentPackages.fork.test.ts` installs the coding-agent package into the
  real `claude`, `codex` and `pi` and is skipped unless `FLUENT_AGENT_CLIENTS_TEST=1` is set; the
  `test:agent-clients` script of `packages/connect` sets it.

## Commits and pull requests

Every commit in this repository is `<type>(<scope>): <title>` when every file it changes belongs
to one direct child of `packages/` or `apps/` at the pull request's base, the scope being that
directory's name (`connect`, `registry`, `chess`). It is `<type>: <title>` otherwise: a change to
root-owned paths only, a docs-only change, a change spanning more than one such directory, and a
repo-wide change. The types are `feat`, `fix`, `docs`, `refactor`, `test` and `chore`. A title is
lowercase, imperative and carries no trailing period; a breaking public change marks its type
with `!`.

`main` is the trunk (ADR 0007). A pull request targets `main`, or a temporary `milestone/<name>`
branch that gathers one milestone's pull requests before it merges into `main`, and CI runs on both:
it starts from the branch it targets and stays small and coherent, and its body follows
`.github/pull_request_template.md`. Merging publishes nothing: a version reaches npm only when a
maintainer dispatches the release workflow for it on `main`, as `RELEASING.md` describes, and
nothing is released from a milestone branch. A red `main` is
fixed or reverted before further feature work. `devel` is a retired, read-only reference.

## Reviewing

A review applies every file in `docs/standards/` whose pointer trigger in the Standards section
the diff matches, and reports each breach on one line:

```
<file:line> | <rule ID> | <what>
```

for example:

```
packages/connect/src/widget/session.ts:88 | R2 | the token cache survives a new Fluent ID
```

What the four commands above already catch is not a review finding.
