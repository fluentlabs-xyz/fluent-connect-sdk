# The root key is reachable only from the wallet domain

Status: accepted, 2026-12-10. Recorded in `fluent-connect-wallet` and mirrored with the same
decision in `fluent-connect-sdk` (`docs/adr/`).

## Context

A person's Fluent ID root key signs the approvals that let an App act with a session key. Code
that can reach the root key can drain or reassign everything the person owns, so where that code
runs and who can change it is the security boundary of Fluent Connect. Today the SDK widget logs
a person in through Privy inside the App's own page, which puts root-key code in every App's
origin and in every App's build.

## Decision

The root key is reachable only from the wallet domain. Only the first-party wallet application,
built from the `fluent-connect-wallet` repository and served from its own origin, initializes the
root-key controller and signs with the root key. Apps get session keys within the permissions a
person approved in the wallet, never the root key.

## Source boundary

The root-key controller and everything it imports live only in the `fluent-connect-wallet`
repository, at its root, with its own lockfile, CI and build artifact. No App, SDK package or
shared workspace contains or builds that code. The wallet takes UI from the published
presentation package at an exact version and lockfile integrity, and its dependency check fails a
build in which that package's closure brings Storybook code, SDK widget orchestration or Privy.

## Origin boundary

The wallet is served from one dedicated origin. The browser's same-origin policy then keeps the
root key's storage and the controller's state away from App origins. The wallet runs only as a
top-level page: it refuses to start inside a frame, and its responses send
`Content-Security-Policy: frame-ancestors 'none'` and `Referrer-Policy: no-referrer`. It does not
send `Cross-Origin-Opener-Policy: same-origin`, so an App that opened the wallet can still receive
its result. Provider registrations (Privy, the backend's wallet AppId) name this exact origin.

## Temporary legacy SDK path

The SDK's existing in-App Privy login keeps working until its approved cutover. It is the legacy
path, not a second root-key location this decision endorses: no new App-side root-key path is
added, and the cutover removes it.

## Placement

The wallet is the separate repository `fluentlabs-xyz/fluent-connect-wallet`, branch `main`, with
the application at the repository root. It deploys as its own company Vercel project, staging on a
stable company-owned `vercel.app` hostname. `prints.xyz` is reserved for production and serves no
other app.

## Presentation package and root controller

Presentation and authority are separate. `@fluent.xyz/connect-ui` holds only presentation
components and styles, with no wallet, auth or network logic, and the SDK publishes it. The
root-key controller, including its Privy integration, is wallet code: it is a distinct entry of
the wallet application and never part of the presentation package or its closure.

## Consequences

- Root-key code changes only through reviews of the `fluent-connect-wallet` repository, and the
  wallet ships through its own pipeline and artifact, identified by its source commit.
- A presentation package update is a reviewed change of the wallet's exact pin, never automatic.
- Apps integrate with the wallet across origins; they cannot embed it in a frame.
