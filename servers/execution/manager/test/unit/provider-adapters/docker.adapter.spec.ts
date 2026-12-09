import { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import {
  AssetSourceUnavailableError,
  type IAssetStager,
} from '../../../src/assets/index.js';
import { AppError } from '../../../src/common/errors/app.error.js';
import type { NormalizedDtConfig } from '../../../src/dt-configuration/index.js';
import {
  DockerComputeProviderAdapter,
  type IDockerClient,
  type IDockerClientFactory,
  type IDockerContainer,
  type IDockerContainerInspect,
  type IDockerExecInspect,
} from '../../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../../src/provider-registry/index.js';

function makeSnapshot(): ComputeProviderSnapshot {
  return {
    computeProviderId: 'cp-docker',
    name: 'local-docker',
    providerKind: 'docker',
    maxJobDurationSec: 0,
    config: {
      url: 'http://docker-socket-proxy:2375',
      defaultUser: '1000:1000',
    },
    capabilities: { gpuCount: 0 },
  };
}

function makeDtConfig(withConn = true): NormalizedDtConfig {
  return {
    manifest: {
      id: 'dt-1',
      version: '1.0.0',
      mode: 'one_off',
      workingDir: '/dt',
      lifecycle: {
        execute: ['python', '/dt/run.py'],
        save: ['/dt/save.sh'],
      },
      ...(withConn ? { parameters: { stepSec: 1 } } : {}),
    },
    assets: [
      {
        name: 'code',
        mode: 'stage',
        targetPath: '/dt',
        source: { type: 'inline', files: { 'run.py': 'print(1)' } },
      },
    ],
    infrastructure: {
      image: 'python:3.12-slim',
      timeouts: {
        stagingSec: 60,
        maxRuntimeSec: 300,
        saveSec: 30,
        terminateSec: 30,
      },
    },
    externalServices: withConn
      ? [
          {
            name: 'influx',
            endpoint: 'https://influx.lab.example.org:8086',
          },
        ]
      : [],
    physicalTwins: [],
    rawDocuments: [],
  };
}

function makeStagingClient(
  container: Partial<IDockerContainer>,
): IDockerClient {
  const notFound = Object.assign(new Error('not found'), { statusCode: 404 });
  return {
    ping: async () => {},
    imageExists: async () => true,
    getContainer: () => ({
      inspect: async () => {
        throw notFound;
      },
    }),
    getNetwork: () => ({ inspect: async () => ({}) }),
    createContainer: async () => ({ id: 'cid-1', ...container }),
  } as unknown as IDockerClient;
}

function makeStartCtx() {
  return {
    executionId: 'e1',
    config: makeDtConfig(false),
    snapshot: makeSnapshot(),
    secrets: {},
    resources: [],
    priorAttemptedMutation: false,
    firstAttemptAt: new Date('2026-12-03T12:00:00Z'),
    markAttemptedMutation: async () => {},
    recordResource: async () => {},
  };
}

describe('DockerComputeProviderAdapter', () => {
  it('leaves attempted_mutation=false on pre-allocation outage and executes ordered start with staging + tmpfs delivery', async () => {
    const events: string[] = [];
    let pingFail = true;
    const removed: string[] = [];

    const fakeContainer: IDockerContainer = {
      id: 'cid-1',
      inspect: async () => {
        const err = new Error('not found') as Error & { statusCode?: number };
        err.statusCode = 404;
        throw err;
      },
      putArchive: async (archive) => {
        events.push('putArchive');
        for await (const chunk of archive as AsyncIterable<unknown>) {
          void chunk;
        }
      },
      start: async () => {
        events.push('container.start');
      },
      exec: async (opts) => {
        events.push(`exec:${opts.Cmd[0]}`);
        return {
          id: 'exec-tmpfs',
          inspect: async () => ({ Running: false, ExitCode: 0 }),
          startAndDrain: async (stdin) => {
            events.push(`tmpfsBytes:${stdin?.byteLength ?? 0}`);
            return '';
          },
        };
      },
      logs: async () => Buffer.alloc(0),
      stop: async () => {},
      remove: async () => {
        removed.push('cid-1');
      },
    };

    const fakeClient: IDockerClient = {
      ping: async () => {
        if (pingFail) {
          const err = new Error('connect ECONNREFUSED') as Error & {
            code?: string;
          };
          err.code = 'ECONNREFUSED';
          throw err;
        }
      },
      imageExists: async () => true,
      pullImage: async () => {},
      createNetwork: async (opts) => {
        events.push(`createNetwork:${opts.Name}`);
        return { inspect: async () => ({}), remove: async () => {} };
      },
      getNetwork: (name) => ({
        inspect: async () => {
          const err = new Error('missing') as Error & { statusCode?: number };
          err.statusCode = 404;
          throw err;
        },
        remove: async () => {
          removed.push(name);
        },
      }),
      listNetworks: async () => [{ Id: 'net-1', Name: 'dtaas-exec-e1' }],
      createContainer: async (opts) => {
        events.push(`createContainer:${opts.name}`);
        return fakeContainer;
      },
      getContainer: () => fakeContainer,
      listContainers: async () => [{ Id: 'cid-1' }],
      getExec: () => ({
        inspect: async () => ({ Running: false, ExitCode: 0 }),
      }),
    };

    const stager: IAssetStager = {
      stageAll: async (_artifacts, _creds, deliver) => {
        events.push('stageAll');
        await deliver(Readable.from([Buffer.from('tar')]));
      },
    };

    const factory: IDockerClientFactory = { createClient: () => fakeClient };
    const adapter = new DockerComputeProviderAdapter(factory, stager);

    let mutated = false;
    const resources: Array<{
      kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE';
      platformHandle: string;
    }> = [];
    const ctxBase = {
      executionId: 'e1',
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
      priorAttemptedMutation: false,
      firstAttemptAt: new Date('2026-12-03T12:00:00Z'),
      markAttemptedMutation: async () => {
        mutated = true;
        events.push('markAttemptedMutation');
      },
      recordResource: async (
        kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE',
        platformHandle: string,
      ) => {
        resources.push({ kind, platformHandle });
        events.push(`recordResource:${kind}`);
      },
    };

    const unreachableRes = await adapter.start(ctxBase);
    expect(unreachableRes.outcome).toBe('unreachable');
    expect(mutated).toBe(false);
    expect(resources).toEqual([]);

    pingFail = false;
    const startedRes = await adapter.start(ctxBase);
    expect(startedRes).toEqual({ outcome: 'started', phase: 'running' });
    expect(mutated).toBe(true);
    expect(events).toEqual([
      'markAttemptedMutation',
      'recordResource:DOCKER_NETWORK',
      'createNetwork:dtaas-exec-e1',
      'recordResource:DOCKER_CONTAINER',
      'createContainer:dtaas-exec-e1',
      'stageAll',
      'putArchive',
      'container.start',
      'exec:/bin/sh',
      expect.stringMatching(/^tmpfsBytes:[1-9]/),
    ]);
  });

  it('returns unreachable when asset staging fails transiently and start_failed when it fails permanently', async () => {
    let stagingError: Error = new AssetSourceUnavailableError(
      'Failed to clone git asset "https://gitlab.example.org/dt.git": Could not resolve host: gitlab.example.org',
    );
    const adapter = new DockerComputeProviderAdapter(
      { createClient: () => makeStagingClient({}) },
      {
        stageAll: async () => {
          throw stagingError;
        },
      },
    );

    await expect(adapter.start(makeStartCtx())).resolves.toMatchObject({
      outcome: 'unreachable',
    });

    stagingError = new AppError(
      'bad_request',
      'Failed to clone git asset "https://gitlab.example.org/dt.git": Repository not found',
    );
    await expect(adapter.start(makeStartCtx())).resolves.toMatchObject({
      outcome: 'failed',
      reason: 'start_failed',
    });
  });

  it('passes the start abort signal to the archive upload while staging assets', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const adapter = new DockerComputeProviderAdapter(
      {
        createClient: () =>
          makeStagingClient({
            putArchive: async (_archive, _path, signal) => {
              signals.push(signal);
            },
            start: async () => {},
          }),
      },
      {
        stageAll: async (_artifacts, _creds, deliver) => {
          await deliver(Readable.from([Buffer.from('tar')]));
        },
      },
    );
    const controller = new AbortController();

    await expect(
      adapter.start({ ...makeStartCtx(), signal: controller.signal }),
    ).resolves.toEqual({ outcome: 'started', phase: 'running' });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBe(controller.signal);
  });

  it('recovers running container blocked at .ready gate, records script handle before exec.start, observes OOM, stops non-destructively, and releases plural resources', async () => {
    const events: string[] = [];
    let containerState: IDockerContainerInspect['State'] = {
      Status: 'running',
      Running: true,
      ExitCode: 0,
      OOMKilled: false,
    };
    let readyExists = false;
    const execInspectMap = new Map<string, IDockerExecInspect>([
      ['exec-busy', { Running: false, ExitCode: 0 }],
    ]);

    const container: IDockerContainer = {
      id: 'dtaas-exec-e2',
      inspect: async () => ({ Id: 'dtaas-exec-e2', State: containerState }),
      putArchive: async () => {},
      start: async () => {},
      exec: async (opts) => {
        if (opts.Cmd[0] === 'test') {
          return {
            id: 'probe-ready',
            inspect: async () => ({
              Running: false,
              ExitCode: readyExists ? 0 : 1,
            }),
            startAndDrain: async () => '',
          };
        }
        if (opts.Cmd.join(' ').includes('tar -xf')) {
          return {
            id: 'deliver-tar',
            inspect: async () => ({ Running: false, ExitCode: 0 }),
            startAndDrain: async () => {
              readyExists = true;
              events.push('recovered-tmpfs');
              return '';
            },
          };
        }
        return {
          id: 'save-exec-99',
          inspect: async () => ({ Running: false, ExitCode: 0 }),
          startAndDrain: async () => {
            events.push('exec.start');
            return 'saved ok\n';
          },
        };
      },
      logs: async () =>
        Buffer.from('2026-12-03T12:00:01.000Z running\n', 'utf8'),
      stop: async () => {
        const err = new Error('already stopped') as Error & {
          statusCode?: number;
        };
        err.statusCode = 304;
        throw err;
      },
      remove: async () => {
        events.push('rm-container');
      },
    };

    const client: IDockerClient = {
      ping: async () => {},
      imageExists: async () => true,
      pullImage: async () => {},
      createNetwork: async () => ({
        inspect: async () => ({}),
        remove: async () => {},
      }),
      getNetwork: () => ({
        inspect: async () => ({}),
        remove: async () => {
          events.push('rm-network');
        },
      }),
      listNetworks: async () => [{ Id: 'n1', Name: 'dtaas-exec-e2' }],
      createContainer: async () => container,
      getContainer: () => container,
      listContainers: async () => [
        { Id: 'dtaas-exec-e2' },
        { Id: 'orphan-container' },
      ],
      getExec: (id) => ({
        inspect: async () =>
          execInspectMap.get(id) ?? { Running: false, ExitCode: 0 },
      }),
    };

    const adapter = new DockerComputeProviderAdapter(
      { createClient: () => client },
      { stageAll: async () => {} },
    );

    const resources: Array<{
      kind: 'DOCKER_CONTAINER' | 'DOCKER_NETWORK' | 'GITLAB_PIPELINE';
      platformHandle: string;
    }> = [];
    const recovered = await adapter.start({
      executionId: 'e2',
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
      priorAttemptedMutation: true,
      firstAttemptAt: new Date(),
      markAttemptedMutation: async () => {},
      recordResource: async (kind, platformHandle) => {
        resources.push({ kind, platformHandle });
      },
    });
    expect(recovered).toEqual({ outcome: 'started', phase: 'running' });
    expect(readyExists).toBe(true);
    expect(events).toContain('recovered-tmpfs');

    const scriptRes = await adapter.runScript({
      executionId: 'e2',
      phase: 'save',
      command: ['/dt/save.sh'],
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
      recordScriptHandle: async (h) => {
        events.push(`recordHandle:${h}`);
      },
    });
    expect(scriptRes).toEqual({
      outcome: 'completed',
      exitCode: 0,
      output: 'saved ok\n',
    });
    expect(events.indexOf('recordHandle:save-exec-99')).toBeLessThan(
      events.indexOf('exec.start'),
    );

    containerState = {
      Status: 'exited',
      Running: false,
      ExitCode: 137,
      OOMKilled: true,
    };
    const obs = await adapter.observe({
      executionId: 'e2',
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
      logCursor: null,
      unconfirmedScriptHandles: ['exec-busy'],
    });
    expect(obs).toMatchObject({
      isReachable: true,
      observedStatus: 'ended',
      exitCode: 137,
      endReason: 'out_of_memory',
      outputChunks: [{ source: 'execute', content: 'running' }],
      updatedLogCursor: '2026-12-03T12:00:01.000Z',
      activeLifecycleScriptHandles: [],
    });

    const stopRes = await adapter.stop({
      executionId: 'e2',
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
      priorProvisionSucceeded: true,
      firstAttemptAt: new Date(),
      stopTimeoutSec: 5,
      recordResource: async () => {},
    });
    expect(stopRes).toEqual({ outcome: 'stopped' });

    const relRes = await adapter.release({
      executionId: 'e2',
      config: makeDtConfig(true),
      snapshot: makeSnapshot(),
      secrets: {},
      resources,
    });
    expect(relRes).toEqual({
      outcome: 'released',
      releasedHandles: ['dtaas-exec-e2', 'orphan-container', 'dtaas-exec-e2'],
    });
  });
});
