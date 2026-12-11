# The SDK widget consumes the presentation package

ADR 0010 made `@fluent.xyz/connect-ui` a package of its own and left the SDK widget on its own
copy of the presentation code until a later decision. Two copies of one button, field, connect
layout and Review frame drift: a fix lands in one and not the other. So the widget now draws its
Connect and Review presentation with the package, and its duplicate implementations, reset and
font sources are deleted.

The widget is built in the same repository, so it does not pin a tarball the way an external
surface does. `packages/connect` declares the package as a `workspace:*` devDependency and its
tsup build bundles the package's built entry by name; the SDK's compiled stylesheet imports the
package's public `styles.css`, and its build copies the package's fonts beside it. The published
SDK carries the package's code in its own `dist/` and installs no copy of it, and an SDK release
needs no package publication first. The three demos that read the widget's source declare the
same devDependency so the package builds before them.

## Consequences

This supersedes only ADR 0010's consequence that the widget does not import the package. The
package stays independent: it is versioned and published on its own, with no compatibility
promise; its dependency graph check still refuses SDK, auth, session, wallet and network code;
`provenance.json` still records the commit and sources it was derived from; and its publication
remains a user action. The widget keeps its controller, its portal container, top layer and toast
routing, and every decision a Review or a sign-in makes; the package only draws. Private modules
keep their import paths and forward to the package, and the map of what moved is in
`docs/connect-ui.md` under "SDK widget adoption".
