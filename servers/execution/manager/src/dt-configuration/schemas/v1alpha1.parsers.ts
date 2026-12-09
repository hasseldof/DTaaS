import { z } from 'zod';
import { ConfigurationValidationError } from '../errors.js';
import type {
  IDtPartSchemaParser,
  NormalizedPart,
} from '../interfaces/dt-configuration-interpreter.interface.js';
import type {
  DtManifest,
  ExternalService,
  InfrastructureSpec,
  NormalizedAsset,
  PhysicalTwin,
  PhysicalTwinConnection,
} from '../model.js';
import {
  credentialRefSchema,
  EMBEDDED_CREDENTIALS_MESSAGE,
  gitSourceSchema,
  hasNoEmbeddedCredentials,
  httpSourceSchema,
  inlineSourceSchema,
  isValidEndpointUri,
  nonEmptyStringSchema,
  posixTargetPathSchema,
  providerPinSchema,
  s3SourceSchema,
  toInputJsonSchema,
  zodIssuesToConfigurationIssues,
} from './primitives.js';

export const MANIFEST_V1ALPHA1_SCHEMA = 'dtaas/dt/manifest/v1alpha1' as const;
export const ASSET_V1ALPHA1_SCHEMA = 'dtaas/dt/asset/v1alpha1' as const;
export const INFRASTRUCTURE_V1ALPHA1_SCHEMA =
  'dtaas/dt/infrastructure/v1alpha1' as const;
export const EXTERNAL_SERVICE_V1ALPHA1_SCHEMA =
  'dtaas/dt/external-service/v1alpha1' as const;
export const PHYSICAL_TWIN_V1ALPHA1_SCHEMA =
  'dtaas/dt/physical-twin/v1alpha1' as const;

const argvSchema = z.array(nonEmptyStringSchema).min(1);

const manifestV1Alpha1Schema = z
  .object({
    schema: z.literal(MANIFEST_V1ALPHA1_SCHEMA),
    id: nonEmptyStringSchema,
    version: nonEmptyStringSchema.optional(),
    mode: z.enum(['one_off', 'continuous']),
    workingDir: posixTargetPathSchema.optional(),
    lifecycle: z
      .object({
        execute: argvSchema,
        save: argvSchema.optional(),
        terminate: argvSchema.optional(),
      })
      .strict(),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const stagedAssetV1Alpha1Schema = z
  .object({
    schema: z.literal(ASSET_V1ALPHA1_SCHEMA),
    name: nonEmptyStringSchema,
    mode: z.literal('stage'),
    targetPath: posixTargetPathSchema,
    source: z.discriminatedUnion('type', [gitSourceSchema, inlineSourceSchema]),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const linkedAssetV1Alpha1Schema = z
  .object({
    schema: z.literal(ASSET_V1ALPHA1_SCHEMA),
    name: nonEmptyStringSchema,
    mode: z.literal('link'),
    source: z.discriminatedUnion('type', [
      s3SourceSchema,
      httpSourceSchema,
      gitSourceSchema,
    ]),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const assetV1Alpha1Schema = z.discriminatedUnion('mode', [
  stagedAssetV1Alpha1Schema,
  linkedAssetV1Alpha1Schema,
]);

const resourcesSchema = z
  .object({
    cpuCores: z.number().positive().optional(),
    memoryMb: z.number().int().positive().optional(),
    pidsLimit: z.number().int().positive().optional(),
    gpuCount: z.number().int().min(0).optional(),
  })
  .strict();

const timeoutsSchema = z
  .object({
    stagingSec: z.number().int().positive().optional(),
    maxRuntimeSec: z.number().int().positive().optional(),
    saveSec: z.number().int().positive().optional(),
    terminateSec: z.number().int().positive().optional(),
  })
  .strict();

const infrastructureV1Alpha1Schema = z
  .object({
    schema: z.literal(INFRASTRUCTURE_V1ALPHA1_SCHEMA),
    provider: providerPinSchema.optional(),
    image: nonEmptyStringSchema,
    imagePullCredentialRef: credentialRefSchema.optional(),
    os: z.enum(['linux', 'windows']).optional(),
    arch: z.enum(['amd64', 'arm64']).optional(),
    resources: resourcesSchema.optional(),
    timeouts: timeoutsSchema.optional(),
  })
  .strict();

const externalServiceV1Alpha1Schema = z
  .object({
    schema: z.literal(EXTERNAL_SERVICE_V1ALPHA1_SCHEMA),
    name: nonEmptyStringSchema,
    endpoint: nonEmptyStringSchema
      .refine(
        isValidEndpointUri,
        'External service endpoint must be a valid URI with a hostname',
      )
      .refine(hasNoEmbeddedCredentials, EMBEDDED_CREDENTIALS_MESSAGE),
    config: z.record(z.string(), z.unknown()).optional(),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

const ptConnectionV1Alpha1Schema = z
  .object({
    via: nonEmptyStringSchema.optional(),
    endpoint: nonEmptyStringSchema
      .refine(
        isValidEndpointUri,
        'Physical twin endpoint must be a valid URI with a hostname',
      )
      .refine(hasNoEmbeddedCredentials, EMBEDDED_CREDENTIALS_MESSAGE)
      .optional(),
    credentialRef: credentialRefSchema.optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((conn, ctx) => {
    const hasVia = conn.via !== undefined;
    const hasEndpoint = conn.endpoint !== undefined;
    if (hasVia === hasEndpoint) {
      ctx.addIssue({
        code: 'custom',
        message: 'Connection must specify exactly one of "via" or "endpoint"',
        path: [],
      });
    }
    if (hasVia && conn.credentialRef !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message:
          'credentialRef is only permitted on direct "endpoint" connections, not "via" references',
        path: ['credentialRef'],
      });
    }
  });

const physicalTwinV1Alpha1Schema = z
  .object({
    schema: z.literal(PHYSICAL_TWIN_V1ALPHA1_SCHEMA),
    name: nonEmptyStringSchema,
    connections: z.array(ptConnectionV1Alpha1Schema).min(1).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((pt, ctx) => {
    if (pt.connections === undefined && pt.parameters === undefined) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Physical twin must declare at least one of "connections" or "parameters"',
        path: [],
      });
    }
  });

function parseOrThrow<T>(
  schema: z.ZodType<T>,
  doc: Readonly<Record<string, unknown>>,
  docIndex: number,
  label: string,
): T {
  const result = schema.safeParse(doc);
  if (!result.success) {
    throw new ConfigurationValidationError(
      `Invalid ${label} document at documents[${docIndex}]`,
      zodIssuesToConfigurationIssues(result.error.issues, docIndex),
    );
  }
  return result.data;
}

export class ManifestPartV1Alpha1Parser implements IDtPartSchemaParser {
  readonly schema = MANIFEST_V1ALPHA1_SCHEMA;
  readonly part = 'manifest' as const;

  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart {
    const parsed = parseOrThrow(
      manifestV1Alpha1Schema,
      doc,
      docIndex,
      'manifest',
    );
    const value: DtManifest = {
      id: parsed.id,
      version: parsed.version ?? null,
      mode: parsed.mode,
      ...(parsed.workingDir !== undefined
        ? { workingDir: parsed.workingDir }
        : {}),
      lifecycle: {
        execute: parsed.lifecycle.execute,
        ...(parsed.lifecycle.save ? { save: parsed.lifecycle.save } : {}),
        ...(parsed.lifecycle.terminate
          ? { terminate: parsed.lifecycle.terminate }
          : {}),
      },
      ...(parsed.parameters !== undefined
        ? { parameters: parsed.parameters }
        : {}),
    };
    return { part: 'manifest', value };
  }

  jsonSchema(): Record<string, unknown> {
    return toInputJsonSchema(manifestV1Alpha1Schema);
  }
}

export class AssetPartV1Alpha1Parser implements IDtPartSchemaParser {
  readonly schema = ASSET_V1ALPHA1_SCHEMA;
  readonly part = 'asset' as const;

  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart {
    const parsed = parseOrThrow(assetV1Alpha1Schema, doc, docIndex, 'asset');
    const value: NormalizedAsset =
      parsed.mode === 'stage'
        ? {
            name: parsed.name,
            mode: 'stage',
            targetPath: parsed.targetPath,
            source: parsed.source,
            ...(parsed.parameters !== undefined
              ? { parameters: parsed.parameters }
              : {}),
          }
        : {
            name: parsed.name,
            mode: 'link',
            source: parsed.source,
            ...(parsed.parameters !== undefined
              ? { parameters: parsed.parameters }
              : {}),
          };
    return { part: 'asset', value };
  }

  jsonSchema(): Record<string, unknown> {
    return toInputJsonSchema(assetV1Alpha1Schema);
  }
}

export class InfrastructurePartV1Alpha1Parser implements IDtPartSchemaParser {
  readonly schema = INFRASTRUCTURE_V1ALPHA1_SCHEMA;
  readonly part = 'infrastructure' as const;

  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart {
    const parsed = parseOrThrow(
      infrastructureV1Alpha1Schema,
      doc,
      docIndex,
      'infrastructure',
    );
    const value: InfrastructureSpec = {
      ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
      image: parsed.image,
      ...(parsed.imagePullCredentialRef !== undefined
        ? { imagePullCredentialRef: parsed.imagePullCredentialRef }
        : {}),
      ...(parsed.os !== undefined ? { os: parsed.os } : {}),
      ...(parsed.arch !== undefined ? { arch: parsed.arch } : {}),
      ...(parsed.resources !== undefined
        ? { resources: parsed.resources }
        : {}),
      timeouts: {
        stagingSec: parsed.timeouts?.stagingSec ?? 300,
        ...(parsed.timeouts?.maxRuntimeSec !== undefined
          ? { maxRuntimeSec: parsed.timeouts.maxRuntimeSec }
          : {}),
        saveSec: parsed.timeouts?.saveSec ?? 120,
        terminateSec: parsed.timeouts?.terminateSec ?? 60,
      },
    };
    return { part: 'infrastructure', value };
  }

  jsonSchema(): Record<string, unknown> {
    return toInputJsonSchema(infrastructureV1Alpha1Schema);
  }
}

export class ExternalServicePartV1Alpha1Parser implements IDtPartSchemaParser {
  readonly schema = EXTERNAL_SERVICE_V1ALPHA1_SCHEMA;
  readonly part = 'external-service' as const;

  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart {
    const parsed = parseOrThrow(
      externalServiceV1Alpha1Schema,
      doc,
      docIndex,
      'external-service',
    );
    const value: ExternalService = {
      name: parsed.name,
      endpoint: parsed.endpoint,
      ...(parsed.config !== undefined ? { config: parsed.config } : {}),
      ...(parsed.credentialRef !== undefined
        ? { credentialRef: parsed.credentialRef }
        : {}),
    };
    return { part: 'external-service', value };
  }

  jsonSchema(): Record<string, unknown> {
    return toInputJsonSchema(externalServiceV1Alpha1Schema);
  }
}

export class PhysicalTwinPartV1Alpha1Parser implements IDtPartSchemaParser {
  readonly schema = PHYSICAL_TWIN_V1ALPHA1_SCHEMA;
  readonly part = 'physical-twin' as const;

  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart {
    const parsed = parseOrThrow(
      physicalTwinV1Alpha1Schema,
      doc,
      docIndex,
      'physical-twin',
    );
    const connections: PhysicalTwinConnection[] | undefined =
      parsed.connections?.map((conn) =>
        conn.via !== undefined
          ? {
              via: conn.via,
              ...(conn.config !== undefined ? { config: conn.config } : {}),
            }
          : {
              endpoint: conn.endpoint as string,
              ...(conn.credentialRef !== undefined
                ? { credentialRef: conn.credentialRef }
                : {}),
              ...(conn.config !== undefined ? { config: conn.config } : {}),
            },
      );
    const value: PhysicalTwin = {
      name: parsed.name,
      ...(connections !== undefined ? { connections } : {}),
      ...(parsed.parameters !== undefined
        ? { parameters: parsed.parameters }
        : {}),
    };
    return { part: 'physical-twin', value };
  }

  jsonSchema(): Record<string, unknown> {
    return toInputJsonSchema(physicalTwinV1Alpha1Schema);
  }
}

export function createDefaultV1Alpha1Parsers(): readonly IDtPartSchemaParser[] {
  return [
    new ManifestPartV1Alpha1Parser(),
    new AssetPartV1Alpha1Parser(),
    new InfrastructurePartV1Alpha1Parser(),
    new ExternalServicePartV1Alpha1Parser(),
    new PhysicalTwinPartV1Alpha1Parser(),
  ];
}
