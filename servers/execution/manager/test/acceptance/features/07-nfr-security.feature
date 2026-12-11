Feature: Security (Authentication, Isolation and Credential Confidentiality)

  @NF1
  Scenario Outline: Authenticate incoming REST requests with bearer JWTs
    When a caller sends an execution query over REST with <auth_state>
    Then the request is <outcome>

    Examples:
      | auth_state                     | outcome                     |
      | no bearer token                | rejected as unauthenticated |
      | an expired bearer JWT          | rejected as unauthenticated |
      | a tampered bearer JWT          | rejected as unauthenticated |
      | a JWT from an untrusted issuer | rejected as unauthenticated |
      | a valid bearer JWT for "alice" | accepted                    |

  @NF1
  Scenario: Allow unauthenticated health-check requests
    When an unauthenticated caller requests the ExecMS health-check endpoint
    Then the request is accepted and reports service health

  @NF3
  Scenario Outline: Enforce default owner-only access to executions
    Given "alice" owns an active execution on "<provider>"
    And DT user "bob" is authenticated with the ExecMS
    When "bob" attempts to <operation> "alice"'s execution
    Then the request is rejected
    And "alice"'s execution continues unaffected

    @docker
    Examples:
      | provider     | operation |
      | docker-local | query     |
      | docker-local | save      |
      | docker-local | terminate |

    @gitlab
    Examples:
      | provider  | operation |
      | gitlab-ci | query     |
      | gitlab-ci | save      |
      | gitlab-ci | terminate |

  @NF5
  Scenario Outline: Isolate private user credentials between DT users
    Given "alice" has registered a private credential "alice-secret"
    And DT user "bob" is authenticated with the ExecMS
    When "bob" attempts to <action> "alice-secret"
    Then the request is rejected and "alice-secret" is neither exposed nor used

    Examples:
      | action                                  |
      | view or update                          |
      | remove                                  |
      | reference in an execution request       |
      | reference in a compute-provider request |

  @NF6
  Scenario Outline: Isolate private compute providers between DT users
    Given "alice" has registered a private compute provider "alice-docker"
    And DT user "bob" is authenticated with the ExecMS
    When "bob" attempts to <action> "alice-docker"
    Then the request is rejected and "alice-docker" is unaffected

    Examples:
      | action                         |
      | view or update                 |
      | remove                         |
      | target in an execution request |

  @NF7
  Scenario Outline: Persist credential references only without storing raw secrets
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" has registered recognisable test credentials and run an execution using them
    When the ExecMS's persistent data store is inspected directly
    Then records contain credential references only
    And none of the recognisable credential secret values appear in any ExecMS record outside collected DT output

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @NF8 @should
  Scenario Outline: Omit credential secret values from ExecMS-generated service messages
    Given a compatible compute provider "<provider>" is registered and reachable
    And "alice" has registered recognisable test credentials
    When "alice" performs credential CRUD, provider CRUD, execution start/query/list, and triggers a failed asset-store or provider authentication error
    Then none of the recognisable credential secret values appear in any ExecMS-generated REST response, error detail or MQTT status notification

    @docker
    Examples:
      | provider        |
      | platform-docker |

    @gitlab
    Examples:
      | provider  |
      | gitlab-ci |

  @NF9 @docker
  Scenario: Deliver only declared credentials to an execution environment
    Given "alice" has registered declared credentials ("store-allowed", "svc-allowed", "pt-allowed") and undeclared credentials ("store-unused", "svc-unused")
    And the ExecMS holds a recognisable compute-provider credential for "docker-local"
    When "alice" runs "probe-creds" declaring only the allowed credentials on "docker-local"
    Then only the declared credentials are present inside the execution environment
    And neither the undeclared user credentials nor the compute-provider credential are present

  @NF11 @docker
  Scenario: Isolate concurrent executions on a directly managed compute provider
    Given "alice" has a "running" execution of "at-continuous" holding a sentinel file and open local port on "docker-local"
    When "bob" runs "probe-isolation" on the same "docker-local" compute provider
    Then "probe-isolation" finishes with "PROBE_COMPLETE"
    And every attempt to read files, inspect or signal processes, or connect to local ports of "at-continuous" fails
    And "at-continuous" continues running undisturbed

  @NF12 @docker
  Scenario: Isolate running DTs from ExecMS stored data, credential store and host controls
    When "alice" runs "probe-control" on a co-located "docker-local" compute provider
    Then "probe-control" finishes with "PROBE_COMPLETE"
    And every attempt to reach the ExecMS database, credential store or compute-provider control interface fails
