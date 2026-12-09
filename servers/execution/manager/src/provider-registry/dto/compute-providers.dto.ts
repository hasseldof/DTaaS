import { z } from 'zod';
import { AppError } from '../../common/errors/app.error.js';
import { hasUrlCredentials } from '../../common/utils/url-credentials.js';
import type {
  ProviderConfig,
  ProviderKind,
} from '../provider-registry.types.js';

const NON_ROOT_UID_GID_REGEX = /^[1-9][0-9]*:[1-9][0-9]*$/;
const URL_CREDENTIALS_MESSAGE = 'url must not contain embedded credentials';

export const capabilitiesSchema = z
  .object({
    gpuCount: z.number().int().min(0).optional(),
    defaultLimits: z
      .object({
        cpuCores: z.number().positive().optional(),
        memoryMb: z.number().int().positive().optional(),
        pidsLimit: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    maxCpuCores: z.number().positive().optional(),
    maxMemoryMb: z.number().int().positive().optional(),
    maxPidsLimit: z.number().int().positive().optional(),
  })
  .strict();

export const dockerConfigSchema = z
  .object({
    url: z
      .string()
      .trim()
      .min(1)
      .refine((url) => !hasUrlCredentials(url), URL_CREDENTIALS_MESSAGE),
    defaultUser: z.string().trim().min(1).optional(),
  })
  .strict();

export const gitlabConfigSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((url) => !hasUrlCredentials(url), URL_CREDENTIALS_MESSAGE),
    project: z.string().trim().min(1),
    branch: z.string().trim().min(1).optional(),
    runnerTag: z.string().trim().min(1).optional(),
  })
  .strict();

export const createComputeProviderDtoSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(256).optional(),
    providerKind: z.enum(['docker', 'gitlab']),
    os: z.string().trim().min(1).default('linux'),
    arch: z.string().trim().min(1).default('amd64'),
    isContinuousSupported: z.boolean().optional(),
    maxJobDurationSec: z.number().int().min(0).default(0),
    priority: z.number().int().default(0),
    capabilities: capabilitiesSchema.default({}),
    config: z.record(z.string(), z.unknown()),
    credentialMetadataId: z.string().uuid().nullable().optional(),
  })
  .strict();

export const updateComputeProviderDtoSchema = z
  .object({
    displayName: z.string().trim().min(1).max(256).optional(),
    os: z.string().trim().min(1).optional(),
    arch: z.string().trim().min(1).optional(),
    isContinuousSupported: z.boolean().optional(),
    maxJobDurationSec: z.number().int().min(0).optional(),
    priority: z.number().int().optional(),
    capabilities: capabilitiesSchema.optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    credentialMetadataId: z.string().uuid().nullable().optional(),
    status: z.enum(['ready', 'disabled']).optional(),
  })
  .strict();

export type CreateComputeProviderDto = z.infer<
  typeof createComputeProviderDtoSchema
>;
export type UpdateComputeProviderDto = z.infer<
  typeof updateComputeProviderDtoSchema
>;

export function validateProviderConfig(
  kind: ProviderKind,
  rawConfig: unknown,
): ProviderConfig {
  if (kind === 'docker') {
    const parsed = dockerConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw new AppError(
        'bad_request',
        `Invalid docker provider config: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`,
      );
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(parsed.data.url);
    } catch {
      throw new AppError(
        'bad_request',
        'Invalid docker provider config: url must be a valid URL',
      );
    }
    if (
      parsedUrl.protocol !== 'http:' &&
      parsedUrl.protocol !== 'https:' &&
      parsedUrl.protocol !== 'tcp:'
    ) {
      throw new AppError(
        'bad_request',
        `Docker provider URL protocol "${parsedUrl.protocol}" is not allowed (use http:, https:, or tcp:)`,
      );
    }
    const defaultUser = parsed.data.defaultUser ?? '1000:1000';
    if (!NON_ROOT_UID_GID_REGEX.test(defaultUser)) {
      throw new AppError(
        'bad_request',
        'Docker defaultUser must be a non-root numeric uid:gid pair (e.g. "1000:1000")',
      );
    }
    return { url: parsed.data.url, defaultUser };
  }

  const parsed = gitlabConfigSchema.safeParse(rawConfig);
  if (!parsed.success) {
    throw new AppError(
      'bad_request',
      `Invalid gitlab provider config: ${parsed.error.issues[0]?.message ?? 'requires url and explicit project'}`,
    );
  }
  return parsed.data;
}
