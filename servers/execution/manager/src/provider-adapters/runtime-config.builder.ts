import path from 'node:path';
import type { ResolvedSecrets, SecretPayload } from '../credentials/index.js';
import type {
  NormalizedDtConfig,
  StagedArtifactSource,
} from '../dt-configuration/index.js';

export interface LinkedAssetRuntimeEntry {
  readonly storeType: string;
  readonly uri: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credential?: SecretPayload;
}

export interface ExternalServiceRuntimeEntry {
  readonly serviceType: string;
  readonly endpoint: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly credential?: SecretPayload;
}

export interface PhysicalTwinRuntimeEntry {
  readonly protocol: string;
  readonly endpoint: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly credential?: SecretPayload;
}

export interface StagedAssetRuntimeEntry {
  readonly name: string;
  readonly assetType: string;
  readonly mountPath: string;
  readonly source: StagedArtifactSource;
  readonly credential?: SecretPayload;
}

export interface RuntimeConfigBundle {
  readonly schemaVersion: string;
  readonly executionId: string;
  readonly dtId: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly linkedAssets: Readonly<Record<string, LinkedAssetRuntimeEntry>>;
  readonly externalServices: Readonly<
    Record<string, ExternalServiceRuntimeEntry>
  >;
  readonly physicalTwins: Readonly<Record<string, PhysicalTwinRuntimeEntry>>;
  readonly stagedAssets: readonly StagedAssetRuntimeEntry[];
}

export function needsDockerRuntimeBundle(config: NormalizedDtConfig): boolean {
  return (
    config.runtimeConnections.length > 0 ||
    Object.keys(config.runtimeParameters).length > 0
  );
}

export function collectLifecycleExecutablePaths(
  config: NormalizedDtConfig,
  workingDir: string,
): ReadonlySet<string> {
  const paths = new Set<string>();
  const cmds = config.lifecycleCommands;
  if (!cmds) return paths;

  const cleanWorkDir = workingDir.startsWith('/')
    ? workingDir
    : `/${workingDir}`;
  for (const cmd of [cmds.execute, cmds.save, cmds.terminate]) {
    const first = cmd?.[0];
    if (!first) continue;
    if (first.startsWith('/')) {
      paths.add(path.posix.normalize(first));
    } else if (first.includes('/')) {
      paths.add(path.posix.resolve(cleanWorkDir, first));
    }
  }
  return paths;
}

export function buildRuntimeConfigBundle(
  executionId: string,
  config: NormalizedDtConfig,
  secrets: ResolvedSecrets,
  options: { readonly includeStagedAssets: boolean },
): RuntimeConfigBundle {
  const linkedAssets: Record<string, LinkedAssetRuntimeEntry> = {};
  const externalServices: Record<string, ExternalServiceRuntimeEntry> = {};
  const physicalTwins: Record<string, PhysicalTwinRuntimeEntry> = {};

  for (const conn of config.runtimeConnections) {
    const cred = secrets[`${conn.origin}:${conn.alias}`];
    if (conn.origin === 'linked_data') {
      linkedAssets[conn.alias] = {
        storeType: conn.kind,
        uri: conn.endpoint,
        ...(conn.config ? { config: conn.config } : {}),
        ...(cred ? { credential: cred } : {}),
      };
    } else if (conn.origin === 'external_service') {
      externalServices[conn.alias] = {
        serviceType: conn.kind,
        endpoint: conn.endpoint,
        ...(conn.config ? { config: conn.config } : {}),
        ...(cred ? { credential: cred } : {}),
      };
    } else {
      physicalTwins[conn.alias] = {
        protocol: conn.kind,
        endpoint: conn.endpoint,
        ...(conn.config ? { parameters: conn.config } : {}),
        ...(cred ? { credential: cred } : {}),
      };
    }
  }

  const stagedAssets: StagedAssetRuntimeEntry[] = options.includeStagedAssets
    ? config.stagedArtifacts.map((artifact) => {
        const cred = secrets[`staged:${artifact.name}`];
        return {
          name: artifact.name,
          assetType: artifact.assetType,
          mountPath: artifact.mountPath,
          source: artifact.source,
          ...(cred ? { credential: cred } : {}),
        };
      })
    : [];

  return {
    schemaVersion: config.schemaVersion,
    executionId,
    dtId: config.metadata.dtId,
    parameters: config.runtimeParameters,
    linkedAssets,
    externalServices,
    physicalTwins,
    stagedAssets,
  };
}
