Feature: Execution Inspection

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR14
  Scenario Outline: Query active and ended executions from an independent client session
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" started one active execution and one "failed" execution of "at-oneoff-failing"
    And the original client connection used to start them has been closed
    When "alice" queries each execution by its execution ID from a new client session
    Then the ExecMS returns each execution's current status, available failure cause and collected output attributed to its source

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR15
  Scenario Outline: List a DT user's active and ended executions
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" has one active execution and one "completed" execution
    When "alice" requests her list of executions
    Then the ExecMS returns the execution IDs and current statuses of both active and ended executions

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR16
  Scenario Outline: Reject requests targeting an unknown execution ID
    When "alice" requests to <action> an unknown execution ID
    Then the request is rejected with a reason stating the execution is unknown

    Examples:
      | action    |
      | query     |
      | save      |
      | terminate |
