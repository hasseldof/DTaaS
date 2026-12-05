import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import {
  AssetStagerService,
  GitAssetSource,
  InlineAssetSource,
} from '../../src/assets/index.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import type { NormalizedDtConfig } from '../../src/dt-configuration/index.js';
import {
  DockerClientFactory,
  DockerComputeProviderAdapter,
  type ProviderResourceRef,
} from '../../src/provider-adapters/index.js';
import type { ComputeProviderSnapshot } from '../../src/provider-registry/index.js';
import {
  createIntegrationConfig,
  getLiveDockerTlsCredential,
  getLiveTlsMaterial,
  LIVE_DOCKER_PROXY_URL,
  LIVE_DOCKER_TLS_URL,
  LIVE_STUBS_HTTPS_URL,
  RUN_LIVE,
} from './support/live-env.js';

const describeLive = RUN_LIVE ? describe : describe.skip;

jest.setTimeout(60_000);

function inspectControlPlaneIp(service: string): string {
  return execFileSync(
    'docker',
    [
      'inspect',
      '-f',
      '{{with index .NetworkSettings.Networks "dtaas-execms-poc_dtaas-em-control"}}{{.IPAddress}}{{end}}',
      `dtaas-execms-poc-${service}-1`,
    ],
    { encoding: 'utf8' },
  ).trim();
}

describeLive(
  'Docker adapter, socket-proxy, mTLS, tmpfs, HTTPS Git & NF12 isolation',
  () => {
    let tempDir: string;
    let prevGitSslCaInfo: string | undefined;
    let prevGitConfigParams: string | undefined;
    let adapter: DockerComputeProviderAdapter;
    let clientFactory: DockerClientFactory;
    const createdExecIds: Array<{
      executionId: string;
      config: NormalizedDtConfig;
      snapshot: ComputeProviderSnapshot;
      secrets: Record<string, ReturnType<typeof getLiveDockerTlsCredential>>;
    }> = [];

    beforeAll(() => {
      tempDir = mkdtempSync(path.join(os.tmpdir(), 'em-int-ca-'));
      const tls = getLiveTlsMaterial();
      const caBundlePath = path.join(tempDir, 'ca-bundle.crt');
      writeFileSync(caBundlePath, tls.caBundle, 'utf8');
      prevGitSslCaInfo = process.env.GIT_SSL_CAINFO;
      prevGitConfigParams = process.env.GIT_CONFIG_PARAMETERS;
      process.env.GIT_SSL_CAINFO = caBundlePath;
      if (process.platform === 'win32') {
        process.env.GIT_CONFIG_PARAMETERS = "'http.sslBackend=openssl'";
      }

      const cfg = createIntegrationConfig();
      const assetStager = new AssetStagerService(cfg, [
        new GitAssetSource(cfg),
        new InlineAssetSource(),
      ]);
      clientFactory = new DockerClientFactory(cfg);
      adapter = new DockerComputeProviderAdapter(clientFactory, assetStager);
    });

    afterAll(async () => {
      for (const item of createdExecIds) {
        await adapter
          .release({
            executionId: item.executionId,
            config: item.config,
            snapshot: item.snapshot,
            resources: [],
            secrets: item.secrets,
          })
          .catch(() => {});
      }
      if (prevGitSslCaInfo === undefined) {
        delete process.env.GIT_SSL_CAINFO;
      } else {
        process.env.GIT_SSL_CAINFO = prevGitSslCaInfo;
      }
      if (prevGitConfigParams === undefined) {
        delete process.env.GIT_CONFIG_PARAMETERS;
      } else {
        process.env.GIT_CONFIG_PARAMETERS = prevGitConfigParams;
      }
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('runs offline & egress-enabled containers over mTLS & socket-proxy, verifies tmpfs RAM-only secret, demuxed scripts, Git HTTPS staging, and NF12 control-plane isolation', async () => {
      const tlsCred = getLiveDockerTlsCredential();
      const tlsSnapshot: ComputeProviderSnapshot = {
        computeProviderId: generateUuidV7(),
        name: 'live-docker-tls',
        providerKind: 'docker',
        config: { url: LIVE_DOCKER_TLS_URL, defaultUser: '1000:1000' },
        capabilities: {},
      };
      const proxySnapshot: ComputeProviderSnapshot = {
        computeProviderId: generateUuidV7(),
        name: 'live-docker-proxy',
        providerKind: 'docker',
        config: { url: LIVE_DOCKER_PROXY_URL, defaultUser: '1000:1000' },
        capabilities: {},
      };

      const pgIp = inspectControlPlaneIp('execms-postgres');
      const baoIp = inspectControlPlaneIp('openbao');
      const spIp = inspectControlPlaneIp('docker-socket-proxy');

      const execId1 = generateUuidV7();
      const resources1: ProviderResourceRef[] = [];
      const cfg1: NormalizedDtConfig = {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'int-git-tls', version: '1.0.0' },
        stagedArtifacts: [
          {
            name: 'dt-git',
            assetType: 'dt',
            mountPath: '/dt',
            source: {
              kind: 'git',
              uri: `${LIVE_STUBS_HTTPS_URL}/git/at-private.git`,
              ref: 'v1.0.0',
              subpath: 'subpath-dt',
            },
            credentialRef: { scope: 'user', name: 'git-pat' },
          },
        ],
        runtimeConnections: [],
        runtimeParameters: { continuous: true },
        compute: {
          platform: 'DOCKER',
          mode: 'CONTINUOUS',
          runtimeImage: 'alpine:3.21',
          resources: { pidsLimit: 64 },
          timeouts: {
            stagingTimeoutSec: 30,
            maxRuntimeSec: 0,
            saveTimeoutSec: 15,
            terminateTimeoutSec: 15,
          },
        },
        lifecycleCommands: {
          execute: ['/dt/lifecycle/execute'],
          save: [
            '/bin/sh',
            '-c',
            `echo "SAVE_DEMUX_OUT" && ! nc -z -w 1 ${pgIp} 5432 && ! nc -z -w 1 ${baoIp} 8200 && ! nc -z -w 1 ${spIp} 2375 && echo "NF12_OFFLINE_OK"`,
          ],
        },
        rawDocument: {},
      };
      createdExecIds.push({
        executionId: execId1,
        config: cfg1,
        snapshot: tlsSnapshot,
        secrets: { compute_provider: tlsCred },
      });

      const startRes = await adapter.start({
        executionId: execId1,
        config: cfg1,
        snapshot: tlsSnapshot,
        resources: resources1,
        priorAttemptedMutation: false,
        firstAttemptAt: new Date(),
        secrets: {
          compute_provider: tlsCred,
          'staged:dt-git': { kind: 'token', token: 'alice-git-token-v1' },
        },
        markAttemptedMutation: async () => {},
        recordResource: async (kind, platformHandle) => {
          resources1.push({ kind, platformHandle });
        },
      });
      expect(startRes).toEqual({ outcome: 'started', phase: 'running' });

      const client = clientFactory.createClient(
        tlsSnapshot.config as { url: string; defaultUser?: string },
        tlsCred,
      );
      const netInspect = (await client
        .getNetwork(`dtaas-exec-${execId1}`)
        .inspect()) as { Internal?: boolean };
      expect(netInspect.Internal).toBe(true);

      await new Promise((r) => setTimeout(r, 400));

      const saveRes = await adapter.runScript({
        executionId: execId1,
        phase: 'save',
        command: cfg1.lifecycleCommands!.save!,
        config: cfg1,
        snapshot: tlsSnapshot,
        resources: resources1,
        secrets: { compute_provider: tlsCred },
        recordScriptHandle: async () => {},
      });
      expect(saveRes.outcome).toBe('completed');
      if (saveRes.outcome === 'completed') {
        expect(saveRes.exitCode).toBe(0);
        expect(saveRes.output).toContain('SAVE_DEMUX_OUT');
        expect(saveRes.output).toContain('NF12_OFFLINE_OK');
        expect(saveRes.output.charCodeAt(0)).not.toBe(1);
      }

      const cInspect = await client
        .getContainer(`dtaas-exec-${execId1}`)
        .inspect();
      expect(JSON.stringify(cInspect)).not.toContain('alice-git-token-v1');

      const recoverRes = await adapter.start({
        executionId: execId1,
        config: cfg1,
        snapshot: tlsSnapshot,
        resources: resources1,
        priorAttemptedMutation: true,
        firstAttemptAt: new Date(),
        secrets: {
          compute_provider: tlsCred,
          'staged:dt-git': { kind: 'token', token: 'alice-git-token-v1' },
        },
        markAttemptedMutation: async () => {},
        recordResource: async () => {},
      });
      expect(recoverRes).toEqual({ outcome: 'started', phase: 'running' });

      await adapter.stop({
        executionId: execId1,
        config: cfg1,
        snapshot: tlsSnapshot,
        resources: resources1,
        priorProvisionSucceeded: true,
        firstAttemptAt: new Date(),
        secrets: { compute_provider: tlsCred },
        stopTimeoutSec: 3,
        recordResource: async () => {},
      });
      const rel1 = await adapter.release({
        executionId: execId1,
        config: cfg1,
        snapshot: tlsSnapshot,
        resources: resources1,
        secrets: { compute_provider: tlsCred },
      });
      expect(rel1.outcome).toBe('released');

      const execId2 = generateUuidV7();
      const resources2: ProviderResourceRef[] = [];
      const cfg2: NormalizedDtConfig = {
        schemaVersion: '0.1-alpha',
        metadata: { dtId: 'int-egress-nf12', version: '1.0.0' },
        stagedArtifacts: [
          {
            name: 'probe',
            assetType: 'dt',
            mountPath: '/dt',
            source: {
              kind: 'inline',
              files: {
                'probe.sh': [
                  '#!/bin/sh',
                  'GW=$(ip route | awk "/default/ {print \\$3}")',
                  'test -n "$GW"',
                  `! nc -z -w 1 ${pgIp} 5432`,
                  `! nc -z -w 1 ${baoIp} 8200`,
                  `! nc -z -w 1 ${spIp} 2375`,
                  '! nc -z -w 1 "$GW" 5432',
                  '! nc -z -w 1 "$GW" 8200',
                  '! nc -z -w 1 "$GW" 2375',
                  '! nc -z -w 1 "$GW" 2376',
                  'echo "NF12_EGRESS_OK"',
                ].join('\n'),
              },
            },
          },
        ],
        runtimeConnections: [
          {
            alias: 'ce-api',
            origin: 'external_service',
            kind: 'custom',
            endpoint: 'http://127.0.0.1:18090/ce/ping',
          },
        ],
        runtimeParameters: {},
        compute: {
          platform: 'DOCKER',
          mode: 'ONE_OFF',
          runtimeImage: 'alpine:3.21',
          timeouts: {
            stagingTimeoutSec: 30,
            maxRuntimeSec: 30,
            saveTimeoutSec: 15,
            terminateTimeoutSec: 15,
          },
        },
        lifecycleCommands: { execute: ['/dt/probe.sh'] },
        rawDocument: {},
      };
      createdExecIds.push({
        executionId: execId2,
        config: cfg2,
        snapshot: proxySnapshot,
        secrets: {},
      });

      const start2 = await adapter.start({
        executionId: execId2,
        config: cfg2,
        snapshot: proxySnapshot,
        resources: resources2,
        priorAttemptedMutation: false,
        firstAttemptAt: new Date(),
        secrets: {},
        markAttemptedMutation: async () => {},
        recordResource: async (kind, platformHandle) => {
          resources2.push({ kind, platformHandle });
        },
      });
      expect(start2).toEqual({ outcome: 'started', phase: 'running' });

      const proxyClient = clientFactory.createClient(
        proxySnapshot.config as { url: string; defaultUser?: string },
      );
      const net2 = (await proxyClient
        .getNetwork(`dtaas-exec-${execId2}`)
        .inspect()) as { Internal?: boolean };
      expect(net2.Internal).toBe(false);

      let obs2 = await adapter.observe({
        executionId: execId2,
        config: cfg2,
        snapshot: proxySnapshot,
        resources: resources2,
        secrets: {},
        unconfirmedScriptHandles: [],
      });
      for (
        let i = 0;
        i < 15 && obs2.isReachable && obs2.observedStatus !== 'ended';
        i += 1
      ) {
        await new Promise((r) => setTimeout(r, 200));
        obs2 = await adapter.observe({
          executionId: execId2,
          config: cfg2,
          snapshot: proxySnapshot,
          resources: resources2,
          secrets: {},
          unconfirmedScriptHandles: [],
        });
      }
      expect(obs2.isReachable).toBe(true);
      if (obs2.isReachable) {
        expect(obs2.observedStatus).toBe('ended');
        expect(obs2.exitCode).toBe(0);
        expect(obs2.outputChunks.map((c) => c.content).join('')).toContain(
          'NF12_EGRESS_OK',
        );
      }

      const rel2 = await adapter.release({
        executionId: execId2,
        config: cfg2,
        snapshot: proxySnapshot,
        resources: resources2,
        secrets: {},
      });
      expect(rel2.outcome).toBe('released');
    });
  },
);
