import { existsSync, readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { z } from 'zod';
import { AppError } from '../common/errors/app.error.js';
import {
  capabilitiesSchema,
  validateProviderConfig,
} from './dto/compute-providers.dto.js';
import type { ConfiguredComputeProviderEntry } from './provider-registry.types.js';

const configuredProviderSchema = z
  .object({
    name: z.string().trim().min(1),
    displayName: z.string().trim().min(1).optional(),
    providerKind: z.enum(['docker', 'gitlab']),
    os: z.string().trim().min(1).default('linux'),
    arch: z.string().trim().min(1).default('amd64'),
    isContinuousSupported: z.boolean().optional(),
    maxJobDurationSec: z.number().int().min(0).default(0),
    priority: z.number().int().default(0),
    capabilities: capabilitiesSchema.default({}),
    credentialName: z.string().trim().min(1).optional(),
    config: z.record(z.string(), z.unknown()),
  })
  .strict();

const configuredProvidersFileSchema = z
  .object({
    computeProviders: z.array(configuredProviderSchema).default([]),
  })
  .strict();

export function loadPlatformProvidersFile(
  filePath?: string,
): ConfiguredComputeProviderEntry[] {
  if (!filePath) {
    return [];
  }
  if (!existsSync(filePath)) {
    throw new Error(
      `Configured platform compute providers file not found: ${filePath}`,
    );
  }
  const raw = readFileSync(filePath, 'utf8');
  const parsedYaml = load(raw);
  if (parsedYaml === undefined || parsedYaml === null) {
    return [];
  }
  const parsed = configuredProvidersFileSchema.parse(parsedYaml);
  return parsed.computeProviders.map((entry) => {
    if (
      entry.providerKind === 'gitlab' &&
      entry.isContinuousSupported === true
    ) {
      throw new AppError(
        'bad_request',
        'GitLab compute providers do not support continuous executions',
      );
    }
    return {
      name: entry.name,
      displayName: entry.displayName ?? entry.name,
      providerKind: entry.providerKind,
      os: entry.os,
      arch: entry.arch,
      isContinuousSupported:
        entry.isContinuousSupported ?? entry.providerKind === 'docker',
      maxJobDurationSec: entry.maxJobDurationSec,
      priority: entry.priority,
      capabilities: entry.capabilities,
      config: validateProviderConfig(entry.providerKind, entry.config),
      credentialName: entry.credentialName,
    };
  });
}
