Feature: User settings

  Scenario: saves Quick sign turned off
    Given the person is signed in
    And Settings is open
    When they turn Quick sign off
    Then Quick sign is off
    And the one change saved to User settings is:
      """
      { "quick_sign": false }
      """

  Scenario: shows Quick sign off for a person whose User settings say so
    Given User settings that have Quick sign off
    And the person is signed in
    When they open Settings
    Then Quick sign is off

  Scenario: saves a chosen Gas token
    Given the person is signed in
    And Settings is open
    When they choose "USDnr" as the Gas token
    Then the Gas token shown is "USDnr"
    And the one change saved to User settings is:
      """
      { "gas_token_symbol": "USDnr" }
      """
