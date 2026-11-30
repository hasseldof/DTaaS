import { z } from 'zod';
import {
  applyEnvMap,
  deriveDbUrl,
  readEnv,
  type SectionEnvMap,
} from '../config.parsers.js';

export const databaseConfigSchema = z
  .object({
    executionsUrl: z.string().trim().min(1).optional(),
    credentialsUrl: z.string().trim().min(1).optional(),
    providersUrl: z.string().trim().min(1).optional(),
    autoMigrate: z.boolean().default(true),
    poolMax: z.coerce.number().int().min(1).max(100).default(10),
  })
  .strict();

export type DatabaseSettings = Readonly<z.infer<typeof databaseConfigSchema>>;

export const DATABASE_ENV: SectionEnvMap<DatabaseSettings> = {
  executionsUrl: 'EXECUTION_MANAGER_DB_EXECUTIONS_URL',
  credentialsUrl: 'EXECUTION_MANAGER_DB_CREDENTIALS_URL',
  providersUrl: 'EXECUTION_MANAGER_DB_PROVIDERS_URL',
  autoMigrate: { env: 'EXECUTION_MANAGER_DB_AUTO_MIGRATE', kind: 'boolean' },
  poolMax: 'EXECUTION_MANAGER_DB_POOL_MAX',
};

export function applyDatabaseEnv(
  target: Record<string, unknown>,
  source: NodeJS.ProcessEnv,
): void {
  const baseUrl = readEnv(source, 'EXECUTION_MANAGER_DATABASE_URL');
  if (baseUrl !== undefined) {
    target.executionsUrl = deriveDbUrl(baseUrl, 'execms_executions');
    target.credentialsUrl = deriveDbUrl(baseUrl, 'execms_credentials');
    target.providersUrl = deriveDbUrl(baseUrl, 'execms_providers');
  }
  applyEnvMap(target, DATABASE_ENV, source);
}
