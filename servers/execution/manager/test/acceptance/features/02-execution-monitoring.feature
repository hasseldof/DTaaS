Feature: Execution Monitoring, Notifications and Outcomes

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR9 @FR11 @FR13
  Scenario Outline: Track active one-off execution and complete normally
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" starts "at-oneoff" on "<provider>"
    Then while the execution is active, the ExecMS observes its status and collects output attributed to its script or job
    And when the "execute" script exits normally, all output including the final line is collected
    And all exclusive resources for the execution are released on "<provider>"
    And the execution status becomes "completed"

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR10
  Scenario Outline: Publish status notifications on creation and transitions
    Given a compatible compute provider "<provider>" is registered and reachable
    And a subscriber is listening for execution status notifications
    When "alice" starts "at-oneoff" on "<provider>" and it runs to completion
    Then status notifications are published for "starting", "running" and "completed"
    And each notification identifies the execution ID and new status

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR12 @FR13
  Scenario Outline: Record failure when execute script exits with an error
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" starts "at-oneoff-failing" on "<provider>"
    Then when the "execute" script fails, remaining output is collected
    And all exclusive resources for the execution are released on "<provider>"
    And the execution status becomes "failed" with the available failure cause

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR12 @FR13 @docker
  Scenario: Record failure when a continuous DT stops unexpectedly
    Given "alice" has a "running" continuous execution of "at-continuous" on "docker-local"
    When the execution environment is stopped externally on "docker-local"
    Then remaining output is collected
    And all exclusive resources for the execution are released on "docker-local"
    And the execution status becomes "failed" with the available failure cause
