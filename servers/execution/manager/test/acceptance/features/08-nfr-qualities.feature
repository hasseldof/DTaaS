Feature: Usability, Reliability, Supportability and Platform Constraints

  @NF14 @could
  Scenario: Expose a valid and consistent HTTP/REST interface contract
    When the published machine-readable HTTP/REST contract is validated against its standard schema
    And live success and error responses are captured across execution, credential and compute-provider endpoints
    Then the contract is schema-valid and all observed responses conform to the contract

  @NF15
  Scenario Outline: Recover persisted records, active monitoring and pending cleanup across restart
    Given "alice" has registered credentials, a compute provider, one "completed" execution, one "running" execution of "at-continuous", and one "terminating" execution whose provider "<provider>" is temporarily unreachable
    When the ExecMS restarts and provider connectivity is restored
    Then persisted credential references, compute providers and ended execution records remain intact
    And "at-continuous" continues running with its original process start time (not restarted) and new output continues to be collected
    And the pending termination completes to status "terminated" with zero exclusive resources left

    @docker
    Examples:
      | provider            |
      | platform-docker-tls |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @NF16
  Scenario Outline: Complete resource cleanup idempotently after out-of-band removal
    Given "alice" has two "running" executions ("exec-A" and "exec-B") on "<provider>"
    And "exec-A"'s execution environment is removed out-of-band on "<provider>"
    When "alice" requests termination of "exec-A" and resource release is repeated
    Then resource release completes without error
    And zero resources of "exec-A" remain while "exec-B" continues running unaffected

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @NF17
  Scenario Outline: Preserve active status during transient compute-provider unreachability
    Given "alice" has a "running" execution of "at-continuous" on "<provider>"
    When connectivity between the ExecMS and "<provider>" is interrupted across multiple observation intervals
    Then the execution remains in status "running" and is not falsely marked ended
    When connectivity to "<provider>" is restored
    Then status observation and output collection resume and subsequent termination succeeds cleanly

    @docker
    Examples:
      | provider            |
      | platform-docker-tls |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @NF18 @could @docker
  Scenario: Contain runaway resource consumption via compute resource limits
    Given "alice" has a "running" execution of "at-continuous" on "docker-local"
    When "alice" runs "probe-oom" with a low memory limit on the same "docker-local"
    Then "probe-oom" exceeds its limit and transitions to status "failed"
    And "at-continuous" and the ExecMS continue running without disruption

  @NF19
  Scenario: Support adding a new compute-provider kind without modifying core or existing providers
    Given an additional compute-provider kind adapter ("mock-provider") is registered with the ExecMS
    When "alice" starts, monitors and terminates a DT targeting "mock-provider"
    Then the full execution lifecycle succeeds via the unchanged API without modifying existing DT configurations, caller interactions or existing compute-provider adapters

  @NF20
  Scenario: Replace the alpha DT configuration format at the translation boundary
    Given an alternative DT configuration parser/translator producing the internal domain configuration is supplied
    When "alice" submits an execution request in the alternative format
    Then the execution runs to completion without modifying core execution management or compute-provider integrations

  @NF21 @should
  Scenario: Reconfigure caller token validation to another OIDC authorisation server
    Given the ExecMS is reconfigured via environment/configuration settings to a second standards-compliant OIDC authorisation server without code changes
    When a caller sends an authenticated REST request with a valid JWT from the second issuer and another with a JWT from the previous issuer
    Then the request from the second issuer is accepted and the request from the previous issuer is rejected

  @NF22 @should
  Scenario: Replace the backing credential-store implementation
    Given the ExecMS is configured with an alternative backing credential-store adapter without changing core execution or compute-provider modules
    When "alice" registers a credential and executes a DT referencing it
    Then credential storage, retrieval and DT execution succeed identically

  @NF24
  Scenario: Operate as a Docker Compose microservice behind the service router
    Given the ExecMS is built as a container image and started via Docker Compose behind the platform's service router
    When a caller sends a health-check request and an authenticated execution request through the service router
    Then both requests are routed to the ExecMS and return expected responses

  @NF25
  Scenario: Communicate via HTTP/REST and publish status events via MQTT
    Given a client is subscribed to the platform's MQTT broker
    When "alice" starts and terminates an execution via HTTP/REST
    Then management operations succeed over HTTP/REST and corresponding status notifications arrive via the MQTT broker
