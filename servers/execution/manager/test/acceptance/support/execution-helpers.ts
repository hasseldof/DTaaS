import {
  buildDtConfig,
  type DtConfigPayload,
  type DtFixtureOptions,
} from '../fixtures/dt-fixtures.js';
import {
  assertNoGitLabResourcesLeft,
  GITLAB_RELAY_PROVIDER,
  startGitLabRelay,
} from './gitlab-relay.js';
import {
  listExecutionContainerIds,
  listExecutionNetworkIds,
  requireLiveGitLabEnv,
} from './poc-infra.js';
import type { AcceptanceWorld } from './world.js';

export async function setupStandardUserCredentials(
  world: AcceptanceWorld,
  username: string,
): Promise<void> {
  const stubHostPort = new URL(world.getStubBaseUrl()).host;
  await world.createCredential(username, {
    name: `${username}-git-cred`,
    domain: 'asset_store',
    host: 'test-stubs:8443',
    payload: { kind: 'token', token: 'alice-git-token-v1' },
  });
  await world.createCredential(username, {
    name: `${username}-data-cred`,
    domain: 'asset_store',
    host: stubHostPort,
    payload: { kind: 'token', token: 'alice-data-token-v1' },
  });
  await world.createCredential(username, {
    name: `${username}-ce-cred`,
    domain: 'external_service',
    host: stubHostPort,
    payload: { kind: 'token', token: 'alice-ce-token-v1' },
  });
  await world.createCredential(username, {
    name: `${username}-cpt-cred`,
    domain: 'physical_twin',
    host: stubHostPort,
    payload: { kind: 'token', token: 'alice-cpt-token-v1' },
  });
}

export async function ensureProviderReady(
  world: AcceptanceWorld,
  username: string,
  providerLabel: string,
): Promise<string> {
  const resolved = world.resolveProviderName(providerLabel);
  if (resolved !== 'gitlab-ci' && resolved !== GITLAB_RELAY_PROVIDER)
    return resolved;
  await registerGitLabProvider(world, username, 'gitlab-ci', {
    viaRelay: resolved === GITLAB_RELAY_PROVIDER,
  });
  return 'gitlab-ci';
}

export async function registerGitLabProvider(
  world: AcceptanceWorld,
  username: string,
  name: string,
  options: {
    readonly viaRelay?: boolean;
    readonly url?: string;
    readonly token?: string;
    readonly credentialName?: string;
  } = {},
): Promise<string> {
  const gl = requireLiveGitLabEnv();
  const url = options.url ?? (options.viaRelay ? startGitLabRelay() : gl.url);
  const credentialMetadataId = await world.createCredential(username, {
    name: options.credentialName ?? `${name}-token`,
    domain: 'compute_provider',
    host: new URL(url).host,
    payload: { kind: 'token', token: options.token ?? gl.token },
  });
  return world.createProvider(username, {
    name,
    providerKind: 'gitlab',
    isContinuousSupported: false,
    maxJobDurationSec: 3600,
    priority: 10,
    config: {
      url,
      project: gl.project,
      branch: gl.branch,
      ...(gl.runnerTag ? { runnerTag: gl.runnerTag } : {}),
    },
    credentialMetadataId,
  });
}

export function buildFixtureForProvider(
  world: AcceptanceWorld,
  dtName: string,
  providerName?: string,
  overrides: Partial<DtFixtureOptions> = {},
): DtConfigPayload {
  const useCreds =
    overrides.withConnections !== false && dtName === 'at-oneoff';
  const resolvedDataCred =
    'dataCredName' in overrides ? overrides.dataCredName : 'alice-data-cred';
  const resolvedCeCred =
    'ceCredName' in overrides ? overrides.ceCredName : 'alice-ce-cred';
  const resolvedCptCred =
    'cptCredName' in overrides ? overrides.cptCredName : 'alice-cpt-cred';
  const options: DtFixtureOptions = {
    stubBaseUrl: world.getStubBaseUrl(),
    providerName,
    // GitLab cannot enforce resource limits, so Ci requests none there.
    resourceLimits: !(providerName && world.isGitLabProvider(providerName)),
    ...(useCreds
      ? {
          ...(resolvedDataCred ? { dataCredName: resolvedDataCred } : {}),
          ...(resolvedCeCred ? { ceCredName: resolvedCeCred } : {}),
          ...(resolvedCptCred ? { cptCredName: resolvedCptCred } : {}),
        }
      : {}),
    ...overrides,
  };
  const named = (name: string | undefined) =>
    name === undefined ? undefined : world.actualName(name);
  return buildDtConfig(dtName, {
    ...options,
    providerName: named(options.providerName),
    dataCredName: named(options.dataCredName),
    ceCredName: named(options.ceCredName),
    cptCredName: named(options.cptCredName),
    gitCredName: named(options.gitCredName),
  });
}

export async function submitExecutionConfig(
  world: AcceptanceWorld,
  username: string,
  dtConfig: DtConfigPayload,
): Promise<string> {
  const res = await world.requestAs(
    username,
    'POST',
    '/me/executions',
    dtConfig,
  );
  if (res.status !== 202) {
    throw new Error(
      `Expected 202 Accepted when starting execution, got ${res.status}: ${res.bodyText}`,
    );
  }
  const id = (res.json as { id: string }).id;
  world.createdExecutionIds.push(id);
  world.lastExecutionId = id;
  return id;
}

export async function assertNoExecutionResourcesLeft(
  executionId: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const containers = listExecutionContainerIds(executionId);
    const networks = listExecutionNetworkIds(executionId);
    if (containers.length === 0 && networks.length === 0) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Execution ${executionId} leaked containers=${JSON.stringify(
      listExecutionContainerIds(executionId),
    )} networks=${JSON.stringify(listExecutionNetworkIds(executionId))}`,
  );
}

export async function assertNoProviderResourcesLeft(
  world: AcceptanceWorld,
  execution: { readonly id: string; readonly createdAt: string },
): Promise<void> {
  if (world.onGitLab) {
    await assertNoGitLabResourcesLeft(execution.id, execution.createdAt);
  } else {
    await assertNoExecutionResourcesLeft(execution.id);
  }
}
