import { z } from 'zod';
import {
  type ConfigurationIssue,
  ConfigurationValidationError,
} from '../errors.js';
import type { IDtConfigSchemaParser } from '../interfaces/dt-configuration-interpreter.interface.js';
import type {
  ComputeProviderPin,
  ComputeSpec,
  ExecutionTimeouts,
  NormalizedDtConfig,
  RuntimeConnection,
  StagedArtifact,
  StagedArtifactSource,
} from '../model.js';
import {
  type AlphaDtConfigDocument,
  alphaDtConfigSchema,
} from './alpha-0.1.schema.js';
import {
  validateAssetsInvariants,
  validateConnectionAliases,
  validateInfrastructureInvariants,
} from './alpha-0.1.validators.js';

function toStagedSource(
  store: NonNullable<AlphaDtConfigDocument['assets']['items']>[number]['store'],
): StagedArtifactSource {
  if (store.type === 'git') {
    return {
      kind: 'git',
      uri: store.uri,
      ref: store.ref,
      subpath: store.subpath,
    };
  }
  if (store.type === 'inline') {
    return {
      kind: 'inline',
      files: store.files,
    };
  }
  throw new ConfigurationValidationError(
    `Unsupported stage store type "${store.type}"`,
    [
      {
        path: 'assets.items',
        code: 'unsupported_stage_store',
        message: `Store type "${store.type}" is not supported for mode "stage"`,
      },
    ],
  );
}

function toStagedArtifacts(doc: AlphaDtConfigDocument): StagedArtifact[] {
  const items = doc.assets.items ?? [];
  return items
    .filter((item) => item.mode === 'stage')
    .map((item) => ({
      name: item.name,
      assetType: item.assetType,
      source: toStagedSource(item.store),
      mountPath: item.mountPath!,
      credentialRef: item.credentialRef,
    }));
}

function toRuntimeConnections(doc: AlphaDtConfigDocument): RuntimeConnection[] {
  const linked: RuntimeConnection[] = (doc.assets.items ?? [])
    .filter((item) => item.mode === 'link')
    .map((item) => ({
      alias: item.alias ?? item.name,
      origin: 'linked_data',
      kind: item.store.type,
      endpoint: item.store.type === 'inline' ? '' : item.store.uri,
      config:
        item.store.type === 'git' && (item.store.ref || item.store.subpath)
          ? {
              ...(item.store.ref ? { ref: item.store.ref } : {}),
              ...(item.store.subpath ? { subpath: item.store.subpath } : {}),
            }
          : undefined,
      credentialRef: item.credentialRef,
    }));

  const services: RuntimeConnection[] = (doc.externalServices ?? []).map(
    (svc) => ({
      alias: svc.alias,
      origin: 'external_service',
      kind: svc.serviceType,
      endpoint: svc.endpoint,
      config: svc.config,
      credentialRef: svc.credentialRef,
    }),
  );

  const twins: RuntimeConnection[] = (doc.physicalTwins ?? []).map((pt) => ({
    alias: pt.alias,
    origin: 'physical_twin',
    kind: pt.protocol,
    endpoint: pt.endpoint,
    config: pt.parameters,
    credentialRef: pt.credentialRef,
  }));

  return [...linked, ...services, ...twins];
}

function toComputeSpec(doc: AlphaDtConfigDocument): ComputeSpec {
  const infra = doc.infrastructure;
  let providerPin: ComputeProviderPin | undefined;
  if (infra.computeProvider) {
    providerPin = {
      kind: 'name',
      scope: infra.computeProvider.scope,
      name: infra.computeProvider.name,
    };
  } else if (infra.computeProviderId) {
    providerPin = { kind: 'id', computeProviderId: infra.computeProviderId };
  }

  const timeouts: ExecutionTimeouts = {
    stagingTimeoutSec: infra.timeouts?.stagingTimeoutSec ?? 300,
    maxRuntimeSec: infra.timeouts?.maxRuntimeSec ?? 0,
    saveTimeoutSec: infra.timeouts?.saveTimeoutSec ?? 120,
    terminateTimeoutSec: infra.timeouts?.terminateTimeoutSec ?? 60,
  };

  return {
    platform: infra.platform,
    providerPin,
    os: infra.os,
    arch: infra.arch,
    mode: infra.mode,
    runtimeImage: infra.runtimeImage,
    imagePullCredentialRef: infra.imagePullCredentialRef,
    resources: infra.resources,
    timeouts,
    gitlabOptions:
      infra.platform === 'GITLAB_CI'
        ? {
            dtName: infra.options?.dtName ?? doc.metadata.dtId,
            ref: infra.options?.ref,
            runnerTag: infra.options?.runnerTag,
          }
        : undefined,
  };
}

export default class AlphaDtConfigParser implements IDtConfigSchemaParser {
  readonly schemaVersion = '0.1-alpha';

  parse(decoded: Readonly<Record<string, unknown>>): NormalizedDtConfig {
    const parsed = alphaDtConfigSchema.safeParse(decoded);
    if (!parsed.success) {
      const issues: ConfigurationIssue[] = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      }));
      throw new ConfigurationValidationError(
        issues[0]?.message ?? 'Invalid DT configuration',
        issues,
      );
    }

    const doc = parsed.data;
    const issues: ConfigurationIssue[] = [];
    validateAssetsInvariants(doc, issues);
    validateConnectionAliases(doc, issues);
    validateInfrastructureInvariants(doc, issues);

    if (issues.length > 0) {
      throw new ConfigurationValidationError(issues[0].message, issues);
    }

    return {
      schemaVersion: doc.schemaVersion,
      metadata: {
        dtId: doc.metadata.dtId,
        version: doc.metadata.version ?? '0.0.0',
      },
      stagedArtifacts: toStagedArtifacts(doc),
      runtimeConnections: toRuntimeConnections(doc),
      runtimeParameters: doc.assets.parameters ?? {},
      compute: toComputeSpec(doc),
      lifecycleCommands: doc.assets.lifecycle,
      rawDocument: decoded,
    };
  }

  jsonSchema(): Record<string, unknown> {
    return z.toJSONSchema(alphaDtConfigSchema) as Record<string, unknown>;
  }
}
