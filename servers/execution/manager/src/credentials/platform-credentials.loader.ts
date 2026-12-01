import { existsSync, readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { z } from 'zod';
import {
  extractNormalizedUriHost,
  normalizeHost,
  normalizeRegistryHost,
} from '../common/utils/host-normalizer.js';
import type {
  ConfiguredCredentialEntry,
  CredentialDomain,
} from './credentials.types.js';

const HOST_REQUIRED_DOMAINS = new Set<CredentialDomain>([
  'container_registry',
  'asset_store',
]);

const configuredCredentialSchema = z
  .object({
    name: z.string().trim().min(1),
    ownerType: z.literal('platform'),
    domain: z.enum([
      'compute_provider',
      'container_registry',
      'asset_store',
      'external_service',
      'physical_twin',
    ]),
    payloadKind: z.enum(['token', 'basic', 'key_pair', 'tls_client_cert']),
    host: z.string().trim().min(1).optional(),
    secretRef: z.string().trim().min(1),
  })
  .strict();

const configuredCredentialsFileSchema = z
  .object({
    credentials: z.array(configuredCredentialSchema).default([]),
  })
  .strict();

function normalizeConfiguredHost(
  domain: CredentialDomain,
  name: string,
  rawHost?: string,
): string | null {
  if (HOST_REQUIRED_DOMAINS.has(domain) && !rawHost) {
    throw new Error(
      `Configured credential "${name}" in domain "${domain}" requires a host`,
    );
  }
  if (!rawHost) return null;
  if (domain === 'container_registry') {
    const candidate = rawHost.includes('://')
      ? extractNormalizedUriHost(rawHost, 'container_registry')
      : rawHost;
    return normalizeRegistryHost(`${candidate}/_`);
  }
  if (rawHost.includes('://')) {
    return extractNormalizedUriHost(rawHost, domain);
  }
  return normalizeHost(rawHost, 'https:');
}

export function loadPlatformCredentialsFile(
  filePath?: string,
): ConfiguredCredentialEntry[] {
  if (!filePath) {
    return [];
  }
  if (!existsSync(filePath)) {
    throw new Error(
      `Configured platform credentials file not found: ${filePath}`,
    );
  }
  const raw = readFileSync(filePath, 'utf8');
  const parsedYaml = load(raw);
  if (parsedYaml === undefined || parsedYaml === null) {
    return [];
  }
  const parsed = configuredCredentialsFileSchema.parse(parsedYaml);
  return parsed.credentials.map((entry) => ({
    name: entry.name,
    ownerType: 'platform',
    domain: entry.domain,
    payloadKind: entry.payloadKind,
    host: normalizeConfiguredHost(entry.domain, entry.name, entry.host),
    secretRef: entry.secretRef,
  }));
}
