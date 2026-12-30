Feature: The published SDK in a starter and in existing projects

  Four projects install the published `@fluent.xyz/connect` from npm, at the version the Wallet
  login reference pins, and apply the setup it documents: a clean React + Vite starter with Wallet
  login, an existing Vite project and an existing Next.js App Router project that gained Wallet
  login, and an existing Vite project that keeps its Direct login. A login here is simulated: the
  service and the wallet login page are fakes, so a scenario proves the redirect, the same-tab
  callback and the restore of the published package, not a login through Fluent's real wallet
  login page, Privy or a real External wallet.

  Scenario: every project installs the SDK at the version the Wallet login reference pins
    Given the projects installed from npm
    Then every project installs the pinned SDK, resolved from the registry

  Scenario: the starter builds with testnet session keys and no Privy client
    Given the projects installed from npm
    Then the build of "starter" succeeded
    And the starter turns sessionKeys on for testnet with no privyClientId

  Scenario: an occupied preferred port gives a free loopback port that the origin and callback keep across a restart
    Given another program holds the starter's preferred port
    Then the starter's dev server fails rather than move to another port
    When a free loopback port is chosen and written to the starter's config
    And the starter's dev server starts
    Then the starter runs on the approved origin
    When the starter's dev server restarts
    Then the starter runs on the approved origin
    When the person starts a Wallet login
    Then the wallet login page receives the approved callback, exactly

  Scenario: a simulated same-tab callback renders the App account, and a reload restores it
    Given the starter runs on an approved loopback port
    When the person completes a simulated Wallet login
    Then the page shows the App account the service redeemed for the App's origin
    And the code and state have left the address bar
    And the page never contacted Privy
    When the person reloads the page
    Then the page shows the same App account, redeemed once

  Scenario: leaving the wallet login page lets the person start a fresh login
    Given the starter runs on an approved loopback port
    And the wallet login page holds the next login
    When the person starts a Wallet login
    And they go back to the App
    Then the page asks them to connect, with nothing redeemed
    When the person completes a simulated Wallet login
    Then the fresh login has a state of its own
    And the page shows the App account the service redeemed for the App's origin

  Scenario: an External wallet connects as itself, with no Wallet login or Privy
    Given the person's browser has an External wallet
    And the starter runs on an approved loopback port
    When they connect the External wallet
    Then the page shows the External wallet's address
    And the wallet login page was never opened and nothing was redeemed
    And the page never contacted Privy

  Scenario: the existing Vite project builds and keeps its files and tests
    Given the projects installed from npm
    Then the build of "existing-vite" succeeded
    And the own tests of "existing-vite" pass, 3 of them
    And every file of "existing-vite" is as the fixture holds it

  Scenario: the existing Next.js App Router project builds its routes, keeps its files and tests, and logs in
    Given the projects installed from npm
    Then the build of "existing-next" succeeded
    And the Next.js build serves the routes "/" and "/about"
    And the own tests of "existing-next" pass, 2 of them
    And every file of "existing-next" is as the fixture holds it
    When the Next.js project starts on a free loopback port
    And the person completes a simulated Wallet login
    Then the wallet login page received the App's root as the callback
    And the page shows the App account the service redeemed for the App's origin

  Scenario: the Direct login project keeps its Privy client
    Given the projects installed from npm
    Then the build of "direct-login" succeeded
    And the Direct login project names its own privyClientId and no Wallet login option
    When the Direct login build is served
    Then Privy starts with the project's own client
    And the wallet login page was never opened and nothing was redeemed
