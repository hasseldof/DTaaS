import { AppError } from '../../common/errors/app.error.js';
import {
  type NormalizedDtConfig,
  requiresNetworkEgress,
} from '../../dt-configuration/index.js';
import type {
  ComputeProviderSnapshot,
  DockerProviderConfig,
} from '../../provider-registry/index.js';
import { hasRuntimeConfigData } from '../runtime-config.builder.js';

const NON_ROOT_UID_GID_REGEX = /^([1-9][0-9]*):([1-9][0-9]*)$/;
const MIB = 1024 * 1024;
const NANO_CPUS = 1_000_000_000;
const DEFAULT_PIDS_LIMIT = 256;

export interface ParsedNonRootUser {
  readonly user: string;
  readonly uid: number;
  readonly gid: number;
}

export interface BuiltNetworkCreateOptions {
  readonly Name: string;
  readonly Driver: 'bridge';
  readonly Internal: boolean;
  readonly Labels: Record<string, string>;
}

export interface BuiltContainerCreateOptions {
  readonly name: string;
  readonly Image: string;
  readonly User: string;
  readonly WorkingDir?: string;
  readonly Entrypoint: string[];
  readonly Cmd: string[];
  readonly Env: string[];
  readonly Labels: Record<string, string>;
  readonly HostConfig: {
    readonly NetworkMode: string;
    readonly Privileged: false;
    readonly AutoRemove: false;
    readonly ReadonlyRootfs: false;
    readonly CapDrop: ['ALL'];
    readonly SecurityOpt: ['no-new-privileges:true'];
    readonly LogConfig: {
      readonly Type: 'json-file';
      readonly Config: { readonly 'max-size': '10m'; readonly 'max-file': '3' };
    };
    readonly Tmpfs?: Record<string, string>;
    readonly NanoCpus?: number;
    readonly Memory?: number;
    readonly MemorySwap?: number;
    readonly PidsLimit: number;
  };
}

export function parseNonRootUser(rawUser?: string): ParsedNonRootUser {
  const effective = rawUser ?? '1000:1000';
  const match = NON_ROOT_UID_GID_REGEX.exec(effective);
  if (!match) {
    throw new AppError(
      'bad_request',
      `Docker user "${effective}" must be a non-root numeric uid:gid pair`,
    );
  }
  return {
    user: effective,
    uid: Number(match[1]),
    gid: Number(match[2]),
  };
}

export function resolveWorkingDir(
  config: NormalizedDtConfig,
): string | undefined {
  return config.manifest.workingDir;
}

export function wrapWithReadyGate(executeCmd: readonly string[]): {
  readonly Entrypoint: string[];
  readonly Cmd: string[];
} {
  return {
    Entrypoint: [
      '/bin/sh',
      '-c',
      'while [ ! -f /run/dt-runtime/.ready ]; do sleep 0.05; done; exec "$@"',
      '--',
    ],
    Cmd: [...executeCmd],
  };
}

export function executionNetworkName(executionId: string): string {
  return `dtaas-exec-${executionId}`;
}

export function executionContainerName(executionId: string): string {
  return `dtaas-exec-${executionId}`;
}

export function buildNetworkCreateOptions(
  executionId: string,
  config: NormalizedDtConfig,
): BuiltNetworkCreateOptions {
  return {
    Name: executionNetworkName(executionId),
    Driver: 'bridge',
    Internal: !requiresNetworkEgress(config),
    Labels: {
      'dtaas.managed': 'true',
      'dtaas.execution-id': executionId,
    },
  };
}

export function buildContainerCreateOptions(
  executionId: string,
  config: NormalizedDtConfig,
  snapshot: ComputeProviderSnapshot,
): BuiltContainerCreateOptions {
  const dockerCfg = snapshot.config as DockerProviderConfig;
  const { user, uid, gid } = parseNonRootUser(dockerCfg.defaultUser);
  const executeCmd = config.manifest.lifecycle.execute;
  if (!config.infrastructure.image || executeCmd.length === 0) {
    throw new AppError(
      'bad_request',
      'Docker execution requires infrastructure.image and manifest.lifecycle.execute',
    );
  }

  const withRuntimeBundle = hasRuntimeConfigData(config);
  const commandSpec = withRuntimeBundle
    ? wrapWithReadyGate(executeCmd)
    : { Entrypoint: [executeCmd[0]], Cmd: executeCmd.slice(1) };

  const env = [`DTAAS_EXECUTION_ID=${executionId}`];
  if (withRuntimeBundle) {
    env.push('DTAAS_RUNTIME_CONFIG=/run/dt-runtime/runtime-config.json');
  }

  const defaults = snapshot.capabilities.defaultLimits;
  const cpuCores =
    config.infrastructure.resources?.cpuCores ?? defaults?.cpuCores;
  const memoryMb =
    config.infrastructure.resources?.memoryMb ?? defaults?.memoryMb;
  const pidsLimit =
    config.infrastructure.resources?.pidsLimit ??
    defaults?.pidsLimit ??
    DEFAULT_PIDS_LIMIT;

  const workingDir = resolveWorkingDir(config);

  return {
    name: executionContainerName(executionId),
    Image: config.infrastructure.image,
    User: user,
    ...(workingDir !== undefined ? { WorkingDir: workingDir } : {}),
    Entrypoint: commandSpec.Entrypoint,
    Cmd: commandSpec.Cmd,
    Env: env,
    Labels: {
      'dtaas.managed': 'true',
      'dtaas.execution-id': executionId,
    },
    HostConfig: {
      NetworkMode: executionNetworkName(executionId),
      Privileged: false,
      AutoRemove: false,
      ReadonlyRootfs: false,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      LogConfig: {
        Type: 'json-file',
        Config: { 'max-size': '10m', 'max-file': '3' },
      },
      ...(withRuntimeBundle
        ? {
            Tmpfs: {
              '/run/dt-runtime': `rw,noexec,nosuid,size=16m,mode=0700,uid=${uid},gid=${gid}`,
            },
          }
        : {}),
      ...(cpuCores !== undefined
        ? { NanoCpus: Math.round(cpuCores * NANO_CPUS) }
        : {}),
      ...(memoryMb !== undefined
        ? { Memory: memoryMb * MIB, MemorySwap: memoryMb * MIB }
        : {}),
      PidsLimit: pidsLimit,
    },
  };
}
