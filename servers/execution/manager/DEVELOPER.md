# Developer Instructions

## Commands

Run from `servers/execution/manager/`:

```bash
yarn install          # Install dependencies
npm run build         # Compile TypeScript (src/ and test/) into dist/
npm run syntax:check  # Run ESLint (includes AD1 import boundaries & dt-configuration purity)
npm run format        # Format TypeScript files with Prettier
npm run circular:check # Verify zero circular dependencies in src/ via madge
npm run test          # Run Jest unit + e2e tests with coverage
npm run check:final   # Run syntax, format, circular, build, and test in parallel
```

### Live Infrastructure Integration Tests

Requires Docker with `poc/compose.poc.yml` + the dev-ports override so PostgreSQL, OpenBao, RabbitMQ, Docker socket proxy, mTLS proxy, and test stubs are reachable from the host test process:

```bash
docker compose -f poc/compose.poc.yml -f poc/compose.dev-ports.yml up -d --build --wait
RUN_LIVE_INTEGRATION=1 npm run test:integration
docker compose -f poc/compose.poc.yml -f poc/compose.dev-ports.yml down -v --remove-orphans
```

### Gherkin Acceptance Tests (`@cucumber/cucumber`)

Acceptance suites execute against the isolated PoC Compose stack (`poc/compose.poc.yml` only — no host dev ports exposed on PostgreSQL, OpenBao, or Docker proxies):

```bash
docker compose -f poc/compose.poc.yml up -d --build --wait
npm run test:acceptance -- --tags "not @gitlab"
docker compose -f poc/compose.poc.yml down -v --remove-orphans
```

To also run the live `@gitlab` scenarios against a real GitLab instance and runner, export:

```bash
export ACCEPTANCE_GITLAB_URL=https://gitlab.example.org
export ACCEPTANCE_GITLAB_PROJECT=group/dtaas-project
export ACCEPTANCE_GITLAB_TOKEN=<api-token>
export ACCEPTANCE_GITLAB_BRANCH=main       # optional (default: main)
export ACCEPTANCE_GITLAB_RUNNER_TAG=docker # optional (default: docker)
npm run test:acceptance
```

## Module Structure (`src/`)

- `config/` — YAML + environment config loader and Zod schema.
- `common/` — `AppError`, RFC 9457 `ProblemDetailsFilter`, YAML body middleware, clock & UUIDv7 utilities.
- `auth/` — OIDC JWT verifier (`jose`), claim mapper, authorization policies, global `AuthGuard`.
- `database/` — 3 isolated PostgreSQL pools, SQL migration runner, DB readiness check.
- `dt-configuration/` — Dependency-isolated `v1alpha1` parser/normalizer (`src/dt-configuration/` forbids Node/infra imports).
- `credentials/` — Credential metadata repository, OpenBao & in-memory stores, least-privilege execution grants, `pg-boss` purge queue.
- `provider-registry/` — Compute-provider metadata repository, placement evaluator, YAML boot loader.
- `bootstrap/` — Ordered startup sync for platform credentials & compute providers.
- `assets/` — Asset stager (`git` + `inline` stores) building tar archives without leaking secrets.
- `provider-adapters/` — `DockerComputeProviderAdapter` (socket proxy & mTLS, tmpfs RAM-only `/run/dt-runtime` bundle) and `GitLabComputeProviderAdapter` (parent-child pipeline bridge, `DTAAS_RUNTIME_CONFIG` file variable).
- `mqtt/` — Resilient MQTT 3.1.1 client adapter and status notification publisher.
- `executions/` — REST controller, scheduler and reconciliation service, pure lifecycle and reconciliation rules (`domain/`), `pg-boss` job worker, action and observation task services, and PostgreSQL unit of work.
- `openapi/` & `health/` — OpenAPI 3.1 generator and liveness/readiness probes.

## Module Structure (`test/`)

- `test/unit/` — Unit tests per module plus `dt-configuration/example-fixtures.spec.ts` validating `examples/dt-configs/*.yaml`.
- `test/contracts/` — Reusable repository & secret-store contract suites shared by memory/unit and live PostgreSQL/OpenBao tests.
- `test/e2e/` — Full NestJS HTTP app tests via Supertest.
- `test/integration/` — Live Docker, PostgreSQL, OpenBao, RabbitMQ, and GitLab contract-double integration tests.
- `test/acceptance/` — `@cucumber/cucumber` Gherkin features (`FR1`–`FR30`, `NF1`–`NF20`), fixtures, support world/hooks, and step definitions.
