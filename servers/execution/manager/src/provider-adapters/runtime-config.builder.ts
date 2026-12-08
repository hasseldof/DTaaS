import path from 'node:path';
import type { ResolvedSecrets, SecretPayload } from '../credentials/index.js';
import {
  getStagedAssets,
  isDirectPhysicalTwinConnection,
  type NormalizedDtConfig,
  type StagedAssetSource,
} from '../dt-configuration/index.js';

export interface StagedAssetRuntimeEntry {
  readonly mode: 'stage';
  readonly targetPath: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface LinkedAssetRuntimeEntry {
  readonly mode: 'link';
  readonly sourceType: 's3' | 'http' | 'git';
  readonly uri: string;
  readonly branch?: string;
  readonly tag?: string;
  readonly commit?: string;
  readonly subpath?: string;
  readonly credential?: SecretPayload;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export type AssetRuntimeEntry =
  StagedAssetRuntimeEntry | LinkedAssetRuntimeEntry;

export interface ExternalServiceRuntimeEntry {
  readonly endpoint: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credential?: SecretPayload;
}

export interface PhysicalTwinRuntimeConnection {
  readonly via?: string;
  readonly endpoint?: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credential?: SecretPayload;
}

export interface PhysicalTwinRuntimeEntry {
  readonly connections?: readonly PhysicalTwinRuntimeConnection[];
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export interface RuntimeConfigBundle {
  readonly executionId: string;
  readonly dtId: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly assets: Readonly<Record<string, AssetRuntimeEntry>>;
  readonly externalServices: Readonly<
    Record<string, ExternalServiceRuntimeEntry>
  >;
  readonly physicalTwins: Readonly<Record<string, PhysicalTwinRuntimeEntry>>;
}

export interface GitLabJobSpecStagedItem {
  readonly name: string;
  readonly targetPath: string;
  readonly source: StagedAssetSource;
  readonly credential?: SecretPayload;
}

export interface GitLabJobSpec {
  readonly dtId: string;
  readonly workingDir?: string;
  readonly lifecycle: {
    readonly execute: readonly string[];
  };
  readonly staged: readonly GitLabJobSpecStagedItem[];
}

export function hasRuntimeConfigData(config: NormalizedDtConfig): boolean {
  if (
    config.manifest.parameters &&
    Object.keys(config.manifest.parameters).length > 0
  ) {
    return true;
  }
  if (config.externalServices.length > 0 || config.physicalTwins.length > 0) {
    return true;
  }
  return config.assets.some(
    (asset) =>
      asset.mode === 'link' ||
      (asset.parameters !== undefined &&
        Object.keys(asset.parameters).length > 0),
  );
}

export function collectLifecycleExecutablePaths(
  config: NormalizedDtConfig,
  workingDir?: string,
): ReadonlySet<string> {
  const paths = new Set<string>();
  const cmds = config.manifest.lifecycle;
  const cleanWorkDir = workingDir
    ? workingDir.startsWith('/')
      ? workingDir
      : `/${workingDir}`
    : undefined;

  for (const cmd of [cmds.execute, cmds.save, cmds.terminate]) {
    if (!cmd) continue;
    const candidates = [
      cmd[0],
      cmd.length > 1 && !cmd[1].startsWith('-') ? cmd[1] : undefined,
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (candidate.startsWith('/')) {
        paths.add(path.posix.normalize(candidate));
      } else if (candidate.includes('/') && cleanWorkDir) {
        paths.add(path.posix.resolve(cleanWorkDir, candidate));
      }
    }
  }
  return paths;
}

export function buildRuntimeConfigBundle(
  executionId: string,
  config: NormalizedDtConfig,
  secrets: ResolvedSecrets,
): RuntimeConfigBundle {
  const assets: Record<string, AssetRuntimeEntry> = {};
  for (const asset of config.assets) {
    if (asset.mode === 'stage') {
      assets[asset.name] = {
        mode: 'stage',
        targetPath: asset.targetPath,
        parameters: asset.parameters ?? {},
      };
    } else {
      const cred = secrets[`linked:${asset.name}`];
      const src = asset.source;
      assets[asset.name] = {
        mode: 'link',
        sourceType: src.type,
        uri: src.uri,
        ...(src.type === 'git' && src.branch ? { branch: src.branch } : {}),
        ...(src.type === 'git' && src.tag ? { tag: src.tag } : {}),
        ...(src.type === 'git' && src.commit ? { commit: src.commit } : {}),
        ...(src.type === 'git' && src.subpath ? { subpath: src.subpath } : {}),
        ...(cred ? { credential: cred } : {}),
        parameters: asset.parameters ?? {},
      };
    }
  }

  const externalServices: Record<string, ExternalServiceRuntimeEntry> = {};
  for (const svc of config.externalServices) {
    const cred = secrets[`external_service:${svc.name}`];
    externalServices[svc.name] = {
      endpoint: svc.endpoint,
      ...(svc.config !== undefined ? { config: svc.config } : {}),
      ...(cred ? { credential: cred } : {}),
    };
  }

  const physicalTwins: Record<string, PhysicalTwinRuntimeEntry> = {};
  for (const pt of config.physicalTwins) {
    const connections = pt.connections?.map((conn, connIndex) => {
      if (isDirectPhysicalTwinConnection(conn)) {
        const cred = secrets[`physical_twin:${pt.name}:${connIndex}`];
        return {
          endpoint: conn.endpoint,
          ...(conn.config !== undefined ? { config: conn.config } : {}),
          ...(cred ? { credential: cred } : {}),
        };
      }
      return {
        via: conn.via,
        ...(conn.config !== undefined ? { config: conn.config } : {}),
      };
    });
    physicalTwins[pt.name] = {
      ...(connections !== undefined ? { connections } : {}),
      ...(pt.parameters !== undefined ? { parameters: pt.parameters } : {}),
    };
  }

  return {
    executionId,
    dtId: config.manifest.id,
    parameters: config.manifest.parameters ?? {},
    assets,
    externalServices,
    physicalTwins,
  };
}

export function buildGitLabJobSpec(
  config: NormalizedDtConfig,
  secrets: ResolvedSecrets,
): GitLabJobSpec {
  const staged = getStagedAssets(config).map((asset) => {
    const cred =
      asset.source.type === 'git' ? secrets[`staged:${asset.name}`] : undefined;
    const sanitizedSource: StagedAssetSource =
      asset.source.type === 'git'
        ? {
            type: 'git',
            uri: asset.source.uri,
            ...(asset.source.branch ? { branch: asset.source.branch } : {}),
            ...(asset.source.tag ? { tag: asset.source.tag } : {}),
            ...(asset.source.commit ? { commit: asset.source.commit } : {}),
            ...(asset.source.subpath ? { subpath: asset.source.subpath } : {}),
          }
        : asset.source;
    return {
      name: asset.name,
      targetPath: asset.targetPath,
      source: sanitizedSource,
      ...(cred ? { credential: cred } : {}),
    };
  });

  return {
    dtId: config.manifest.id,
    ...(config.manifest.workingDir !== undefined
      ? { workingDir: config.manifest.workingDir }
      : {}),
    lifecycle: {
      execute: config.manifest.lifecycle.execute,
    },
    staged,
  };
}
