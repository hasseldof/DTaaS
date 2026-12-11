Feature: Reliability, Supportability and Platform Constraints

  @NF14
  Scenario Outline: Recover persisted records, active monitoring and pending cleanup across restart
    Given "alice" has registered credentials, a compute provider, one "completed" execution, one "running" execution of "<dt>", and one "terminating" execution whose provider "<provider>" is temporarily unreachable
    When the ExecMS restarts and provider connectivity is restored
    Then persisted credential references, compute providers and ended execution records remain intact
    And "<dt>" continues running with its original process start time (not restarted) and new output continues to be collected
    And the pending termination completes to status "terminated" with zero exclusive resources left

    @docker
    Examples:
      | provider            | dt            |
      | platform-docker-tls | at-continuous |

    @gitlab
    Examples:
      | provider        | dt             |
      | gitlab-ci-relay | at-oneoff-long |

  @NF15
  Scenario Outline: Preserve active status during transient compute-provider unreachability
    Given "alice" has a "running" execution of "<dt>" on "<provider>"
    When connectivity between the ExecMS and "<provider>" is interrupted across multiple observation intervals
    Then the execution remains in status "running" and is not falsely marked ended
    When connectivity to "<provider>" is restored
    Then status observation and output collection resume and subsequent termination succeeds cleanly

    @docker
    Examples:
      | provider            | dt            |
      | platform-docker-tls | at-continuous |

    @gitlab
    Examples:
      | provider        | dt             |
      | gitlab-ci-relay | at-oneoff-long |

  @NF16 @could @docker
  Scenario: Contain runaway resource consumption via compute resource limits
    Given "alice" has a "running" execution of "at-continuous" on "docker-local"
    When "alice" runs "probe-oom" with a low memory limit on the same "docker-local"
    Then "probe-oom" exceeds its limit and transitions to status "failed"
    And "at-continuous" and the ExecMS continue running without disruption

  @NF17 @should
  Scenario: Reconfigure caller token validation to another OIDC authorisation server
    Given the ExecMS is reconfigured via environment/configuration settings to a second standards-compliant OIDC authorisation server without code changes
    When a caller sends an authenticated REST request with a valid JWT from the second issuer and another with a JWT from the previous issuer
    Then the request from the second issuer is accepted and the request from the previous issuer is rejected

  @NF19
  Scenario: Operate as a Docker Compose microservice behind the service router
    Given the ExecMS is built as a container image and started via Docker Compose behind the platform's service router
    When a caller sends a health-check request and an authenticated execution request through the service router
    Then both requests are routed to the ExecMS and return expected responses

  @NF20
  Scenario: Communicate via HTTP/REST and publish status events via MQTT
    Given a client is subscribed to the platform's MQTT broker
    When "alice" starts and terminates an execution via HTTP/REST
    Then management operations succeed over HTTP/REST and corresponding status notifications arrive via the MQTT broker
