# Storybook

The Storybook of the widget's components, rendered from `packages/connect/src` with no login, no
Widget account and no `fluent-connect-service`.

```bash
pnpm app:storybook                          # dev server on http://localhost:6006
pnpm --filter app-storybook build           # static Storybook in storybook-static/
pnpm --filter app-storybook test            # the render test
pnpm --filter app-storybook run test:stories # the stories as browser tests
```

## Deploy

Vercel serves the static Storybook on a public `*.vercel.app` URL and builds it through its own Git
integration; no CI workflow deploys it. The Vercel project is set up once, on this repository:

- The project's root directory is `apps/storybook`.
- The project's production branch is `main`, so each push to `main` rebuilds the public URL.
- The production URL is left outside Vercel's Deployment Protection, so it opens with no Vercel
  login.

Vercel reads the build from `vercel.json`: `installCommand` installs the whole workspace from the
root lockfile with `pnpm install --frozen-lockfile`, `buildCommand` runs this app's `build`
script (`storybook build`), and `outputDirectory` serves `storybook-static/`. The build needs no
package build first, because `vite.config.ts` aliases the workspace packages to their source. A
failed build leaves the last good deployment live, and Vercel reports the failure on the commit.

## How a story reaches a component

`vite.config.ts` aliases `@fluent.xyz/connect/internal/*` into `packages/connect/src`, as
`apps/widget-preview` does. These names are this app's aliases, not exports of the package: the
Storybook adds nothing to the root or the Internal entry. A story that needs another source file
adds its alias to `vite.config.ts` and the matching path to `tsconfig.json`.

`.storybook/preview.tsx` renders every story inside the widget's style scope, its Network context
(`testnet`) and its portal root, so overlays (dialogs, drawers, selects, tooltips, toasts) portal
where they do inside `<FluentWidget>`.

## Conventions

- **Title.** A story file's title is `<Group>/<Component>`: the group is the product area, the
  component its name. The primitives of `packages/connect/src/components/ui/` are under
  `Primitives/`, for example `Primitives/Button`.
- **AllStates.** Each component has one story exported as `AllStates` (its id ends in
  `--all-states`) and named after the component (`name: "Button"`). It shows the gallery: one panel
  per state, headed by the state's name and holding two `iframe`s side by side, `Desktop 1280` and
  `Mobile 390`, each opening that state's `· Desktop` or `· Mobile` story
  (`iframe.html?id=<story id>&viewMode=story`). Each frame lays the story out at its full width, so
  media queries follow the frame and not the window, then draws it at half size, cropped to what
  the story drew, with a link that opens the story at full size. Below the gallery it shows the
  live instance, the component as the file's `Playground` story draws it. `componentEntry` in
  `src/states.tsx` builds both from the same `states` record the other stories render and from the
  `Playground` story, so `AllStates` is written below `Playground`:

  ```tsx
  export const AllStates: Story = {
    name: "Button",
    tags: ["dev"],
    ...componentEntry(states, Playground),
  };
  ```
- **Playground.** Each component has one story named `Playground`, whose `args` set the
  component's props, so the Controls panel edits them live. Its
  `argTypes` give a select or a radio to a prop that takes one of a few values. A prop the
  component reads only on mount, such as `defaultOpen`, is left out: changing it would show
  nothing.
- **· Desktop and · Mobile.** Every other story shows one state at one width and comes in a pair:
  `<State> · Desktop` at 1280 px and `<State> · Mobile` at 390 px, the name set in the story's
  `name` field. Spread `DESKTOP` or `MOBILE` from `src/states.tsx` into the story to set its
  viewport. A state story has no `play` function, so each gallery frame shows the state as it
  loads.
- **Walks.** A screen may add walk stories: a pair `Walk: <walk> · Desktop` and
  `Walk: <walk> · Mobile` whose `play` function clicks through the screen as a person would. A walk
  is not a state: it has no panel in the gallery, and the browser tests run it at both widths.
- **Sidebar tags.** The meta sets `tags: ["!dev"]`, so no story of the file is listed in the
  sidebar, and the `AllStates` story sets `tags: ["dev"]`, which lists it back. Storybook shows a
  component whose only listed entry is one story as a single item under the component's name: the
  component entry below. The render test, the browser tests and direct links still reach every
  story. Write the name and tags literally: Storybook reads them from the source and does not follow
  a spread. No story carries `autodocs`, so the Storybook has no Docs page.
- **Accessibility rules.** A story that must break an axe-core rule disables it in
  `parameters.a11y.config.rules`, with a comment giving the reason beside the rule's id, for
  example:

  ```ts
  parameters: {
    a11y: {
      config: {
        // The trigger is a bare icon; its label comes from the surrounding row.
        rules: [{ id: "button-name", enabled: false }],
      },
    },
  },
  ```
- **Network stubs.** A story that requests a URL declares the answer in `parameters.stubs`, a list
  of `{ url, status?, body? }`, where `url` is a prefix of the requested URL and `body` is sent as
  JSON:

  ```ts
  export const LoadedDesktop: Story = {
    name: "Loaded · Desktop",
    ...DESKTOP,
    parameters: { stubs: [{ url: "https://example.invalid/tokens", body: { tokens: [] } }] },
    render: states.Loaded,
  };
  ```

  A `body` may be a function: it is called with each request, `{ url, body }` with the request's
  body parsed as JSON, and what it returns is sent, so one stub answers each JSON-RPC method on one
  RPC URL. Under the `withNetworkStubs` decorator a promise it returns is awaited, and one that
  never settles leaves the request unanswered, as a stalled node does. `src/serviceStubs.ts` holds
  the stubs of the services the widget reads: the testnet RPC (answering, failing or stalled), the
  bridge route's source chain RPC, the price feeds, the reputation families, the explorer and the
  bridge's history sources, all answering from `src/fixtures.ts`.
- **Privy and wagmi stubs.** A story of a component that reads Privy declares the Privy session in
  `parameters.privy` under the `withPrivyStub` decorator of `src/privyStub.tsx`, which serves the
  hooks through the widget's own seam, `FluentPrivyProvider` with an `adapter`, and reaches no
  Privy host. A story of a component that reads wagmi uses the `withWagmi` decorator of
  `src/wagmiStub.tsx`; `parameters.externalWallet: true` connects the fixture External wallet
  through wagmi's `mock` connector, and `parameters.wagmi: false` renders the story with no wagmi.

## The component entry

The sidebar entry of each component is its `--all-states` story, the `AllStates` export. From top
to bottom it shows:

1. **The gallery** of every state at Desktop and Mobile width. Its frames stay live: each is an
   `iframe` of a state's `· Desktop` or `· Mobile` story.
2. **The live instance**, under the `Playground` heading: the component as the file's `Playground`
   story draws it, from the story's `args`.

The story takes the `Playground`'s args, argTypes and parameters, so its Controls panel lists the
component's props and edits the live instance. The `Playground` story keeps its own `play`
function, which the browser tests run.

The preview's wrapper fills the viewport only in the story view mode (`min-h-screen`). A story
rendered inline in the docs view mode is only as tall as its content.

## Screens

The `Screens/` group shows the widget's components assembled as the widget assembles them, so a
person can click through them together. It holds one title, `Screens/Account`
(`src/screens/Account.stories.tsx`): the opened widget, `FluentAccountDrawer` holding the wallet
menu card, the Review or the Bridge page by tab, with the tab, the Home panel, the Review and the
sent transfer held in the story. Its seven states are Tokens, Send, Review, Transfer, Activity,
Bridge and Settings, each the screen the drawer opens on; its `Playground` takes the `account`
(a Fluent ID, alone or with an External wallet) and the `screen` to open on.

It does not mount `FluentWidget` or `FluentWidgetContent`, which need Privy, ZeroDev and Reown. The
navigation between screens repeats `FluentWidgetContent`'s instead: the page titles and Back
targets come from `WALLET_MENU_SUB_PAGES`, Back and closing the drawer return to the tab a page was
opened from, a Review returns where it was opened from when cancelled, and a confirmed Send opens
its Transfer page. A change to that navigation in `FluentWidgetContent` is repeated in the story
by hand. Nothing signs, sends or logs in: a confirmed Send stays Pending, the Bridge page stops at
the form, and Disconnect closes the drawer.

Its walks are the `play` functions of `test/account-walks.ts`, each bound to a `Walk:` pair, and
`test/account-screen.test.ts` holds each pair to its walk. `sh test/account-walks-run.sh "<walk>"`
runs the named walks in the browser and checks both widths passed.

## A quiet UI

`.storybook/main.ts` turns off what Storybook shows a first-time user:
`core.disableWhatsNewNotifications` hides the "What's new" notification, and
`features.sidebarOnboardingChecklist` and `features.menuOnboardingChecklist` hide the onboarding
checklist in the sidebar and its guide page in the menu.

## The MCP server

`@storybook/addon-mcp` serves an MCP server at `http://localhost:6006/mcp`, through which an agent
lists the stories and reads their docs. The MCP server runs only while the dev server runs, so
start `pnpm app:storybook` first, then connect the agent:

```bash
claude mcp add --transport http storybook http://localhost:6006/mcp
```

`sh test/mcp-tools.sh` starts the dev server on a free port it picks, asks the MCP server for its
tools, prints their names and exits 0 when `docs-list` is among them, so it runs while
`pnpm app:storybook` holds 6006. `STORYBOOK_PORT=<port>` runs it on that port instead, and it
refuses to run while another server holds it.

## Accessibility

`@storybook/addon-a11y` adds the Accessibility panel, which runs axe-core over the open story in the
browser. The render test runs the same axe-core over every story in jsdom, as described below.

## The render test

`test/stories.test.ts` finds every `*.stories.tsx` file under this app at run time, so a new
story file needs no edit to the test. It renders each story in jsdom with the project annotations
of `.storybook/preview.tsx` and checks that the story mounts, logs no `console.error`, requests
only URLs its stubs answer, sets the viewport its name promises, that each `Playground` story has
args, and that each `AllStates` story has one panel per `· Desktop` state holding a
`Desktop 1280` and a `Mobile 390` frame of that state's stories, 1280 px and 390 px wide. For each
`AllStates` story it also checks that the live instance (`data-live-instance`) comes below the
gallery, that the story declares the `Playground`'s args and argTypes and keeps its Controls panel
on, and that changing an arg that changes the `Playground` changes the live instance as well. jsdom loads no frame's document, so the test reads each
frame's `src`, label and width, not what it shows.

After each story renders, the test runs axe-core over the page with the WCAG 2.0 and 2.1 level A
and AA rules and fails on any violation. It skips `color-contrast`, because jsdom computes no
layout and no painted colour, and the rules the story disables in `parameters.a11y.config.rules`.
It fails a disabled rule with no comment beside its id. Probe stories that the test writes check
that the audit is live: an image with no alt text is reported, and passes only when its rule is
disabled beside a reason.

## The stories as browser tests

`@storybook/addon-vitest` runs every story as a Vitest test in headless Chromium, through
`vitest.stories.config.ts` and the Playwright provider (`@vitest/browser-playwright`). Each test
renders the story with the project annotations of `.storybook/preview.tsx`, runs its `play`
function, then the Accessibility addon's axe-core check. The preview sets
`parameters.a11y.test` to `"error"`, so any violation fails the test, `color-contrast` included,
which the jsdom render test cannot check.

Run it locally once Chromium is installed:

```bash
pnpm --filter app-storybook exec playwright install chromium
pnpm --filter app-storybook run test:stories
pnpm --filter app-storybook run test:stories -- --coverage   # also writes coverage/
```

`--coverage` writes `coverage/coverage-summary.json` and an HTML report for the primitives of
`packages/connect/src/components/ui/` and this app's `src/`. The `test:stories` script drops the
`--` pnpm passes on, so Vitest reads the flags after it.

CI runs it on Node 24 only, in `.github/workflows/ci.yml` before the release tests:
`pnpm --filter app-storybook exec playwright install --with-deps chromium`, then
`pnpm --filter app-storybook run test:stories -- --coverage`. `pnpm exec turbo run test` stays the
jsdom render test and starts no browser.

- **Interactions.** The `Playground` story of each interactive primitive (Button, Dialog, Drawer,
  Select, Switch, Tabs, Toast, Tooltip) has a `play` function that acts as a user would, with the
  `userEvent` of its context, and asserts the result with `expect` from `storybook/test`. The
  Interactions panel shows its steps. Overlays portal outside the story's canvas, so a `play`
  function finds them with `screen`, and a dialog by its name: the widget's top layer is a native
  `<dialog>` as well. A `play` function that opens or closes an overlay waits until it has
  finished, because the accessibility check runs right after it.
- **Rules disabled for the widget.** A story disables an axe-core rule only for a violation the
  widget's own components cause, beside a comment giving the reason, and each such rule is listed
  here with its stories. Each is a defect reported for `packages/connect`:

  | Rule | Stories | Violation |
  |---|---|---|
  | `color-contrast` | `Activity/FluentActivityDetail`, `Bridging/BridgeActivityDetail`, `Bridging/HistoryRow` | A failed transfer's struck-through USD value is dimmed below 4.5:1. |
  | `color-contrast` | `Bridging/DepositSteps` | The steps' captions and a waiting step's label sit below 4.5:1. |
  | `color-contrast` | `Connect/FluentBranch` | The wallet row's note is 4.42:1. |
  | `color-contrast` | `Connect/InlineConnectModal` | The SDK version badge under the dialog is 3.18:1. |
  | `definition-list`, `dlitem` | `Review/TransactionReviewScreen`, `Screens/Account` (`Review`) | Each call's row is wrapped in a `div` inside the calls `dl`. |
  | `label-content-name-mismatch` | `Tokens/SendTokenForm`, `Bridging/BridgeForm`, `Bridging/BridgeScreen`, `Screens/Account` (`Send`, `Bridge`) | The token pill's `aria-label` leaves out the symbol it shows. |
  | `button-name` | `Wallet menu/WalletMenuActionCard` (`Settings`), `Screens/Account` (`Settings`) | The Gas payment select's trigger has no accessible name. |
