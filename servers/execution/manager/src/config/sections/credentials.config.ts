import { z } from 'zod';
import {
  applyEnvMap,
  isPlainObject,
  type SectionEnvMap,
} from '../config.parsers.js';

export const openbaoConfigSchema = z
  .object({
    url: z.string().url().optional(),
    mountPath: z.string().trim().min(1).default('secret'),
    roleId: z.string().trim().min(1).optional(),
    secretIdFile: z.string().trim().min(1).optional(),
    secretId: z.string().trim().min(1).optional(),
    token: z.string().trim().min(1).optional(),
    caFile: z.string().trim().min(1).optional(),
    timeoutMs: z.coerce.number().int().min(100).max(120000).default(5000),
  })
  .strict();

export type OpenBaoSettings = Readonly<z.infer<typeof openbaoConfigSchema>>;

export const OPENBAO_ENV: SectionEnvMap<OpenBaoSettings> = {
  url: 'EXECUTION_MANAGER_OPENBAO_URL',
  mountPath: 'EXECUTION_MANAGER_OPENBAO_MOUNT_PATH',
  roleId: 'EXECUTION_MANAGER_OPENBAO_ROLE_ID',
  secretIdFile: 'EXECUTION_MANAGER_OPENBAO_SECRET_ID_FILE',
  secretId: 'EXECUTION_MANAGER_OPENBAO_SECRET_ID',
  token: 'EXECUTION_MANAGER_OPENBAO_TOKEN',
  caFile: 'EXECUTION_MANAGER_OPENBAO_CA_FILE',
  timeoutMs: 'EXECUTION_MANAGER_OPENBAO_TIMEOUT_MS',
};

export const credentialsConfigSchema = z
  .object({
    storeKind: z.enum(['openbao', 'memory']).default('openbao'),
    file: z.string().trim().min(1).optional(),
    openbao: openbaoConfigSchema.prefault({}),
    deleteMarkerTtlSec: z.coerce.number().int().min(5).default(30),
    orphanGrantGraceSec: z.coerce.number().int().min(10).default(300),
    orphanGrantPollSec: z.coerce.number().int().min(5).default(60),
  })
  .strict();

export type CredentialsSettings = Readonly<
  z.infer<typeof credentialsConfigSchema>
>;

export const CREDENTIALS_ENV: SectionEnvMap<
  Omit<CredentialsSettings, 'openbao'>
> = {
  storeKind: 'EXECUTION_MANAGER_CREDENTIALS_STORE_KIND',
  file: 'EXECUTION_MANAGER_CREDENTIALS_FILE',
  deleteMarkerTtlSec: 'EXECUTION_MANAGER_CREDENTIALS_DELETE_MARKER_TTL_SEC',
  orphanGrantGraceSec: 'EXECUTION_MANAGER_CREDENTIALS_ORPHAN_GRANT_GRACE_SEC',
  orphanGrantPollSec: 'EXECUTION_MANAGER_CREDENTIALS_ORPHAN_GRANT_POLL_SEC',
};

export function applyCredentialsEnv(
  target: Record<string, unknown>,
  source: NodeJS.ProcessEnv,
): void {
  applyEnvMap(target, CREDENTIALS_ENV, source);
  const existing = target.openbao;
  if (existing !== undefined && !isPlainObject(existing)) {
    return;
  }
  const baoTarget: Record<string, unknown> = existing ? { ...existing } : {};
  if (applyEnvMap(baoTarget, OPENBAO_ENV, source) || existing !== undefined) {
    target.openbao = baoTarget;
  }
}
