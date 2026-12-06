import {
  buildDtConfig,
  type DtFixtureOptions,
} from '../fixtures/dt-fixtures.js';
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
  if (resolved === 'gitlab-ci') {
    const gl = requireLiveGitLabEnv();
    const credId = await world.createCredential(username, {
      name: 'gitlab-ci-token',
      domain: 'compute_provider',
      host: new URL(gl.url).host,
      payload: { kind: 'token', token: gl.token },
    });
    await world.createProvider(username, {
      name: 'gitlab-ci',
      providerKind: 'gitlab',
      isContinuousSupported: false,
      maxJobDurationSec: 3600,
      priority: 10,
      config: {
        url: gl.url,
        project: gl.project,
        branch: gl.branch,
        runnerTag: gl.runnerTag,
      },
      credentialMetadataId: credId,
    });
    return 'gitlab-ci';
  }
  return resolved;
}

export function buildFixtureForProvider(
  world: AcceptanceWorld,
  dtName: string,
  providerName?: string,
  overrides: Partial<DtFixtureOptions> = {},
): Record<string, unknown> {
  if (providerName === 'gitlab-ci') {
    const gl = requireLiveGitLabEnv();
    return buildDtConfig('at-gitlab-oneoff', {
      stubBaseUrl: world.getStubBaseUrl(),
      providerName: 'gitlab-ci',
      gitlabDtName:
        dtName === 'at-oneoff-failing' ? 'at-oneoff-failing' : dtName,
      gitlabBranch: gl.branch,
      gitlabRunnerTag: gl.runnerTag,
      withConnections: dtName !== 'at-oneoff-offline',
      ...overrides,
    });
  }

  const useCreds =
    overrides.withConnections !== false && dtName === 'at-oneoff';
  const resolvedDataCred =
    'dataCredName' in overrides ? overrides.dataCredName : 'alice-data-cred';
  const resolvedCeCred =
    'ceCredName' in overrides ? overrides.ceCredName : 'alice-ce-cred';
  const resolvedCptCred =
    'cptCredName' in overrides ? overrides.cptCredName : 'alice-cpt-cred';
  return buildDtConfig(dtName, {
    stubBaseUrl: world.getStubBaseUrl(),
    providerName,
    ...(useCreds
      ? {
          ...(resolvedDataCred ? { dataCredName: resolvedDataCred } : {}),
          ...(resolvedCeCred ? { ceCredName: resolvedCeCred } : {}),
          ...(resolvedCptCred ? { cptCredName: resolvedCptCred } : {}),
        }
      : {}),
    ...overrides,
  });
}

export async function submitExecutionConfig(
  world: AcceptanceWorld,
  username: string,
  dtConfig: Record<string, unknown>,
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
