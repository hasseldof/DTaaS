Feature: Execution Start-up

  Background:
    Given DT user "alice" is authenticated with the ExecMS
    And "alice" has registered valid credentials for her test asset store, external service and physical twin
    And platform Docker compute providers are registered and reachable

  @FR1 @FR4 @FR5 @FR6 @FR7
  Scenario Outline: Start a valid DT execution with assets and external connections
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" submits a valid execution request for "at-oneoff" targeting "<provider>"
    Then the request is accepted and returns a unique execution ID with status "starting"
    And an isolated execution environment satisfying Ci is established on "<provider>"
    And the assets declared in Ca are available in the execution environment
    And the execution reaches status "running" with the "execute" script running in the foreground
    And the declared data asset, test external service (Ce) and physical twin (Cpt) record access from the execution

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR6
  Scenario Outline: Start an offline DT without external services or physical twin
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" submits a valid execution request for "at-oneoff-offline" omitting Ce and Cpt targeting "<provider>"
    Then the request is accepted and the execution reaches status "running" without configuring external integrations

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR2
  Scenario Outline: Run concurrent executions of the same DT independently
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" submits two valid execution requests for the same DT targeting "<provider>"
    Then two distinct execution IDs are returned
    And both executions are tracked independently on "<provider>"
    And ending one execution leaves the other execution unaffected

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @FR3
  Scenario Outline: Reject an invalid execution request
    Given a compatible compute provider "<provider>" is registered and reachable
    When "alice" submits an execution request with <defect>
    Then the request is rejected with a reason identifying <expected_cause>
    And no execution record or compute-provider environment is created

    @docker
    Examples:
      | provider        | defect                                            | expected_cause        |
      | platform-docker | a malformed DT configuration                      | invalid configuration |
      | platform-docker | an unknown credential reference in Ca             | unknown credential    |
      | platform-docker | an unknown compute provider                       | unknown provider      |
      | platform-docker | a continuous DT targeting a one-off-only provider | incompatible provider |

    @gitlab
    Examples:
      | provider  | defect                                            | expected_cause        |
      | gitlab-ci | a malformed DT configuration                      | invalid configuration |
      | gitlab-ci | an unknown credential reference in Ca             | unknown credential    |
      | gitlab-ci | an unknown compute provider                       | unknown provider      |
      | gitlab-ci | a continuous DT targeting a one-off-only provider | incompatible provider |

  @FR8 @FR13
  Scenario Outline: Clean up resources when execution start-up fails
    Given a valid execution request where <failure_condition> on "<provider>"
    When "alice" submits the execution request and asynchronous start-up fails
    Then the execution reaches status "failed" with the failure cause recorded
    And any available start-up output is collected
    And no exclusive resources for that execution remain on "<provider>"

    @docker
    Examples:
      | provider     | failure_condition                              |
      | docker-local | the requested environment image does not exist |
      | docker-local | the target compute provider is unreachable     |

    @gitlab
    Examples:
      | provider  | failure_condition                              |
      | gitlab-ci | the requested environment image does not exist |
      | gitlab-ci | the target compute provider is unreachable     |

  @FR30 @could @docker
  Scenario: Automatically select a compatible registered compute provider
    Given "alice" has registered two compute providers with distinct capabilities ("docker-standard" and "docker-gpu")
    When "alice" submits a valid execution request specifying Ci requiring "gpu" without naming a specific compute provider
    Then the ExecMS selects "docker-gpu" and starts the execution on it
