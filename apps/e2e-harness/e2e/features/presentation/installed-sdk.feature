Feature: The installed SDK in an external App

  An App outside the workspace installs the packed SDK from its tarball, with the SDK's public
  entry and stylesheet only, and fakes the login with the harness's fake Privy. The widget's
  controller, its signing policy and its presentation run for real, with Quick sign off so every
  signature goes through the Review.

  Scenario: connects by email through the presentation connect view, refusing a wrong code first
    Given an App on the installed SDK
    When the App mounts the widget
    And the person opens Connect
    Then Connect is the presentation connect view, its three sign-in methods first
    And focus is inside the sign-in dialog
    When they ask for a code by email from the keyboard
    And they enter the wrong code
    Then the wrong code is refused and they can enter the code again
    When they enter the right code
    Then they are signed in with a smart account
    And the page reported no error

  Scenario: opens one sign-in dialog for repeated activation and closes it on Escape, reopening clean
    Given an App on the installed SDK
    When the App mounts the widget
    And the person double-clicks Open connect
    Then one sign-in dialog is open
    When they press Escape
    Then the sign-in dialog is closed
    When the person opens Connect
    Then the sign-in dialog shows one presentation connect view
    When they choose email and press Escape
    Then the sign-in dialog is closed
    And the page reported no error

  Scenario: settles every signature through the Review: refused three ways, then confirmed once each
    Given an App on the installed SDK, with the person signed in by email
    When the App asks for a message signature
    Then the Review shows the message request in the widget's top layer, nothing settled yet
    When they refuse it with Cancel, then with Close, then on the backdrop
    Then the App's three message requests are refused and the top layer is closed
    When they confirm a message request from the keyboard
    And they confirm another by double-clicking Confirm and sign
    Then the App's two confirmed message requests are signed
    When the App asks for a typed-data signature
    Then the Review shows the typed-data request, nothing settled yet
    When they confirm it
    Then the typed-data request is signed and no message request settles again
    And focus is on an element still in the page
    And the page reported no error

  Scenario: keeps the host's styles through mount, Connect and unmount, and loads its own fonts locally
    Given an App on the installed SDK
    Then the App's own styles are in place
    When the App mounts the widget
    And the person opens Connect
    Then the App's own styles are unchanged
    And the widget draws its sign-in methods in its own font and colours
    And the widget's two font faces load from the App's origin
    When they press Escape
    Then the sign-in dialog is closed
    When the App unmounts the widget
    Then the App's own styles are unchanged
    And the widget leaves nothing on the page
    And the page reported no error

  Scenario: routes toasts, the Review and focus through the widget's own layers, fetching no new host
    Given an App on the installed SDK
    When the App mounts the widget
    And the person opens Connect
    And they ask for a code by email
    And they enter the wrong code
    Then the refusal's toast is inside the sign-in dialog
    And the refusal's toast is under the widget's root
    When they enter the right code
    Then they are signed in with a smart account
    And focus returns to "Open connect"
    When the App asks for a message signature
    Then the Review is labelled and sits in the widget's one top layer
    When they refuse it with Cancel
    Then focus returns to "Sign message"
    And no script, stylesheet or font came from a host the page did not already use
    And the page reported no error

  Scenario: keeps a nested overlay over the open drawer, closing it alone before the drawer
    Given an App on the installed SDK, with the person signed in by email
    When the person opens their account
    Then the account drawer is in the widget's layers, with focus inside it
    When they open the account menu
    Then its Settings option is in the widget's layers over the drawer
    When they press Escape
    Then the account menu closes alone, giving focus back to it
    When they open Settings and its Gas token list
    Then the Gas token list is in the widget's layers over the drawer
    When they press Escape
    Then the Gas token list closes alone, giving focus back to its control
    When they press Escape
    Then the account drawer is closed
    And focus returns to "Open account"
    When the App unmounts the widget
    Then the widget leaves nothing on the page
    And the page reported no error

  Scenario: runs inside an App's shadow root, its overlays in the widget's own layers, cleaning up
    Given an App inside its own shadow root on the installed SDK
    Then the App renders only inside its shadow root
    When the App mounts the widget
    And the person opens Connect
    Then the sign-in dialog is in the document, under the widget's root and in its own font
    And focus is inside the sign-in dialog
    When they ask for a code by email
    And they enter the wrong code
    Then the refusal's toast is inside the sign-in dialog
    When they enter the right code
    Then they are signed in with a smart account
    And focus returns into the shadow root's "Open connect"
    When the App asks for a message signature
    Then the Review is in the document's top layer
    When they refuse it with Cancel
    Then the App's message request is refused once
    And focus returns into the shadow root's "Sign message"
    When the person opens their account
    Then the account drawer is in the document
    When they press Escape
    Then the account drawer is closed
    And the widget's font faces load, each from the App's origin
    When the App unmounts the widget
    Then the shadow root keeps its own styles and holds no widget root
    And the App's document styles are unchanged
    And the widget leaves nothing on the page
    And the page reported no error

  Scenario Outline: keeps the Connect and Review reference states on <viewport>
    Given an App on the installed SDK, <viewport> width
    When the App mounts the widget
    And the person opens Connect
    Then the sign-in dialog is drawn to the <viewport> reference
    When they walk the sign-in dialog with Tab
    Then focus visits the methods, the links, the wallet row and Close, in that order
    And every control of the sign-in dialog is drawn by the Presentation package
    When they press Escape
    Then the sign-in dialog is closed
    When they sign in by email
    And the App asks for a message signature
    Then the Review is drawn to the <viewport> reference
    When they refuse it with Cancel
    Then the page reported no error

    Examples:
      | viewport |
      | desktop  |
      | mobile   |
