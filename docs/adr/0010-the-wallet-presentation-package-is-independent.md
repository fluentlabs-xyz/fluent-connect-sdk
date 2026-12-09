# The wallet presentation package is independent of the SDK widget

Fluent's wallet surfaces need the SDK widget's look (its buttons, field, connect layout, Review
frame, theme and fonts) without its Privy, wagmi, ZeroDev, bridging and analytics runtime. Exporting
the components from `@fluent.xyz/connect` was rejected: installing them would install that whole
runtime, and every presentation change would wait for an SDK release. Copying the source into each
surface, or aliasing into `packages/connect/src`, was rejected: the copies drift, and an alias ties
a surface to one checkout of this repository. So the Presentation package,
`@fluent.xyz/connect-ui` in `packages/connect-ui`, is a second published package, derived once
from the widget's presentation source and versioned on its own from 0.1.0. It is an internal Fluent
package with no compatibility promise, and its consumers pin one exact version and integrity.

## Consequences

The package holds presentation only: its components take every state as props and raise every
action as a callback, and an allowlist check of its dependency graph refuses an auth, wallet,
network, analytics or SDK package. `provenance.json` records the SDK commit and the source files it
was derived from. The widget, Storybook and the demos keep their own source and do not import the
package, so the two copies of the presentation code can diverge until a later decision moves the
widget onto it. Agents pack the tarball and its pin manifest; publication is a user action, outside
the release workflow of `@fluent.xyz/connect` (`docs/connect-ui.md`).
