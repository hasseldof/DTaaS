import {
  AccessPolicy,
  type CallerIdentity,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError, type ValidationIssue } from '../common/errors/app.error.js';
import type { PlacementRequest } from './interfaces/compute-provider-registry.interface.js';
import type { ComputeProviderRecord } from './provider-registry.types.js';

const DEFAULT_AUTHZ_POLICY: IAuthorizationPolicy = new AccessPolicy();

function isVisibleAndReady(
  provider: ComputeProviderRecord,
  caller: CallerIdentity,
  authz: IAuthorizationPolicy,
): boolean {
  if (provider.status !== 'ready' || provider.deletingAt !== null) {
    return false;
  }
  return authz.canUseComputeProvider(caller, provider).allowed;
}

function checkCompatibilityIssues(
  provider: ComputeProviderRecord,
  request: PlacementRequest,
): string[] {
  const { mode, infrastructure } = request;
  const issues: string[] = [];

  if (mode === 'continuous' && !provider.isContinuousSupported) {
    issues.push('continuous mode is not supported');
  }

  if (
    infrastructure.imagePullCredentialRef &&
    provider.providerKind === 'gitlab'
  ) {
    issues.push(
      'gitlab providers do not support ExecMS container_registry pull credentials',
    );
  }

  if (
    infrastructure.os &&
    provider.os.toLowerCase() !== infrastructure.os.toLowerCase()
  ) {
    issues.push(`os "${provider.os}" does not match "${infrastructure.os}"`);
  }
  if (
    infrastructure.arch &&
    provider.arch.toLowerCase() !== infrastructure.arch.toLowerCase()
  ) {
    issues.push(
      `arch "${provider.arch}" does not match "${infrastructure.arch}"`,
    );
  }

  const reqGpu = infrastructure.resources?.gpuCount ?? 0;
  const availGpu = provider.capabilities.gpuCount ?? 0;
  if (reqGpu > availGpu) {
    issues.push(`requires ${reqGpu} GPU(s), provider has ${availGpu}`);
  }

  const maxCpu = provider.capabilities.maxCpuCores;
  if (
    maxCpu !== undefined &&
    infrastructure.resources?.cpuCores !== undefined &&
    infrastructure.resources.cpuCores > maxCpu
  ) {
    issues.push(`cpuCores exceeds provider ceiling (${maxCpu})`);
  }

  const maxMem = provider.capabilities.maxMemoryMb;
  if (
    maxMem !== undefined &&
    infrastructure.resources?.memoryMb !== undefined &&
    infrastructure.resources.memoryMb > maxMem
  ) {
    issues.push(`memoryMb exceeds provider ceiling (${maxMem})`);
  }

  const maxPids = provider.capabilities.maxPidsLimit;
  if (
    maxPids !== undefined &&
    infrastructure.resources?.pidsLimit !== undefined &&
    infrastructure.resources.pidsLimit > maxPids
  ) {
    issues.push(`pidsLimit exceeds provider ceiling (${maxPids})`);
  }

  return issues;
}

function compareProviders(
  a: ComputeProviderRecord,
  b: ComputeProviderRecord,
): number {
  const scopeRankA = a.ownerType === 'user' ? 0 : 1;
  const scopeRankB = b.ownerType === 'user' ? 0 : 1;
  if (scopeRankA !== scopeRankB) return scopeRankA - scopeRankB;
  if (a.priority !== b.priority) return b.priority - a.priority;
  const nameOrder = a.name.localeCompare(b.name);
  if (nameOrder !== 0) return nameOrder;
  return a.id.localeCompare(b.id);
}

export function evaluatePlacement(
  caller: CallerIdentity,
  providers: readonly ComputeProviderRecord[],
  request: PlacementRequest,
  authz: IAuthorizationPolicy = DEFAULT_AUTHZ_POLICY,
): ComputeProviderRecord {
  const visible = providers.filter((p) => isVisibleAndReady(p, caller, authz));

  if (request.infrastructure.provider) {
    const pin = request.infrastructure.provider;
    const pinned = visible.find(
      (p) => p.ownerType === pin.scope && p.name === pin.name,
    );

    if (!pinned) {
      throw new AppError(
        'bad_request',
        'Pinned compute provider is unavailable or not found',
      );
    }

    const mismatch = checkCompatibilityIssues(pinned, request);
    if (mismatch.length > 0) {
      throw new AppError(
        'bad_request',
        `Compute provider "${pinned.name}" is incompatible: ${mismatch.join('; ')}`,
        mismatch.map((message) => ({
          path: `computeProviders.${pinned.name}`,
          code: 'incompatible_provider',
          message,
        })),
      );
    }
    return pinned;
  }

  const compatible: ComputeProviderRecord[] = [];
  const diagnostics: ValidationIssue[] = [];
  for (const provider of visible) {
    const reasons = checkCompatibilityIssues(provider, request);
    if (reasons.length === 0) {
      compatible.push(provider);
    } else {
      diagnostics.push({
        path: `computeProviders.${provider.name}`,
        code: 'incompatible_provider',
        message: reasons.join('; '),
      });
    }
  }

  if (compatible.length === 0) {
    throw new AppError(
      'bad_request',
      visible.length === 0
        ? 'No ready compute providers are available for this caller'
        : 'No compatible compute provider satisfies the DT infrastructure requirements',
      diagnostics,
    );
  }

  compatible.sort(compareProviders);
  return compatible[0];
}
