import {
  AccessPolicy,
  type CallerIdentity,
  type IAuthorizationPolicy,
} from '../auth/index.js';
import { AppError, type ValidationIssue } from '../common/errors/app.error.js';
import type { ComputeSpec } from '../dt-configuration/index.js';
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
  spec: ComputeSpec,
): string[] {
  const issues: string[] = [];

  if (spec.platform === 'DOCKER' && provider.providerKind !== 'docker') {
    issues.push('requires docker provider');
  } else if (
    spec.platform === 'GITLAB_CI' &&
    provider.providerKind !== 'gitlab'
  ) {
    issues.push('requires gitlab provider');
  } else if (
    spec.platform === 'ANY_CONTAINER' &&
    provider.providerKind !== 'docker'
  ) {
    issues.push('requires container-capable provider');
  }

  if (spec.os && provider.os.toLowerCase() !== spec.os.toLowerCase()) {
    issues.push(`os "${provider.os}" does not match "${spec.os}"`);
  }
  if (spec.arch && provider.arch.toLowerCase() !== spec.arch.toLowerCase()) {
    issues.push(`arch "${provider.arch}" does not match "${spec.arch}"`);
  }
  if (spec.mode === 'CONTINUOUS' && !provider.isContinuousSupported) {
    issues.push('continuous mode is not supported');
  }

  if (provider.maxJobDurationSec > 0) {
    if (
      spec.timeouts.maxRuntimeSec === 0 ||
      spec.timeouts.maxRuntimeSec > provider.maxJobDurationSec
    ) {
      issues.push(
        `maxRuntimeSec exceeds provider limit (${provider.maxJobDurationSec}s)`,
      );
    }
  }

  const reqGpu = spec.resources?.gpuCount ?? 0;
  const availGpu = provider.capabilities.gpuCount ?? 0;
  if (reqGpu > availGpu) {
    issues.push(`requires ${reqGpu} GPU(s), provider has ${availGpu}`);
  }

  const maxCpu = provider.capabilities.maxCpuCores;
  if (
    maxCpu !== undefined &&
    spec.resources?.cpuCores !== undefined &&
    spec.resources.cpuCores > maxCpu
  ) {
    issues.push(`cpuCores exceeds provider ceiling (${maxCpu})`);
  }

  const maxMem = provider.capabilities.maxMemoryMb;
  if (
    maxMem !== undefined &&
    spec.resources?.memoryMb !== undefined &&
    spec.resources.memoryMb > maxMem
  ) {
    issues.push(`memoryMb exceeds provider ceiling (${maxMem})`);
  }

  const maxPids = provider.capabilities.maxPidsLimit;
  if (
    maxPids !== undefined &&
    spec.resources?.pidsLimit !== undefined &&
    spec.resources.pidsLimit > maxPids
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
  computeSpec: ComputeSpec,
  authz: IAuthorizationPolicy = DEFAULT_AUTHZ_POLICY,
): ComputeProviderRecord {
  const visible = providers.filter((p) => isVisibleAndReady(p, caller, authz));

  if (computeSpec.providerPin) {
    const pin = computeSpec.providerPin;
    const pinned =
      pin.kind === 'id'
        ? visible.find((p) => p.id === pin.computeProviderId)
        : visible.find((p) => p.ownerType === pin.scope && p.name === pin.name);

    if (!pinned) {
      throw new AppError(
        'bad_request',
        'Pinned compute provider is unavailable or not found',
      );
    }

    const mismatch = checkCompatibilityIssues(pinned, computeSpec);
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
    const reasons = checkCompatibilityIssues(provider, computeSpec);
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
  compatible.sort(compareProviders);

  if (compatible.length === 0) {
    throw new AppError(
      'bad_request',
      visible.length === 0
        ? 'No ready compute provider is available for this caller'
        : `No compatible compute provider is available for this DT configuration (${diagnostics.length} candidate(s) rejected)`,
      diagnostics.length > 0 ? diagnostics : undefined,
    );
  }
  return compatible[0];
}
