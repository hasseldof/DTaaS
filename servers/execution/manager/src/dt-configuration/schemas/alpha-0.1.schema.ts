import { z } from 'zod';

const credentialRefSchema = z
  .object({
    scope: z.enum(['user', 'platform']),
    name: z.string().trim().min(1),
  })
  .strict();

const gitStoreSchema = z
  .object({
    type: z.literal('git'),
    uri: z.string().trim().min(1),
    ref: z.string().trim().min(1).optional(),
    subpath: z.string().trim().min(1).optional(),
  })
  .strict();

const inlineStoreSchema = z
  .object({
    type: z.literal('inline'),
    files: z.record(z.string().min(1), z.string()),
  })
  .strict();

const s3StoreSchema = z
  .object({
    type: z.literal('s3'),
    uri: z.string().trim().min(1),
  })
  .strict();

const httpStoreSchema = z
  .object({
    type: z.literal('http'),
    uri: z.string().trim().min(1),
  })
  .strict();

const storeSchema = z.discriminatedUnion('type', [
  gitStoreSchema,
  inlineStoreSchema,
  s3StoreSchema,
  httpStoreSchema,
]);

const assetItemSchema = z
  .object({
    name: z.string().trim().min(1),
    assetType: z.enum(['dt', 'model', 'function', 'tool', 'data']),
    mode: z.enum(['stage', 'link']),
    store: storeSchema,
    mountPath: z.string().trim().min(1).optional(),
    alias: z.string().trim().min(1).optional(),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

const lifecycleSchema = z
  .object({
    execute: z.array(z.string().min(1)).min(1).optional(),
    save: z.array(z.string().min(1)).min(1).optional(),
    terminate: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

const assetsSchema = z
  .object({
    lifecycle: lifecycleSchema.optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    items: z.array(assetItemSchema).optional(),
  })
  .strict();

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
    stagingTimeoutSec: z.number().int().positive().optional(),
    maxRuntimeSec: z.number().int().min(0).optional(),
    saveTimeoutSec: z.number().int().positive().optional(),
    terminateTimeoutSec: z.number().int().positive().optional(),
  })
  .strict();

const gitlabOptionsSchema = z
  .object({
    dtName: z.string().trim().min(1).optional(),
    ref: z.string().trim().min(1).optional(),
    runnerTag: z.string().trim().min(1).optional(),
  })
  .strict();

const infrastructureSchema = z
  .object({
    platform: z.enum(['DOCKER', 'GITLAB_CI', 'ANY_CONTAINER']),
    computeProvider: credentialRefSchema.optional(),
    computeProviderId: z.string().uuid().optional(),
    os: z.enum(['linux', 'windows']).optional(),
    arch: z.enum(['amd64', 'arm64']).optional(),
    mode: z.enum(['ONE_OFF', 'CONTINUOUS']),
    runtimeImage: z.string().trim().min(1).optional(),
    imagePullCredentialRef: credentialRefSchema.optional(),
    resources: resourcesSchema.optional(),
    timeouts: timeoutsSchema.optional(),
    options: gitlabOptionsSchema.optional(),
  })
  .strict();

const externalServiceSchema = z
  .object({
    alias: z.string().trim().min(1),
    serviceType: z.enum([
      'influxdb',
      'rabbitmq',
      'mqtt',
      'opcua',
      'mongodb',
      'grafana',
      'thingsboard',
      'external_dt',
      'custom',
    ]),
    endpoint: z.string().trim().min(1),
    config: z.record(z.string(), z.unknown()).optional(),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

const physicalTwinSchema = z
  .object({
    alias: z.string().trim().min(1),
    protocol: z.enum(['mqtt', 'opcua', 'http', 'custom']),
    endpoint: z.string().trim().min(1),
    parameters: z.record(z.string(), z.unknown()).optional(),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

export const alphaDtConfigSchema = z
  .object({
    schemaVersion: z.literal('0.1-alpha'),
    metadata: z
      .object({
        dtId: z.string().trim().min(1),
        version: z.string().trim().min(1).optional(),
      })
      .strict(),
    assets: assetsSchema,
    infrastructure: infrastructureSchema,
    externalServices: z.array(externalServiceSchema).optional(),
    physicalTwins: z.array(physicalTwinSchema).optional(),
  })
  .strict();

export type AlphaDtConfigDocument = z.infer<typeof alphaDtConfigSchema>;
