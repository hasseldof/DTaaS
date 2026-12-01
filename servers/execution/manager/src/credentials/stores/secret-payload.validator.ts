import { z } from 'zod';
import { SecretPayloadInvalidError } from '../credentials.errors.js';
import type { SecretPayload, SecretPayloadKind } from '../credentials.types.js';

export const secretPayloadEnrolSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('token'),
      token: z.string().min(6, 'Token must be at least 6 characters'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('basic'),
      username: z.string().min(1),
      password: z.string().min(6, 'Password must be at least 6 characters'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('key_pair'),
      accessKey: z.string().min(1),
      secretKey: z.string().min(6, 'Secret key must be at least 6 characters'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('tls_client_cert'),
      ca: z.string().min(1).optional(),
      cert: z.string().min(1),
      key: z.string().min(6, 'Private key must be at least 6 characters'),
    })
    .strict(),
]);

const storedPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('token'), token: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('basic'),
      username: z.string().min(1),
      password: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal('key_pair'),
      accessKey: z.string().min(1),
      secretKey: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal('tls_client_cert'),
      ca: z.string().min(1).optional(),
      cert: z.string().min(1),
      key: z.string().min(1),
    })
    .strict(),
]);

export function validateStoredPayload(
  raw: unknown,
  expectedKind: SecretPayloadKind,
): SecretPayload {
  const parsed = storedPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SecretPayloadInvalidError(
      'Stored secret payload has an invalid structure',
    );
  }
  if (parsed.data.kind !== expectedKind) {
    throw new SecretPayloadInvalidError(
      `Stored secret payload kind "${parsed.data.kind}" does not match expected "${expectedKind}"`,
    );
  }
  return parsed.data;
}
