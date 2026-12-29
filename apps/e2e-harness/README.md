# E2E harness

The real `FluentWidget` in a real browser, driven by Playwright. Nothing on this page reaches
Privy or a network:

- **Privy** is `src/fakePrivy.tsx`, passed through the widget's `privyAdapter` prop. Email login
  takes any address and the code `123456`; the Signer is a viem account on Anvil's first
  development key, so its signatures are real.
- **The network** is `e2e/fakeNetwork.ts`, installed with `page.route` by every test: the Fluent
  RPC, `fluent-connect-service`, prices, FluentScan and Sepolia. A request to a host it does not
  fake is aborted and fails the test, so a new endpoint cannot slip in unnoticed.

## Running it

```bash
pnpm --filter @fluent.xyz/connect build          # the harness uses the built stylesheet
pnpm --filter app-e2e-harness exec playwright install chromium   # once per machine
pnpm --filter app-e2e-harness test:e2e
```

`pnpm --filter app-e2e-harness test:e2e --ui` opens Playwright's UI mode, and
`--headed` shows the browser. CI runs `pnpm exec turbo run test:e2e --filter=app-e2e-harness`
against the production build, and uploads the HTML report with a trace of every failed test.

## Starting state

The query string picks the state the page starts in, and a `Given` step picks the query string:

- `/` — signed out (`Given the person is signed out`).
- `/?signedInAs=<email>` — that person is already signed in and their Signer exists, as after a
  page reload (`Given the person is signed in`).

A step changes what the fake network answers before the step that navigates, for example
`network.settings.quick_sign = false`, and a later step reads back what the widget sent with
`network.callsTo("PATCH", "/me/settings")`.

## Writing a test

A test is a Gherkin scenario. `playwright-bdd` turns every feature file into a Playwright spec
under `.features-gen/`, which is not committed, and Playwright runs those; `test:e2e` does both.

- Add the scenario to `e2e/features/<flow>.feature`. It says what a person does and sees, in the
  terms of `GLOSSARY.md`, and names no selector: `When they turn Quick sign off`, not a click on a
  switch.
- A step that no file in `e2e/steps/` defines stops `bddgen`, which prints the definition to
  paste. Reuse an existing step before writing a new one; a step takes its values as `{string}`
  arguments, a table or a doc string.
- Import `Given`, `When`, `Then` and `expect` from `e2e/fixtures.ts`, not from `playwright-bdd`
  or `@playwright/test`: they carry the fixture that installs the fake network and fails the
  scenario on an unfaked host.
- Find elements the way a person does: by role and accessible name, then by label. The drawer and
  the sign-in dialog rename themselves per step, so `fixtures.ts` finds them by `data-slot`.
- Vitest never runs these files, and Playwright never runs a `.test.ts` file.

## The installed SDK

`e2e/features/presentation/installed-sdk.feature` drives a different page: an external App on the
packed `@fluent.xyz/connect` tarball, installed with the SDK's public entry and stylesheet only.
`playwright.presentation.config.ts` runs it, and `test:e2e` runs it after the scenarios above:

```bash
pnpm --filter app-e2e-harness exec bddgen -c playwright.presentation.config.ts
pnpm --filter app-e2e-harness exec playwright test -c playwright.presentation.config.ts
```

Its global setup is `packages/connect/test/presentationArtifactHarness.ts`. It stages the working
tree in the OS temp directory, packs the SDK there, installs the tarball into a copy of
`packages/connect/test/fixtures/presentation-consumer`, builds it with Vite and serves it on a free
port of 127.0.0.1; nothing builds or installs in the checkout, and the run fails if the checkout's
`dist/` trees, manifests or lockfile change. It starts no dev server, so it does not need port
5190. The App gets a copy of `src/fakePrivy.tsx`, and the scenarios fake the network with
`e2e/fakeNetwork.ts` through `e2e/fixtures.ts`, with Quick sign off so every signature goes through
the Review. Its steps are in `e2e/steps/presentation/`, and `bddgen` writes its specs into
`.cache/features-gen-presentation/`, outside `.features-gen/`, so neither config runs the other's.

## The published SDK

`e2e/features/published/published-sdk.feature` drives projects that install the published
`@fluent.xyz/connect` from npm, at the version `skills/fluent-connect-sdk/references/wallet-login.md`
pins: a React + Vite starter with Wallet login, an existing Vite project and an existing Next.js
App Router project that gained it, and a Vite project that keeps its Direct login.
`playwright.published.config.ts` runs it, and `test:e2e` runs it last:

```bash
pnpm --filter app-e2e-harness exec bddgen -c playwright.published.config.ts
pnpm --filter app-e2e-harness exec playwright test -c playwright.published.config.ts
```

Its global setup is `packages/connect/test/publishedSdkHarness.ts`. It copies
`packages/connect/test/fixtures/published-sdk`, a pnpm workspace with its own lockfile, into the OS
temp directory, installs it frozen and builds each project there; nothing installs in the checkout.
A scenario starts the servers it needs on free loopback ports and stops them after it, and the
scenarios run on one worker because they share that copy. The service and the wallet login page
are the `Service` and `Wallet` fakes of `packages/connect/test/browser/sessionKeys.runner.mjs`, so
its steps in `e2e/steps/published/` carry their own fixture instead of `e2e/fixtures.ts`. A new
pin changes the projects' `package.json` files and their lockfile together.

## Opening it by hand

`pnpm --filter app-e2e-harness dev` serves it on http://localhost:5190. Without Playwright's
routes the requests go to the real testnet: the Fluent ID still resolves, because it is read from
the chain, but `fluent-connect-service` refuses the fake Privy tokens. The page is for tests and
for looking at a state a test reached, not for trying the widget out.
