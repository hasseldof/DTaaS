# Execution Manager

The Execution Manager (ExecMS) is the DTaaS microservice responsible for running, monitoring, saving, and terminating digital twins (DTs) across multiple compute providers (Docker hosts and GitLab CI) for authenticated DTaaS users.

## Architecture Overview

- **Three isolated PostgreSQL databases** (`execms_executions`, `execms_credentials`, `execms_providers`) managed via `pg-boss` worker queues and transactional outbox publishing (`SKIP LOCKED`).
- **Credentials & secrets registry** backed by OpenBao (AppRole authentication, KV v2) or an in-memory store (`storeKind: memory` for testing). Plaintext secrets are never stored in PostgreSQL, execution snapshots, REST responses, or logs; containers receive runtime connections exclusively via a `0600` tmpfs file (`/run/dt-runtime/runtime-config.json`).
- **Compute-provider registry & placement** supporting platform-configured YAML providers and user-registered Docker (`http`, `https` mTLS, `tcp`) and GitLab CI providers.
- **`v1alpha1` DT configuration interpreter** accepting a multi-document YAML stream or a JSON array of part documents (`manifest`, `asset`, `infrastructure`, `external-service`, `physical-twin`) with staged assets (`git` and `inline`), linked data, external services, physical twins, resource limits, and lifecycle commands (`execute`, `save`, `terminate`).
- **OIDC JWT bearer authentication** (`jose` against configurable JWKS URI / issuer / audience, or `mode: dev`) and owner-only authorization policies.
- **Outbound MQTT 3.1.1 status publisher** emitting secret-free execution lifecycle events to `<topicPrefix>/personal/<ownerId>/executions/<executionId>` (`QoS 1`, `retain: false`).

## Quick Start (PoC Compose Stack)

A self-contained proof-of-concept Compose stack lives under [`poc/compose.poc.yml`](./poc/compose.poc.yml) with PostgreSQL, OpenBao, Docker socket proxy, mTLS Docker proxy, Keycloak (`dtaas` and `dtaas-alt` realms), RabbitMQ MQTT, Traefik reverse proxy, and test stubs (including `git-http-backend`):

```bash
cd servers/execution/manager
docker compose -f poc/compose.poc.yml up -d --build --wait
curl http://127.0.0.1:18088/execution-manager/health/ready
```

Canonical `v1alpha1` DT configuration examples are available in [`examples/dt-configs/`](./examples/dt-configs/).

## Configuration

Settings load in precedence order: built-in defaults, a YAML config file (`-c` / `--config`, `EXECUTION_MANAGER_CONFIG_PATH`, or `./execution-manager.yaml`), and environment variables:

| Section | Key Environment Variables |
| :--- | :--- |
| Server | `EXECUTION_MANAGER_HOSTNAME`, `EXECUTION_MANAGER_PORT`, `EXECUTION_MANAGER_ROUTE_PREFIX` |
| Database | `EXECUTION_MANAGER_DATABASE_URL` (or `EXECUTION_MANAGER_DB_{EXECUTIONS,CREDENTIALS,PROVIDERS}_URL`), `EXECUTION_MANAGER_DB_AUTO_MIGRATE`, `EXECUTION_MANAGER_DB_POOL_MAX` |
| Auth | `EXECUTION_MANAGER_AUTH_MODE` (`oidc` \| `dev`), `EXECUTION_MANAGER_AUTH_ISSUER_URL`, `EXECUTION_MANAGER_AUTH_JWKS_URI`, `EXECUTION_MANAGER_AUTH_AUDIENCE`, `EXECUTION_MANAGER_AUTH_DEV_SUB` |
| Credentials | `EXECUTION_MANAGER_CREDENTIALS_STORE_KIND` (`openbao` \| `memory`), `EXECUTION_MANAGER_CREDENTIALS_FILE`, `EXECUTION_MANAGER_OPENBAO_{URL,MOUNT_PATH,ROLE_ID,SECRET_ID,SECRET_ID_FILE,TOKEN}` |
| Providers | `EXECUTION_MANAGER_PROVIDERS_FILE`, `EXECUTION_MANAGER_PROVIDERS_DELETE_MARKER_TTL_SEC` |
| Executions | `EXECUTION_MANAGER_EXECUTIONS_{START_DEADLINE_SEC,OBSERVE_INTERVAL_SEC,OBSERVE_TIMEOUT_SEC,ABORT_GRACE_SEC,SWEEP_INTERVAL_MS}` |
| Assets | `EXECUTION_MANAGER_ASSETS_{MAX_FILES,MAX_TOTAL_BYTES,GIT_TIMEOUT_MS}` |
| MQTT | `EXECUTION_MANAGER_MQTT_{ENABLED,URL,USERNAME,PASSWORD,PASSWORD_FILE,TOPIC_PREFIX}` |

## HTTP/REST API

Unless `server.routePrefix` is cleared, routes are served under `/<routePrefix>` (default `/execution-manager`). Errors follow RFC 9457 (`application/problem+json`). The full OpenAPI 3.1 specification is served at `GET /execution-manager/openapi.json`.

- **Health (unauthenticated):** `GET /health/live`, `GET /health/ready`
- **Executions:**
  - `POST /me/executions` (`202` Accepted with `Location`)
  - `GET /me/executions`, `GET /executions`, `GET /executions/:id` (with `outputAfterId` / `outputLimit`)
  - `POST /executions/:id/save` (`202` Accepted)
  - `POST /executions/:id/terminate` (`202` Accepted)
- **Credentials:** `POST /me/credentials`, `GET /me/credentials`, `GET /platform/credentials`, `GET /credentials`, `GET /credentials/:id`, `PUT /credentials/:id/secret`, `DELETE /credentials/:id`
- **Compute Providers:** `POST /me/compute-providers`, `GET /me/compute-providers`, `GET /platform/compute-providers`, `GET /compute-providers`, `GET /compute-providers/:id`, `PATCH /compute-providers/:id`, `DELETE /compute-providers/:id`

## MQTT Events

Events are published at QoS 1 (`retain: false`) to:

`<topicPrefix>/personal/<ownerId>/executions/<executionId>`

Event types include `execution.status_changed`, `execution.save_updated`, and `execution.reachability_changed`. No secrets or command-line credentials are emitted on MQTT topics.

## License

Owned by [The INTO-CPS Association](https://into-cps.org/) and licensed under [LICENSE.md](./LICENSE.md).
