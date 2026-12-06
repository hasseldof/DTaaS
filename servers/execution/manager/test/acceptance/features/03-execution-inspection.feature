Feature: Execution Inspection

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR14 @docker
  Scenario: Query active and ended executions from an independent client session on Docker
    Given "alice" started one active execution and one "failed" execution of "at-oneoff-failing"
    And the original client connection used to start them has been closed
    When "alice" queries each execution by its execution ID from a new client session
    Then the ExecMS returns each execution's current status, available failure cause and collected output attributed to its source

  @FR14 @gitlab
  Scenario: Query active and ended executions from an independent client session on GitLab
    Given a compatible compute provider "gitlab-ci" is registered and reachable
    And "alice" has one active and one completed execution on "gitlab-ci"
    And the original client connection used to start them has been closed
    When "alice" queries each execution by its execution ID from a new client session
    Then the ExecMS returns each execution's current status, available failure cause and collected output attributed to its source

  @FR15 @docker
  Scenario: List a DT user's active and ended executions
    Given "alice" has one active execution and one "completed" execution
    When "alice" requests her list of executions
    Then the ExecMS returns the execution IDs and current statuses of both active and ended executions

  @FR16 @docker
  Scenario Outline: Reject requests targeting an unknown execution ID
    When "alice" requests to <action> an unknown execution ID
    Then the request is rejected with a reason stating the execution is unknown

    Examples:
      | action    |
      | query     |
      | save      |
      | terminate |
