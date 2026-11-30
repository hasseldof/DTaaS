import { z } from 'zod';
import { type SectionEnvMap, trimSlashes } from '../config.parsers.js';

export const serverConfigSchema = z
  .object({
    hostname: z.string().trim().min(1).default('127.0.0.1'),
    port: z.coerce.number().int().min(1).max(65535).default(4004),
    routePrefix: z.string().default('execution-manager').transform(trimSlashes),
  })
  .strict();

export type ServerSettings = Readonly<z.infer<typeof serverConfigSchema>>;

export const SERVER_ENV: SectionEnvMap<ServerSettings> = {
  hostname: 'EXECUTION_MANAGER_HOSTNAME',
  port: 'EXECUTION_MANAGER_PORT',
  routePrefix: 'EXECUTION_MANAGER_ROUTE_PREFIX',
};
