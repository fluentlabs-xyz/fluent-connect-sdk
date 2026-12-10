Feature: Send form

  Background:
    Given the person is signed in
    And the Send form is open

  Scenario Outline: rejects <case>
    When they enter the recipient "<recipient>"
    Then the Send form says "<error>"

    Examples:
      | case                               | recipient                                  | error                                                       |
      | a recipient that is not an address | 0x1234                                     | That’s not a valid Fluent address. It should start with 0x. |
      | the Fluent ID itself as recipient  | 0x092AE7564C6611a114C20C6df766B5B35A52334A | This is the address you are sending from.                   |

  Scenario: rejects an amount above the ETH balance
    When they enter the recipient "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
    And they enter the amount "2"
    Then the Send form says "Amount exceeds your ETH balance."
    And the "Send ETH" button is disabled

  Scenario: enables Send once the recipient and amount are valid
    When they enter the recipient "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
    And they enter the amount "0.1"
    Then the "Send ETH" button is enabled
