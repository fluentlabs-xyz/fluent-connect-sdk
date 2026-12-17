Feature: Execution with a Session grant

  Offline fixtures: the chain, the bundler and fluent-connect-service are faked, and the page
  compares the App's modules with a made-up trust table. No scenario is a chain receipt.

  Scenario: Covered session execution
    Given the App holds a Session grant for its session key
    When they run the App action
    Then the App action is done
    And the bundler received 1 operation signed by the session key
    And the App's Sponsorship paid for it with the App's Auth token
    And no wallet window or Review opened

  Scenario: Recovered grant execution
    Given the App lost its Session grant and the service still has it
    When they run the App action
    Then the App action is done
    And the bundler received 1 operation signed by the session key
    And no wallet window or Review opened

  Scenario: Context change during execution
    Given the App holds a Session grant for its session key
    And the App session ends while Sponsorship is asked for
    When they run the App action
    Then the App action is refused with "consent_required"
    And the bundler received no operation
    And no wallet window or Review opened

  Scenario: Execution under the trust table the SDK ships
    Given the App holds a Session grant and the SDK does not trust the App's modules
    When they run the App action
    Then the App action is refused with "consent_required"
    And the bundler received no operation
    And no wallet window or Review opened
