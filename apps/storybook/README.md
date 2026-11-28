# Storybook

The Storybook of the widget's components, rendered from `packages/connect/src` with no login, no
Widget account and no `fluent-connect-service`.

```bash
pnpm app:storybook                          # dev server on http://localhost:6006
pnpm --filter app-storybook build           # static Storybook in storybook-static/
pnpm --filter app-storybook test            # the render test
```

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
  `--all-states`) and named after the component (`name: "Button"`), so the sidebar shows the
  component as one entry. It is a gallery: one panel per state, headed by the state's name and
  holding two `iframe`s side by side, `Desktop 1280` and `Mobile 390`, each opening that state's
  `· Desktop` or `· Mobile` story (`iframe.html?id=<story id>&viewMode=story`). Each frame lays the
  story out at its full width, so media queries follow the frame and not the window, then draws it
  at half size, cropped to what the story drew, with a link that opens the story at full size.
  `StatePanels` in `src/states.tsx` draws it from the story's `title`, passed from the story
  context, and the same `states` record the other stories render:
  `render: (_args, { title }) => <StatePanels title={title} states={states} />`.
- **· Desktop and · Mobile.** Every other story shows one state at one width and comes in a pair:
  `<State> · Desktop` at 1280 px and `<State> · Mobile` at 390 px, the name set in the story's
  `name` field. Spread `DESKTOP` or `MOBILE` from `src/states.tsx` into the story to set its
  viewport.
- **Sidebar tags.** The meta sets `tags: ["!dev"]` and the `AllStates` story `tags: ["dev"]`, so
  the sidebar lists only `AllStates` while the render test and direct links still reach every
  state story. Write both tags literally: Storybook reads them from the source and does not follow
  a spread.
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

## The render test

`test/stories.test.ts` finds every `*.stories.tsx` file under this app at run time, so a new
story file needs no edit to the test. It renders each story in jsdom with the project annotations
of `.storybook/preview.tsx` and checks that the story mounts, logs no `console.error`, requests
only URLs its stubs answer, sets the viewport its name promises, and that each `AllStates` story
has one panel per `· Desktop` state holding a `Desktop 1280` and a `Mobile 390` frame of that
state's stories, 1280 px and 390 px wide. jsdom loads no frame's document, so the test reads each
frame's `src`, label and width, not what it shows.
