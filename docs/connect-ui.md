# `@fluent.xyz/connect-ui`

`@fluent.xyz/connect-ui` is the Presentation package: the wallet's buttons, field, label,
spinner, connect view and Review dialog, the provider that scopes their styles, and the compiled
stylesheet with the Fluent Inter fonts. It lives in `packages/connect-ui`, is versioned and
published on its own, and holds no auth, wallet, signing or network code: the caller owns every
state a component shows and acts on every callback it raises
([ADR 0010](adr/0010-the-wallet-presentation-package-is-independent.md)).

It is an internal Fluent package with no compatibility promise. Builders integrating Fluent
Connect use `@fluent.xyz/connect`, which does not depend on this package.

## Package contract

The root entry exports seven components and their Props types, and nothing else:

| Component | Props type | What it renders |
| --- | --- | --- |
| `FluentButton` | `FluentButtonProps` | A native `<button>` (an `<a>` with `href`) in the `default`, `outline`, `secondary`, `ghost`, `destructive` or `link` variant; the ref reaches the element, and `disabled` is the native attribute |
| `FluentField` | `FluentFieldProps` | A labelled native `<input>`; `label` is required, and an `error` sets `aria-invalid="true"` and describes the input with an `alert` |
| `FluentLabel` | `FluentLabelProps` | A native `<label>` that names the control `htmlFor` gives |
| `FluentSpinner` | `FluentSpinnerProps` | A spinning icon with the `status` role named "Loading" |
| `FluentConnectView` | `FluentConnectViewProps` | The connect screen's layout: the brand image, a status line, one button per Auth method in the caller's order, an optional email form, an error in the `alert` role and the caller's children |
| `FluentReviewDialog` | `FluentReviewDialogProps` | A modal Review: eyebrow, title, signing account, body, footnote, Close, Cancel and confirm |
| `FluentUiProvider` | `FluentUiProviderProps` | The style scope around its children, and the portal root and top layer the Review renders into |

`FluentConnectView` calls `onSelectMethod(id)` with a method's `id`, `onEmailChange(value)` on
each edit and `onEmailSubmit()` on submit. While `pending` is true every method and the email form
are disabled, and nothing is submitted.

`FluentReviewDialog` renders while it is mounted: the caller mounts it to open it and unmounts it
to close it. Close, Cancel and a click on the backdrop call `onCancel`. The confirm button's text
is `confirmLabel`, "Confirm and sign" by default. `confirmDisabled` disables it natively, so it
takes no focus and delivers no click. `onConfirm` receives the button's React click event: its
`event.nativeEvent.isTrusted` is false for a click a script made with `element.click()`, so a
signing caller can tell such a click apart. The package itself reads no activation. Inside a `FluentUiProvider` the Review renders into the
provider's `dialog[data-fluent-top-layer]` and holds it open with `showModal()`, so an App's own
modal dialog cannot cover it and Tab stays inside it.

`provenance.json` in the package names the SDK commit and the source files each component, style
and font was derived from, with each source's SHA-256 at that commit.

## Installation

A consumer installs one produced tarball, `fluent.xyz-connect-ui-0.1.0.tgz` for version 0.1.0,
pinned by its exact version and integrity: the published `@fluent.xyz/connect-ui@0.1.0`, or an
immutable artifact URL, with the SHA-512 `integrity` of the pin manifest recorded in the
consumer's lockfile. A semver range, `latest`, a branch URL, a workspace link or a source alias is
never a valid way to consume it. A consumer requires the exact version and integrity before
UI_BASE consumption, UI_BASE being the wallet surfaces built on this package: its intake checks
the installed integrity against the pin manifest and the exported names against the contract
above.

```jsonc
// package.json of a consumer
{ "dependencies": { "@fluent.xyz/connect-ui": "0.1.0" } }
```

The package's peers are `react` and `react-dom` 18 or later. Its runtime dependencies are
`@base-ui/react`, `class-variance-authority`, `clsx`, `lucide-react` and `tailwind-merge`.

## CSS and provider setup

Import the stylesheet once and render the components inside one `FluentUiProvider`:

```tsx
import { FluentButton, FluentUiProvider } from "@fluent.xyz/connect-ui";
import "@fluent.xyz/connect-ui/styles.css";

export function App() {
  return (
    <FluentUiProvider>
      <FluentButton type="button">Continue</FluentButton>
    </FluentUiProvider>
  );
}
```

`styles.css` is compiled: it has no `@import` and needs no Tailwind setup in the consumer. Every
rule is scoped under `.fluent-root`, so a class outside the provider is not styled by it. Its
`@font-face` rules load the Fluent Inter woff2 files packed beside it, which a bundler serves
from the App's own origin. The package's JavaScript imports no stylesheet.

`FluentUiProvider` appends a `[data-fluent-portal-root]` element and a closed
`dialog[data-fluent-top-layer]` to `document.body` on mount and removes both on unmount, an open
Review with them.

## Compatibility and updates

The package makes no compatibility promise: any version may change or remove any export, prop,
class or style. It is versioned independently of `@fluent.xyz/connect`, starting at 0.1.0, and a
consumer moves to a new version only by pinning that version and its integrity again and
rechecking its own use against the new contract. The SDK widget is the one consumer inside this
repository: it bundles the package from the workspace instead of pinning a tarball, as "SDK
widget adoption" below describes.

## Build, pack and verify

From the repository root:

| Command | What it does |
| --- | --- |
| `pnpm --filter @fluent.xyz/connect-ui run build` | Builds `dist/index.js`, `dist/index.d.ts`, `dist/styles.css` and `dist/fonts/` |
| `pnpm --filter @fluent.xyz/connect-ui run typecheck` | Typechecks the source, the scripts and the tests |
| `pnpm --filter @fluent.xyz/connect-ui run test` | Checks the exported names and these docs, and that exactly the SDK and the three demos that read its source declare the package, that only the SDK's presentation modules and build configuration name it, by its public entries, that nothing copies or aliases its source, and that the package reaches no SDK, auth or controller code |
| `pnpm --filter @fluent.xyz/connect-ui run lint:pack` | Builds the package and validates it with publint and are-the-types-wrong |
| `pnpm --filter @fluent.xyz/connect-ui run pack:pin --out-dir <dir>` | Builds into a fresh staging directory, leaving `dist/` untouched, packs the tarball and writes its pin manifest into `<dir>`, a path relative to `packages/connect-ui` |
| `pnpm --filter @fluent.xyz/connect-ui run verify:pin --manifest <pin.json> --tarball <tgz>` | Checks a tarball against its pin manifest; exits 1 naming each mismatch |
| `pnpm --filter @fluent.xyz/connect-ui run test:artifact` | Packs the package and checks the tarball, the pin, `provenance.json` and the dependency graph |
| `pnpm --filter @fluent.xyz/connect-ui run test:consumer-browser` | Installs the tarball in an external App against a committed lockfile, builds it with Vite and runs it in Chromium |

`pack:pin` writes `fluent.xyz-connect-ui-0.1.0.tgz` and `fluent.xyz-connect-ui-0.1.0.pin.json`.
The pin manifest records the package name and version, the tarball's file name, SHA-256 and
SHA-512 `integrity`, the Git commit, tree and dirty state it was packed from, the branch's
upstream, the packed dependency ranges and the licenses the tarball carries. A change to any packed
file changes the tarball's bytes and so its digests. `verify:pin` refuses a tarball whose
bytes, name, version or dependencies differ from the manifest, and a manifest whose source
identity is not the repository's: a commit other than `HEAD`, or a tree, dirty state or upstream
other than the ones Git gives now. A pin therefore verifies only in the working directory state it
was packed from.

Before it writes anything, `pack:pin` refuses an `--out-dir` whose output would land in the source
it records: Git metadata, the work tree's root or any directory of it that Git does not ignore
itself, an output name Git does not ignore, or a directory where Git tracks a file of an output's
name. It judges the directory and each output file both where they are named and where they really
are, every existing symlink followed, so neither a link into the source nor a tracked link out of
it is written through. Write the artifact to an OS temp directory, such as
`--out-dir "$(mktemp -d)"`, or to a Git-ignored directory of the work tree, such as
`--out-dir tmp/pack`, which is `packages/connect-ui/tmp/pack`. Either way the work tree stays as it
was, so the pin's commit, tree and dirty state describe the source alone.

`scripts/check-dependency-graph.ts <packageDir>` follows every file the package's exports name
through its imports and refuses any import outside the allowlist (`react`, `react-dom`,
`@base-ui/react`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`), a source
alias, a relative import leaving the package, and any auth, wallet, network, analytics or SDK
package in the installed dependency closure. `test:artifact` runs it on the package, and
`test:consumer-browser` on the copy the external App installed.

The external App is `packages/connect-ui/test/consumer`, with its own committed `pnpm-lock.yaml`.
A freshly packed tarball has new bytes whenever a packed file changes, so the integrity that
lockfile records for it goes stale; letting pnpm repair it would re-resolve the lockfile and move
unrelated packages. `test:consumer-browser` therefore copies the App outside the repository with
the tarball in its `vendor/` directory, and `test/consumerLock.ts` checks the tarball's bytes
against the pin manifest and its packed `package.json` against the package's name, version,
engines, peers and runtime dependencies, and against the lockfile's own entries. It then changes
one value in the copy's lockfile, the vendored package's `resolution.integrity`, and refuses a
tarball or lockfile that would need more. The test installs with
`pnpm install --frozen-lockfile --store-dir <dir>` from an empty store of its own, removes
`node_modules` and reinstalls from the same store with `--offline`; either install fails the test
if it changes the prepared lockfile. This preparation is routine and never writes the committed
lockfile.

Changing the App's dependencies is deliberate fixture maintenance. A change to its
`package.json` needs a new `pnpm-lock.yaml`: pack the package, copy the App outside the repository
with the tarball in its `vendor/` directory, run `pnpm install` there and copy the lockfile back.

## Publication handoff

Agents prepare and verify the tarball and the pin manifest; they never publish. Publication is a
user action:

1. After review and merge into `main`, the user packs from the merged commit with `pack:pin`, or
   verifies with `verify:pin` that a supplied tarball and manifest name that commit.
2. The user publishes that tarball to the chosen registry channel or an immutable artifact
   location. Merging publishes nothing, and the release workflow of `@fluent.xyz/connect` does not
   publish this package.
3. The user records the artifact's immutable locator, exact version, source commit, SHA-512
   integrity and SHA-256 digest in the dependency handoff that consumers read.

A rebuilt tarball has new digests and needs the consumer checks again; bytes packed before the
merge are never recorded against another commit.

## SDK widget adoption

The SDK widget draws its Connect and Review presentation with this package (ADR 0012). It is the
package's one consumer inside this repository, and it consumes the package differently from an
external surface: it does not pin a tarball, it bundles the package's built entry.

Dependency and build order:

- `packages/connect/package.json` declares `"@fluent.xyz/connect-ui": "workspace:*"` under
  `devDependencies` only. The workspace link resolves the name to `packages/connect-ui`, and
  Turbo's `^build` builds the package before the SDK.
- `packages/connect/tsup.config.ts` lists the package in `noExternal`, so the SDK's `dist/` bundles
  its built `dist/index.js` by name. No alias or path reaches `packages/connect-ui/src`, and the
  published SDK installs no copy of the package: pnpm writes the devDependency's version into the
  packed manifest, and an App never installs devDependencies.
- `packages/connect/src/styles/globals.css` imports `@fluent.xyz/connect-ui/styles.css` before the
  SDK's own rules, so the SDK's utilities win where both style one element.
  `packages/connect/scripts/copy-presentation-fonts.mjs` copies the fonts beside the package's built
  stylesheet into the SDK's `dist/fonts`, where the stylesheet's relative URLs resolve.
- `apps/sdk-showcase`, `apps/storybook` and `apps/widget-preview` read the widget's source through
  aliases, so each declares the same `workspace:*` devDependency to build the package first. The
  other demos reach it through `@fluent.xyz/connect`.

The consumer and implementation map:

| Module | What it is now | Package component |
| --- | --- | --- |
| `packages/connect/src/components/ui/button.tsx` | forwards `Button` | `FluentButton` |
| `packages/connect/src/components/ui/label.tsx` | forwards `Label` | `FluentLabel` |
| `packages/connect/src/components/ui/spinner.tsx` | forwards `Spinner` | `FluentSpinner` |
| `packages/connect/src/components/ReviewDialog.tsx` | forwards the Review frame, named by `ariaLabel` and portalled into the widget's top layer | `FluentReviewDialog` |
| `packages/connect/src/components/ConnectBranches.tsx` | composes the panel-only view for `FluentBranch`; keeps the copy, the legal links and the wallet note | `FluentConnectView` |
| `packages/connect/src/components/InlineConnectModal.tsx` | composes the choice screen and the email and code inputs; keeps every method, state and callback | `FluentConnectView`, `FluentField` |

Every caller keeps importing these modules by their old paths. The widget's own portal container,
top layer, toast layer and nested overlays keep routing every overlay; the widget does not use
`FluentUiProvider`. Settling a Review and every auth and session decision stay with the widget's
controller. The SDK's Review frame passes the confirm click event to its caller and reads nothing
from it; the widget's signature Review does not read `isTrusted`.

Deleted duplicates, each shipped by this package instead:

- `packages/connect/src/styles/fonts.css`
- `packages/connect/src/styles/widget-base.css`
- `packages/connect/src/styles/fonts/inter-latin-ext-wght-normal.woff2`

Kept, because an unrelated reader still needs them:

- `packages/connect/src/styles/fonts/inter-latin-wght-normal.woff2` and
  `packages/connect/src/styles/fonts/LICENSE-Inter.txt`: the Recovery tool's build
  (`packages/connect/scripts/build-recovery-tool.mjs`) inlines the Latin face into its page.
- `packages/connect/src/assets/brand/fluent-logo.svg`: `packages/connect/src/assets/brandAssets.ts`
  imports it for the Account avatar.

Checks of the adoption:

- `packages/connect/test/presentationWiring.test.ts` reads this map, the build graph and the
  boundary between the presentation and the controller's signing authority.
- `packages/connect/test/presentationArtifact.test.ts` stages the working tree in the OS temp
  directory, packs the SDK there and installs the tarball into an external App
  (`packages/connect/test/fixtures/presentation-consumer`), which it typechecks and builds with
  Vite. It uses Node and pnpm only, so `pnpm exec turbo run test` runs it on every Node version CI
  uses, with no browser installed.
- The same App runs in Chromium as the Gherkin scenarios of
  `apps/e2e-harness/e2e/features/presentation/installed-sdk.feature`: Connect, the Review's
  refusals and confirmations, the host's styles and fonts, nested overlays and an App inside its
  own shadow root, at the reference widths. `test:e2e` of `apps/e2e-harness` runs them after the
  harness's own scenarios (`apps/e2e-harness/README.md`).

Release order: an SDK release carries the package's code inside its own `dist/`, so it needs no
separate package publication first. The SDK's maintainers' procedure is `RELEASING.md`; this
package's publication is a user action, as "Publication handoff" describes.
