Feature: Account drawer

  Background:
    Given the person is signed in

  Scenario: lists the Fluent ID's balances
    When they open the account drawer
    Then the token balances are:
      | token | usd    | balance |
      | ETH   | $4,500 | 1.5     |
      | USDnr | $250   | 250     |
      | BLEND | $50    | 1,000   |

  Scenario: offers a Deposit to the Fluent ID
    When they open "Bridge" from the account drawer
    Then a Deposit of ETH can be entered
    And the Deposit goes to their Fluent ID
    And they are asked to connect a wallet
    When they go back
    Then the account drawer offers "Bridge"
