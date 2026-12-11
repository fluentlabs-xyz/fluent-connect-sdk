# @fluent.xyz/connect-ui

The presentation components of Fluent's wallet surfaces: a button, a labelled field, a label, a
spinner, the connect view, the Review dialog, the provider that scopes their styles, and the
compiled stylesheet with the Fluent Inter fonts.

This is an internal Fluent package with no compatibility promise. It is published so that
Fluent's own surfaces can install one exact version, pinned by its integrity; any release may
change or remove any part of it. Builders integrating Fluent Connect use `@fluent.xyz/connect`.

The components hold no wallet, auth or network logic: the caller owns every state they show and
acts on every callback they raise.

```tsx
import { FluentButton, FluentUiProvider } from "@fluent.xyz/connect-ui";
import "@fluent.xyz/connect-ui/styles.css";

export function Example() {
  return (
    <FluentUiProvider>
      <FluentButton type="button">Continue</FluentButton>
    </FluentUiProvider>
  );
}
```

The SDK widget, `@fluent.xyz/connect`, is built in the same repository and bundles this
package's built entry into its own `dist/`. Every other consumer installs the published tarball
by its exact version and integrity.

The package contract, installation by exact version and integrity, the build, pack and verify
steps and the publication handoff are in
[`docs/connect-ui.md`](https://github.com/fluentlabs-xyz/fluent-connect-sdk/blob/main/docs/connect-ui.md).

## License

Apache-2.0. The Inter font files under `dist/fonts/` are licensed under the SIL Open Font
License 1.1; see `dist/fonts/LICENSE-Inter.txt`.
