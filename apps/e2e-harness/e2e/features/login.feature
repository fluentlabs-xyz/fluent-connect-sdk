Feature: Direct login with an email code

  Scenario: signs in with the code sent to the email address
    Given the person is signed out
    When they ask for a code at their email address
    And they enter the code they were sent
    Then the connect button shows their Fluent ID
    And the sign-in dialog is closed

  Scenario: refuses a wrong code and stays on the code step
    Given the person is signed out
    When they ask for a code at their email address
    And they enter the code "000000"
    Then they are notified "Invalid code. Please try again."
    And the sign-in dialog still asks for the code

  Scenario: signs out from the account menu
    Given the person is signed in
    When they choose "Disconnect" from the account menu
    Then the connect button offers to connect
    And the service is not asked to revoke an Auth token
