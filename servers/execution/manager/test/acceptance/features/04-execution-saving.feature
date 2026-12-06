Feature: Saving

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR17 @docker
  Scenario: Invoke the save lifecycle script on a running execution
    Given "alice" has a "running" execution of "at-continuous" on "docker-local"
    When "alice" requests saving the execution
    Then the ExecMS invokes the DT's "save" lifecycle script inside the running environment
    And the ExecMS reports that the save invocation succeeded
    And the execution remains in status "running"

  @FR18
  Scenario Outline: Reject an invalid or unsupported save request
    Given <precondition>
    When "alice" requests saving the execution
    Then the request is rejected with a reason identifying <expected_cause>

    @docker
    Examples:
      | precondition                                                               | expected_cause            |
      | "alice" has a "completed" execution on "docker-local"                      | execution not running     |
      | "alice" has a "running" execution of "at-continuous-no-save" on Docker     | no save script configured |
      | "alice" has a "running" "at-continuous-slow-save" with a save in progress  | save already in progress  |

    @gitlab
    Examples:
      | precondition                                         | expected_cause       |
      | "alice" has a "running" execution on "gitlab-ci"     | provider unsupported |

  @FR19 @docker
  Scenario: Record save failure without stopping the running execution
    Given "alice" has a "running" execution of "at-continuous-failing-save" on "docker-local"
    When "alice" requests saving the execution
    Then the ExecMS records the save failure cause
    And the execution remains in status "running"
