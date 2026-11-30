import { z } from 'zod';
import type { SectionEnvMap } from '../config.parsers.js';

export const providerRegistryConfigSchema = z
  .object({
    file: z.string().trim().min(1).optional(),
    deleteMarkerTtlSec: z.coerce.number().int().min(5).default(30),
  })
  .strict();

export type ProviderRegistrySettings = Readonly<
  z.infer<typeof providerRegistryConfigSchema>
>;

export const PROVIDER_REGISTRY_ENV: SectionEnvMap<ProviderRegistrySettings> = {
  file: 'EXECUTION_MANAGER_PROVIDERS_FILE',
  deleteMarkerTtlSec: 'EXECUTION_MANAGER_PROVIDERS_DELETE_MARKER_TTL_SEC',
};
