import { z } from 'zod';
import type { SectionEnvMap } from '../config.parsers.js';

export const assetsConfigSchema = z
  .object({
    maxFiles: z.coerce.number().int().min(1).default(2000),
    maxTotalBytes: z.coerce
      .number()
      .int()
      .min(1024)
      .default(100 * 1024 * 1024),
    gitTimeoutMs: z.coerce.number().int().min(1000).default(60000),
  })
  .strict();

export type AssetsSettings = Readonly<z.infer<typeof assetsConfigSchema>>;

export const ASSETS_ENV: SectionEnvMap<AssetsSettings> = {
  maxFiles: 'EXECUTION_MANAGER_ASSETS_MAX_FILES',
  maxTotalBytes: 'EXECUTION_MANAGER_ASSETS_MAX_TOTAL_BYTES',
  gitTimeoutMs: 'EXECUTION_MANAGER_ASSETS_GIT_TIMEOUT_MS',
};
