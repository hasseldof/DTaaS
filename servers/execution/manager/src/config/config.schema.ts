import { z } from 'zod';
import {
  applyEnvMap,
  isPlainObject,
  type SectionEnvMap,
} from './config.parsers.js';
import { ASSETS_ENV, assetsConfigSchema } from './sections/assets.config.js';
import { AUTH_ENV, authConfigSchema } from './sections/auth.config.js';
import {
  applyCredentialsEnv,
  credentialsConfigSchema,
} from './sections/credentials.config.js';
import {
  applyDatabaseEnv,
  databaseConfigSchema,
} from './sections/database.config.js';
import {
  EXECUTIONS_ENV,
  executionsConfigSchema,
} from './sections/executions.config.js';
import { MQTT_ENV, mqttConfigSchema } from './sections/mqtt.config.js';
import {
  PROVIDER_REGISTRY_ENV,
  providerRegistryConfigSchema,
} from './sections/provider-registry.config.js';
import { SERVER_ENV, serverConfigSchema } from './sections/server.config.js';

interface SectionEnvApplicator {
  readonly env?: SectionEnvMap<Record<string, unknown>>;
  readonly applyEnv?: (
    target: Record<string, unknown>,
    source: NodeJS.ProcessEnv,
  ) => void;
}

export const CONFIG_SECTIONS = {
  server: { schema: serverConfigSchema, env: SERVER_ENV },
  database: { schema: databaseConfigSchema, applyEnv: applyDatabaseEnv },
  auth: { schema: authConfigSchema, env: AUTH_ENV },
  credentials: {
    schema: credentialsConfigSchema,
    applyEnv: applyCredentialsEnv,
  },
  providerRegistry: {
    schema: providerRegistryConfigSchema,
    env: PROVIDER_REGISTRY_ENV,
  },
  executions: { schema: executionsConfigSchema, env: EXECUTIONS_ENV },
  assets: { schema: assetsConfigSchema, env: ASSETS_ENV },
  mqtt: { schema: mqttConfigSchema, env: MQTT_ENV },
} as const;

export const executionManagerConfigSchema = z
  .object({
    server: CONFIG_SECTIONS.server.schema.prefault({}),
    database: CONFIG_SECTIONS.database.schema.prefault({}),
    auth: CONFIG_SECTIONS.auth.schema.prefault({}),
    credentials: CONFIG_SECTIONS.credentials.schema.prefault({}),
    providerRegistry: CONFIG_SECTIONS.providerRegistry.schema.prefault({}),
    executions: CONFIG_SECTIONS.executions.schema.prefault({}),
    assets: CONFIG_SECTIONS.assets.schema.prefault({}),
    mqtt: CONFIG_SECTIONS.mqtt.schema.prefault({}),
  })
  .strict();

export type ExecutionManagerSettings = Readonly<
  z.infer<typeof executionManagerConfigSchema>
>;

function applySectionEnv(
  root: Record<string, unknown>,
  name: string,
  section: SectionEnvApplicator,
  env: NodeJS.ProcessEnv,
): void {
  const existing = root[name];
  if (existing !== undefined && !isPlainObject(existing)) {
    return;
  }
  const target: Record<string, unknown> = existing ? { ...existing } : {};
  const before = Object.keys(target).length;
  if (section.applyEnv !== undefined) {
    section.applyEnv(target, env);
  } else if (section.env !== undefined) {
    applyEnvMap(target, section.env, env);
  }
  if (existing !== undefined || Object.keys(target).length > before) {
    root[name] = target;
  }
}

export function parseExecutionManagerConfig(
  fileConfig: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): ExecutionManagerSettings {
  const merged = structuredClone(fileConfig);
  for (const [name, section] of Object.entries(CONFIG_SECTIONS)) {
    applySectionEnv(merged, name, section as SectionEnvApplicator, env);
  }
  return executionManagerConfigSchema.parse(merged);
}
