import { z } from 'zod';
import type { SectionEnvMap } from '../config.parsers.js';

export const authConfigSchema = z
  .object({
    mode: z.enum(['oidc', 'dev']).default('oidc'),
    issuerUrl: z.string().url().optional(),
    jwksUri: z.string().url().optional(),
    audience: z.string().trim().min(1).optional(),
    clockSkewSec: z.coerce.number().int().min(0).max(30).default(15),
    jwksCooldownSec: z.coerce.number().int().min(0).max(3600).default(30),
    devSub: z.string().trim().min(1).default('dev-user'),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.mode === 'oidc') {
      if (!cfg.issuerUrl) {
        ctx.addIssue({
          code: 'custom',
          path: ['issuerUrl'],
          message: 'auth.issuerUrl is required when auth.mode is "oidc"',
        });
      }
      if (!cfg.audience) {
        ctx.addIssue({
          code: 'custom',
          path: ['audience'],
          message: 'auth.audience is required when auth.mode is "oidc"',
        });
      }
    }
    if (cfg.mode === 'dev' && process.env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['mode'],
        message: 'auth.mode="dev" is forbidden when NODE_ENV=production',
      });
    }
  });

export type AuthSettings = Readonly<z.infer<typeof authConfigSchema>>;

export const AUTH_ENV: SectionEnvMap<AuthSettings> = {
  mode: 'EXECUTION_MANAGER_AUTH_MODE',
  issuerUrl: 'EXECUTION_MANAGER_AUTH_ISSUER_URL',
  jwksUri: 'EXECUTION_MANAGER_AUTH_JWKS_URI',
  audience: 'EXECUTION_MANAGER_AUTH_AUDIENCE',
  clockSkewSec: 'EXECUTION_MANAGER_AUTH_CLOCK_SKEW_SEC',
  jwksCooldownSec: 'EXECUTION_MANAGER_AUTH_JWKS_COOLDOWN_SEC',
  devSub: 'EXECUTION_MANAGER_AUTH_DEV_SUB',
};
