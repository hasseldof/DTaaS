import { AppError } from '../errors/app.error.js';

const DOCKER_HUB_ALIASES = new Set([
  'docker.io',
  'index.docker.io',
  'registry-1.docker.io',
]);

function stripDefaultPort(hostWithPort: string, protocol?: string): string {
  const proto = protocol?.toLowerCase();
  if (proto === 'https:' && hostWithPort.endsWith(':443')) {
    return hostWithPort.slice(0, -4);
  }
  if (proto === 'http:' && hostWithPort.endsWith(':80')) {
    return hostWithPort.slice(0, -3);
  }
  return hostWithPort;
}

function trimTrailingDot(hostAndPort: string): string {
  const colonIdx = hostAndPort.lastIndexOf(':');
  if (colonIdx > -1 && !hostAndPort.includes(']')) {
    const host = hostAndPort.slice(0, colonIdx).replace(/\.+$/, '');
    const port = hostAndPort.slice(colonIdx);
    return `${host}${port}`;
  }
  return hostAndPort.replace(/\.+$/, '');
}

export function normalizeHost(rawHost: string, protocol?: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) {
    throw new AppError('bad_request', 'Host must not be empty');
  }
  const withoutTrailingDot = trimTrailingDot(trimmed);
  return stripDefaultPort(withoutTrailingDot, protocol);
}

export function extractNormalizedUriHost(uri: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new AppError('bad_request', `Invalid ${label} URI "${uri}"`);
  }
  if (!parsed.hostname) {
    throw new AppError(
      'bad_request',
      `${label} URI must include a hostname (got "${uri}")`,
    );
  }
  const hostPort = parsed.port
    ? `${parsed.hostname}:${parsed.port}`
    : parsed.hostname;
  return normalizeHost(hostPort, parsed.protocol);
}

export function normalizeRegistryHost(imageRef: string): string {
  const trimmed = imageRef.trim();
  if (!trimmed) {
    throw new AppError('bad_request', 'Container image reference is empty');
  }
  const withoutDigest = trimmed.split('@')[0] ?? trimmed;
  const firstSlash = withoutDigest.indexOf('/');
  if (firstSlash === -1) {
    return 'docker.io';
  }
  const firstSegment = withoutDigest.slice(0, firstSlash);
  const looksLikeRegistry =
    firstSegment.includes('.') ||
    firstSegment.includes(':') ||
    firstSegment === 'localhost';
  if (!looksLikeRegistry) {
    return 'docker.io';
  }
  const normalized = normalizeHost(firstSegment, 'https:');
  return DOCKER_HUB_ALIASES.has(normalized) ? 'docker.io' : normalized;
}

export function assertHttpsUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError('bad_request', `Invalid ${label} URL "${rawUrl}"`);
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new AppError(
      'bad_request',
      `${label} URL must use https:// (got "${rawUrl}")`,
    );
  }
  return parsed;
}
