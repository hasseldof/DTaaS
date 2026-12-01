import { z } from 'zod';
import { secretPayloadEnrolSchema } from '../stores/secret-payload.validator.js';

export const createCredentialDtoSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    domain: z.enum([
      'compute_provider',
      'container_registry',
      'asset_store',
      'external_service',
      'physical_twin',
    ]),
    host: z.string().trim().min(1).optional(),
    payload: secretPayloadEnrolSchema,
  })
  .strict();

export const rotateCredentialDtoSchema = z
  .object({
    payload: secretPayloadEnrolSchema,
  })
  .strict();

export type CreateCredentialDto = z.infer<typeof createCredentialDtoSchema>;
export type RotateCredentialDto = z.infer<typeof rotateCredentialDtoSchema>;
