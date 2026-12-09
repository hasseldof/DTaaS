import { z } from 'zod';
import type { ConfigurationIssue } from '../errors.js';

export const FULL_SHA_REGEX = /^[0-9a-f]{40}$/i;

export const nonEmptyStringSchema = z.string().trim().min(1);

export const configScopeSchema = z.enum(['user', 'platform']);

export const credentialRefSchema = z
  .object({
    scope: configScopeSchema,
    name: nonEmptyStringSchema,
  })
  .strict();

export const providerPinSchema = z
  .object({
    scope: configScopeSchema,
    name: nonEmptyStringSchema,
  })
  .strict();

export function isValidPosixTargetPath(raw: string): boolean {
  if (!raw.startsWith('/') || raw.includes('\\') || raw.includes('\0')) {
    return false;
  }
  const segments = raw.split('/').filter((seg) => seg.length > 0);
  if (segments.length === 0) return false;
  return !segments.some((seg) => seg === '.' || seg === '..');
}

export function isValidRelativePosixPath(raw: string): boolean {
  if (
    raw.length === 0 ||
    raw.startsWith('/') ||
    raw.includes('\\') ||
    raw.includes('\0')
  ) {
    return false;
  }
  const segments = raw.split('/');
  if (segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    return false;
  }
  return true;
}

export function isValidUriWithProtocols(
  raw: string,
  allowedProtocols: readonly string[],
): boolean {
  if (raw.trim().startsWith('-')) return false;
  try {
    const parsed = new URL(raw);
    return (
      allowedProtocols.includes(parsed.protocol.toLowerCase()) &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

export function isValidEndpointUri(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export const EMBEDDED_CREDENTIALS_MESSAGE =
  'URI must not contain embedded credentials; reference a credential with credentialRef';

// Unparsable input passes here: the URI's own validity check reports it.
export function hasNoEmbeddedCredentials(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.username === '' && parsed.password === '';
  } catch {
    return true;
  }
}

export const posixTargetPathSchema = nonEmptyStringSchema.refine(
  isValidPosixTargetPath,
  'Must be a clean absolute POSIX path with at least one segment (not bare "/", no ".", "..", or "\\")',
);

export const relativePosixPathSchema = nonEmptyStringSchema.refine(
  isValidRelativePosixPath,
  'Must be a clean relative POSIX path (no leading "/", ".", "..", or "\\")',
);

export const gitSourceSchema = z
  .object({
    type: z.literal('git'),
    uri: nonEmptyStringSchema
      .refine(
        (uri) => isValidUriWithProtocols(uri, ['https:']),
        'Git source uri must be a valid https:// URL',
      )
      .refine(hasNoEmbeddedCredentials, EMBEDDED_CREDENTIALS_MESSAGE),
    branch: nonEmptyStringSchema.optional(),
    tag: nonEmptyStringSchema.optional(),
    commit: z
      .string()
      .regex(FULL_SHA_REGEX, 'Git commit must be a 40-character hex SHA')
      .optional(),
    subpath: relativePosixPathSchema.optional(),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict()
  .superRefine((src, ctx) => {
    const selectors = [src.branch, src.tag, src.commit].filter(
      (v) => v !== undefined,
    );
    if (selectors.length > 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'At most one of branch, tag, or commit may be specified',
        path: [],
      });
    }
  });

export const inlineSourceSchema = z
  .object({
    type: z.literal('inline'),
    files: z.record(z.string(), z.string()).superRefine((files, ctx) => {
      const entries = Object.keys(files);
      if (entries.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'Inline source must contain at least one file',
          path: [],
        });
        return;
      }
      for (const filePath of entries) {
        if (!isValidRelativePosixPath(filePath)) {
          ctx.addIssue({
            code: 'custom',
            message: `Invalid relative POSIX file path "${filePath}"`,
            path: [filePath],
          });
        }
      }
    }),
  })
  .strict();

export const s3SourceSchema = z
  .object({
    type: z.literal('s3'),
    uri: nonEmptyStringSchema
      .refine(
        (uri) => isValidUriWithProtocols(uri, ['s3:']),
        'S3 source uri must be a valid s3:// URL',
      )
      .refine(hasNoEmbeddedCredentials, EMBEDDED_CREDENTIALS_MESSAGE),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

export const httpSourceSchema = z
  .object({
    type: z.literal('http'),
    uri: nonEmptyStringSchema
      .refine(
        (uri) => isValidUriWithProtocols(uri, ['http:', 'https:']),
        'HTTP source uri must be a valid http:// or https:// URL',
      )
      .refine(hasNoEmbeddedCredentials, EMBEDDED_CREDENTIALS_MESSAGE),
    credentialRef: credentialRefSchema.optional(),
  })
  .strict();

export function prefixDocPath(
  docIndex: number,
  segments: readonly PropertyKey[],
): string {
  const base = `documents[${docIndex}]`;
  if (segments.length === 0) return base;
  return `${base}.${segments.map(String).join('.')}`;
}

export function zodIssuesToConfigurationIssues(
  issues: readonly z.core.$ZodIssue[],
  docIndex: number,
): ConfigurationIssue[] {
  return issues.map((issue) => ({
    path: prefixDocPath(docIndex, issue.path),
    code: issue.code,
    message: issue.message,
  }));
}

export function toInputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { io: 'input' }) as Record<
    string,
    unknown
  >;
  const copy = { ...raw };
  delete copy.$schema;
  return copy;
}
