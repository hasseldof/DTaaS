import assert from 'node:assert/strict';
import {
  COMPOSE_FILE,
  COMPOSE_NETWORK_EDGE,
  queryPostgresText,
  requireLiveGitLabEnv,
  runDocker,
} from './poc-infra.js';
import type { AcceptanceWorld } from './world.js';

const RELAY = 'gitlab-acceptance-relay';
export const GITLAB_RELAY_CONTAINER = `dtaas-execms-poc-${RELAY}-1`;
export const GITLAB_RELAY_PROVIDER = 'gitlab-ci-relay';

const TERMINAL_PIPELINE_STATUSES = new Set([
  'success',
  'failed',
  'canceled',
  'skipped',
  'manual',
]);
const ACTIVE_JOB_STATUSES = new Set([
  'created',
  'waiting_for_resource',
  'preparing',
  'pending',
  'running',
  'canceling',
]);

interface GitLabJob {
  readonly id: number;
  readonly stage: string;
  readonly status: string;
  readonly started_at: string | null;
}

interface GitLabPipeline {
  readonly id: number;
  readonly status: string;
}

export function startGitLabRelay(): string {
  runDocker(['compose', '-f', COMPOSE_FILE, 'up', '-d', '--wait', RELAY]);
  return `http://${RELAY}:8080`;
}

export function interruptGitLab(world: AcceptanceWorld): void {
  runDocker([
    'network',
    'disconnect',
    COMPOSE_NETWORK_EDGE,
    GITLAB_RELAY_CONTAINER,
  ]);
  world.disconnectedLinks.push({
    network: COMPOSE_NETWORK_EDGE,
    container: GITLAB_RELAY_CONTAINER,
    aliases: [RELAY],
  });
}

export function setGitLabPipelineSearchBlocked(blocked: boolean): void {
  runDocker([
    'exec',
    GITLAB_RELAY_CONTAINER,
    'sh',
    '-c',
    blocked
      ? 'touch /tmp/block-pipeline-search'
      : 'rm -f /tmp/block-pipeline-search',
  ]);
}

function gitLabPipelineId(executionId: string): number {
  assert.match(executionId, /^[0-9a-f-]{36}$/i);
  const handle = queryPostgresText(
    'execms_executions',
    `SELECT platform_handle FROM execution_resource
     WHERE execution_id = '${executionId}' AND resource_kind = 'GITLAB_PIPELINE'`,
  );
  const id = handle.match(/:(\d+)$/)?.[1];
  assert.ok(
    id && !handle.includes('\n'),
    `Expected one pipeline for ${executionId}`,
  );
  return Number(id);
}

async function getGitLab(path: string): Promise<Response> {
  const { url, project, token } = requireLiveGitLabEnv();
  const api = `${url.replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(project)}`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(`${api}${path}`, {
      headers: { 'PRIVATE-TOKEN': token },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 429 && attempt < 4) {
      const retryAfterSec = Number(response.headers.get('retry-after') ?? '');
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 15_000)
          : 2_000 * (attempt + 1);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    assert.equal(response.status, 200, `GitLab ${path}`);
    return response;
  }
  throw new Error(`GitLab ${path} remained rate-limited (429)`);
}

async function getGitLabJson<T>(path: string): Promise<T> {
  return (await (await getGitLab(path)).json()) as T;
}

async function getGitLabPipeline<T>(
  executionId: string,
  suffix = '',
): Promise<T> {
  const id = gitLabPipelineId(executionId);
  return getGitLabJson<T>(`/pipelines/${id}${suffix}`);
}

export function gitLabPipelineIdOf(executionId: string): number {
  return gitLabPipelineId(executionId);
}

export async function gitLabExecuteJobTrace(
  executionId: string,
): Promise<string> {
  const jobs = await getGitLabPipeline<GitLabJob[]>(executionId, '/jobs');
  const job = jobs.find((entry) => entry.stage === 'execute');
  assert.ok(job, `Expected an execute job for ${executionId}`);
  return (await getGitLab(`/jobs/${job.id}/trace`)).text();
}

export async function runningGitLabJobIdentity(
  executionId: string,
): Promise<string> {
  const jobs = await getGitLabPipeline<GitLabJob[]>(executionId, '/jobs');
  const job = jobs.find(
    (entry) => entry.stage === 'execute' && entry.status === 'running',
  );
  assert.ok(
    job?.started_at,
    `Expected a running GitLab job for ${executionId}`,
  );
  return `${job.id}:${job.started_at}`;
}

export async function assertGitLabPipelineCanceled(
  executionId: string,
): Promise<void> {
  const pipeline = await getGitLabPipeline<{ status: string }>(executionId);
  assert.equal(pipeline.status, 'canceled');
}

export async function latestGitLabPipelineId(): Promise<number> {
  const [latest] = await getGitLabJson<GitLabPipeline[]>(
    '/pipelines?per_page=1&order_by=id&sort=desc',
  );
  return latest?.id ?? 0;
}

// Finds the execution's pipelines the way GitLab lists them, by the
// DTAAS_EXECUTION_ID variable, independent of what ExecMS recorded.
export async function findGitLabPipelines(
  executionId: string,
  createdAt: string,
): Promise<GitLabPipeline[]> {
  const since = new Date(Date.parse(createdAt) - 120_000).toISOString();
  const candidates = await getGitLabJson<GitLabPipeline[]>(
    `/pipelines?updated_after=${encodeURIComponent(since)}&per_page=100&order_by=id&sort=desc`,
  );
  const matched: GitLabPipeline[] = [];
  for (const candidate of candidates) {
    const variables = await getGitLabJson<{ key: string; value: string }[]>(
      `/pipelines/${candidate.id}/variables`,
    );
    if (
      variables.some(
        (v) => v.key === 'DTAAS_EXECUTION_ID' && v.value === executionId,
      )
    ) {
      matched.push(candidate);
    }
  }
  return matched;
}

async function activeGitLabResources(
  executionId: string,
  createdAt: string,
): Promise<string[]> {
  const active: string[] = [];
  for (const pipeline of await findGitLabPipelines(executionId, createdAt)) {
    if (!TERMINAL_PIPELINE_STATUSES.has(pipeline.status)) {
      active.push(`pipeline ${pipeline.id} ${pipeline.status}`);
    }
    const jobs = await getGitLabJson<GitLabJob[]>(
      `/pipelines/${pipeline.id}/jobs`,
    );
    for (const job of jobs) {
      if (ACTIVE_JOB_STATUSES.has(job.status)) {
        active.push(`job ${job.id} ${job.status}`);
      }
    }
  }
  return active;
}

export async function assertNoGitLabResourcesLeft(
  executionId: string,
  createdAt: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let active = await activeGitLabResources(executionId, createdAt);
  while (active.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    active = await activeGitLabResources(executionId, createdAt);
  }
  assert.deepEqual(
    active,
    [],
    `Execution ${executionId} still has GitLab resources`,
  );
}
