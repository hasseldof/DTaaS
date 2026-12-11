Feature: Credentials and Compute Providers

  Background:
    Given DT user "alice" is authenticated with the ExecMS

  @FR25
  Scenario: Register, list references to, update and remove a user credential
    When "alice" registers a credential "alice-git" with a secret value
    Then listing "alice"'s credentials includes a reference to "alice-git"
    When "alice" updates "alice-git" with a new secret value
    Then subsequent operations using "alice-git" succeed with the updated credential
    When "alice" removes "alice-git"
    Then listing "alice"'s credentials no longer includes "alice-git"

  @FR26
  Scenario: Register, list, update and remove user compute providers alongside platform providers
    Given a platform-configured compute provider "platform-docker" exists
    When "alice" registers a compute provider "alice-docker" referencing her valid credential
    Then listing compute providers returns both "alice-docker" and "platform-docker"
    When "alice" updates "alice-docker"'s endpoint configuration
    Then executions targeting "alice-docker" use the updated configuration
    When "alice" removes "alice-docker"
    Then listing compute providers no longer includes "alice-docker"

  @FR27
  Scenario Outline: Reject invalid credential or compute-provider management requests
    When "alice" submits <invalid_request>
    Then the request is rejected with a reason identifying the error

    Examples:
      | invalid_request                                                       |
      | a credential registration with missing required fields                |
      | an update or removal targeting an unknown credential                  |
      | a compute-provider registration referencing an unknown credential     |
      | a compute-provider registration with invalid connection parameters    |
      | an update or removal targeting an unknown compute provider            |
      | an update or removal targeting a platform-configured compute provider |

  @FR28
  Scenario Outline: Reject removing a compute provider in use
    Given "alice" has <dependency> on her registered compute provider "<provider>"
    When "alice" attempts to remove "<provider>"
    Then the request is rejected with a reason stating executions still depend on it
    And "<provider>" remains registered

    @docker
    Examples:
      | provider     | dependency                                                              |
      | alice-docker | an active execution running                                             |
      | alice-docker | an ended execution whose exclusive resources have not yet been released |

    @gitlab
    Examples:
      | provider     | dependency                                                              |
      | alice-gitlab | an active execution running                                             |
      | alice-gitlab | an ended execution whose exclusive resources have not yet been released |

  @FR29
  Scenario Outline: Reject removing a credential currently in use
    Given a compatible compute provider "<provider>" is registered and reachable
    And <dependency>
    When "alice" attempts to remove credential "alice-cred"
    Then the request is rejected with a reason stating the credential is in use
    And "alice-cred" remains registered

    @docker
    Examples:
      | provider        | dependency                                                                                |
      | platform-docker | "alice-cred" is referenced by registered compute provider "alice-host"                    |
      | platform-docker | "alice-cred" is referenced by an active execution                                         |
      | platform-docker | "alice-cred" is referenced by an ended execution whose exclusive resources are unreleased |

    @gitlab
    Examples:
      | provider        | dependency                                                                                |
      | gitlab-ci-relay | "alice-cred" is referenced by registered compute provider "alice-host"                    |
      | gitlab-ci-relay | "alice-cred" is referenced by an active execution                                         |
      | gitlab-ci-relay | "alice-cred" is referenced by an ended execution whose exclusive resources are unreleased |
