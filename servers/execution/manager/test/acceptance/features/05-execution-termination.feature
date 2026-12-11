Feature: Termination

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR20 @FR21 @FR22 @FR13 @docker
  Scenario: Terminate a running execution with a terminate lifecycle script
    Given "alice" has a "running" execution of "at-continuous" on "docker-local"
    When "alice" requests termination
    Then the execution transitions through status "terminating"
    And the ExecMS invokes the DT's "terminate" lifecycle script before releasing resources
    And remaining output including output from "terminate" is collected
    And all exclusive resources for the execution are released on "docker-local"
    And the execution status becomes "terminated"

  @FR20 @FR21 @FR13 @gitlab
  Scenario: Terminate a running execution on a provider without mid-execution script invocation
    Given a compatible compute provider "gitlab-ci" is registered and reachable
    And "alice" has a "running" execution on "gitlab-ci"
    When "alice" requests termination
    Then the execution transitions through status "terminating"
    And the running pipeline is stopped, remaining output is collected and exclusive resources are released
    And the execution status becomes "terminated"

  @FR20 @FR21 @FR13
  Scenario Outline: Terminate an execution while still starting
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" has an execution with status "starting" on "<provider>"
    When "alice" requests termination
    Then the execution transitions through status "terminating" to "terminated"
    And no exclusive resources for that execution remain on "<provider>"

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR23 @FR21 @FR13 @docker
  Scenario: Clean up resources when the terminate lifecycle script fails
    Given "alice" has a "running" execution of "at-continuous-failing-terminate" on "docker-local"
    When "alice" requests termination
    Then the ExecMS records the "terminate" script failure cause
    And all exclusive resources for the execution are still released on "docker-local"
    And the execution ends with status "terminated"

  @FR24
  Scenario Outline: Reject termination of a terminating or ended execution
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" has an execution with status "<status>"
    When "alice" requests termination
    Then the request is rejected with a reason stating the execution cannot be terminated

    @docker
    Examples:
      | provider        | status      |
      | platform-docker | terminating |
      | platform-docker | completed   |
      | platform-docker | terminated  |
      | platform-docker | failed      |

    @gitlab
    Examples:
      | provider        | status      |
      | gitlab-ci-relay | terminating |
      | gitlab-ci-relay | completed   |
      | gitlab-ci-relay | terminated  |
      | gitlab-ci-relay | failed      |
