import {
  After,
  Before,
  BeforeAll,
  type ITestCaseHookParameter,
  setDefaultTimeout,
  setWorldConstructor,
} from '@cucumber/cucumber';
import {
  GITLAB_RELAY_CONTAINER,
  setGitLabPipelineSearchBlocked,
} from './gitlab-relay.js';
import {
  assertPocTestTimeouts,
  clearStubEvents,
  COMPOSE_NETWORK_CONTROL,
  COMPOSE_NETWORK_EDGE,
  DOCKER_TLS_CONTAINER,
  EM_BASE_URL,
  fetchKeycloakToken,
  getPublishedPorts,
  GITLAB_SETTLE_TIMEOUT_MS,
  POSTGRES_CONTAINER,
  runDocker,
  setDockerTlsBlockDelete,
  setStubAuthPolicy,
  waitForHealthReady,
} from './poc-infra.js';
import { AcceptanceWorld } from './world.js';

setDefaultTimeout(45_000);
setWorldConstructor(AcceptanceWorld);

let scenarioCounter = 0;
const scenarioStartedAt = new WeakMap<AcceptanceWorld, number>();

async function cleanupUserState(username: string, password: string) {
  const auth = await fetchKeycloakToken(username, password, 'dtaas').catch(
    () => undefined,
  );
  if (!auth) return;
  const headers = { Authorization: `Bearer ${auth.token}` };

  // 1. Terminate any stale active executions owned by this test user
  const execsRes = await fetch(`${EM_BASE_URL}/me/executions`, { headers });
  if (execsRes.ok) {
    const execs = (await execsRes.json()) as Array<{
      id: string;
      status: string;
    }>;
    const active = execs.filter(
      (e) =>
        e.status === 'starting' ||
        e.status === 'running' ||
        e.status === 'terminating',
    );
    for (const e of active) {
      if (e.status === 'starting' || e.status === 'running') {
        await fetch(`${EM_BASE_URL}/executions/${e.id}/terminate`, {
          method: 'POST',
          headers,
        }).catch(() => {});
      }
    }
    const deadline = Date.now() + GITLAB_SETTLE_TIMEOUT_MS;
    for (const e of active) {
      while (Date.now() < deadline) {
        const res = await fetch(`${EM_BASE_URL}/executions/${e.id}`, {
          headers,
        });
        if (!res.ok) break;
        const body = (await res.json()) as {
          status: string;
          releaseState: string;
          reachability: { isReachable: boolean };
        };
        if (
          ['completed', 'failed', 'terminated'].includes(body.status) &&
          body.releaseState !== 'pending'
        ) {
          break;
        }
        // A termination waiting for an unreachable provider cannot progress.
        if (body.status === 'terminating' && !body.reachability.isReachable) {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  // 2. Delete stale user-owned compute providers
  const provsRes = await fetch(`${EM_BASE_URL}/me/compute-providers`, {
    headers,
  });
  if (provsRes.ok) {
    const provs = (await provsRes.json()) as Array<{ id: string }>;
    for (const p of provs) {
      await fetch(`${EM_BASE_URL}/compute-providers/${p.id}`, {
        method: 'DELETE',
        headers,
      }).catch(() => {});
    }
  }

  // 3. Delete stale user-owned credentials
  const credsRes = await fetch(`${EM_BASE_URL}/me/credentials`, { headers });
  if (credsRes.ok) {
    const creds = (await credsRes.json()) as Array<{ id: string }>;
    for (const c of creds) {
      for (let i = 0; i < 6; i += 1) {
        const res = await fetch(`${EM_BASE_URL}/credentials/${c.id}`, {
          method: 'DELETE',
          headers,
        }).catch(() => undefined);
        if (!res || res.status !== 409) break;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }
}

BeforeAll({ timeout: 2 * GITLAB_SETTLE_TIMEOUT_MS }, async function () {
  try {
    await waitForHealthReady(EM_BASE_URL, 10_000);
  } catch {
    throw new Error(
      `PoC Execution Manager is not ready at ${EM_BASE_URL}. Start it with: node poc/scripts/stack-up.mjs --test-timeouts`,
    );
  }
  assertPocTestTimeouts();

  try {
    const pgPorts = getPublishedPorts(POSTGRES_CONTAINER);
    if (pgPorts.length > 0) {
      process.stderr.write(
        `\n[WARN] Control-plane container ${POSTGRES_CONTAINER} publishes host ports (${pgPorts.replace(/\r?\n/g, ', ')}).\n` +
          `       compose.dev-ports.yml is active - @NF12 and @NF15 require isolated poc/compose.poc.yml.\n\n`,
      );
    }
  } catch {
    // ignore if running against a non-local stack
  }

  setDockerTlsBlockDelete(false);
  // An aborted run can leave a provider link cut or the relay blocking.
  const links = [
    [COMPOSE_NETWORK_CONTROL, DOCKER_TLS_CONTAINER, 'docker-remote-tls'],
    [COMPOSE_NETWORK_EDGE, GITLAB_RELAY_CONTAINER, 'gitlab-acceptance-relay'],
  ];
  for (const [network, container, alias] of links) {
    try {
      runDocker(['network', 'connect', '--alias', alias, network, container]);
    } catch {
      // already connected, or the relay runs only for the GitLab suite
    }
  }
  try {
    setGitLabPipelineSearchBlocked(false);
  } catch {
    // the relay runs only for the GitLab suite
  }
  await cleanupUserState('alice', 'alice-pass');
  await cleanupUserState('bob', 'bob-pass');
});

Before(async function (this: AcceptanceWorld, ctx: ITestCaseHookParameter) {
  scenarioCounter += 1;
  scenarioStartedAt.set(this, Date.now());
  const tags = ctx.pickle.tags.map((t) => t.name).join(' ');
  process.stdout.write(
    `[${scenarioCounter}] ${ctx.pickle.name}${tags ? ` (${tags})` : ''} ... `,
  );

  setDockerTlsBlockDelete(false);
  await setStubAuthPolicy('git-private', 'alice-git-token-v1');
  await setStubAuthPolicy('ce', null);
  await setStubAuthPolicy('cpt', null);
  await setStubAuthPolicy('data', null);
  await clearStubEvents();
});

After(
  { timeout: GITLAB_SETTLE_TIMEOUT_MS + 45_000 },
  async function (this: AcceptanceWorld, ctx: ITestCaseHookParameter) {
    const isGitLab = ctx.pickle.tags.some((tag) => tag.name === '@gitlab');
    const cleanupDeadline = Date.now() + GITLAB_SETTLE_TIMEOUT_MS;
    this.reconnectDockerLinks();
    this.cleanupTempInfra();

    // Terminate any active executions left running by the scenario
    for (const id of [...this.createdExecutionIds]) {
      for (const user of this.users.keys()) {
        const check = await this.requestAs(user, 'GET', `/executions/${id}`);
        if (check.status !== 200) continue;
        const body = check.json as { status: string; releaseState: string };
        if (body.status === 'starting' || body.status === 'running') {
          await this.requestAs(user, 'POST', `/executions/${id}/terminate`);
        }
        if (
          body.status === 'starting' ||
          body.status === 'running' ||
          body.status === 'terminating' ||
          body.releaseState === 'pending'
        ) {
          await this.waitForExecution(
            user,
            id,
            (d) =>
              (d.status === 'completed' ||
                d.status === 'failed' ||
                d.status === 'terminated') &&
              d.releaseState !== 'pending',
            isGitLab ? Math.max(0, cleanupDeadline - Date.now()) : 15_000,
          ).catch(() => {});
        }
        break;
      }
    }

    for (const { user, id } of [...this.createdProviderIds].reverse()) {
      let res = await this.requestAs(
        user,
        'DELETE',
        `/compute-providers/${id}`,
      ).catch(() => undefined);
      for (let i = 0; i < 8 && res?.status === 409; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        res = await this.requestAs(
          user,
          'DELETE',
          `/compute-providers/${id}`,
        ).catch(() => undefined);
      }
    }
    // Grant revocation is queued separately from resource release.
    const credentialCleanupDeadline = Date.now() + 15_000;
    let credentialCleanupConflict: string | undefined;
    for (const { user, id } of [...this.createdCredentialIds].reverse()) {
      let res = await this.requestAs(
        user,
        'DELETE',
        `/credentials/${id}`,
      ).catch(() => undefined);
      while (res?.status === 409 && Date.now() < credentialCleanupDeadline) {
        await new Promise((r) => setTimeout(r, 250));
        res = await this.requestAs(user, 'DELETE', `/credentials/${id}`).catch(
          () => undefined,
        );
      }
      if (res?.status === 409) {
        credentialCleanupConflict ??= `Credential ${id}: ${res.bodyText}`;
      }
    }

    await setStubAuthPolicy('git-private', 'alice-git-token-v1').catch(
      () => {},
    );
    await setStubAuthPolicy('ce', null).catch(() => {});
    await setStubAuthPolicy('cpt', null).catch(() => {});
    await setStubAuthPolicy('data', null).catch(() => {});
    await this.closeMqtt();
    await waitForHealthReady(this.baseUrl, 15_000).catch(() => {});
    const elapsedSec = (
      (Date.now() - (scenarioStartedAt.get(this) ?? Date.now())) /
      1000
    ).toFixed(1);
    const status = credentialCleanupConflict
      ? 'FAILED'
      : (ctx.result?.status ?? 'UNKNOWN');
    process.stdout.write(`${status} (${elapsedSec}s)\n`);
    if (credentialCleanupConflict) {
      throw new Error(
        `Scenario credential cleanup timed out: ${credentialCleanupConflict}`,
      );
    }
  },
);
