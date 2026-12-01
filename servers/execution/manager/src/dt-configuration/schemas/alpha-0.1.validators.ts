import type { ConfigurationIssue } from '../errors.js';
import type { AlphaDtConfigDocument } from './alpha-0.1.schema.js';

export function isSafeAbsoluteMountPath(mountPath: string): boolean {
  if (!mountPath.startsWith('/')) return false;
  const segments = mountPath.split('/');
  return !segments.includes('..') && !segments.includes('.');
}

export function isSafeInlineFileName(filename: string): boolean {
  if (filename.startsWith('/') || filename.includes('\\')) return false;
  const segments = filename.split('/');
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

export function isHttpsGitUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function validateStoreLocator(
  item: NonNullable<AlphaDtConfigDocument['assets']['items']>[number],
  index: number,
  issues: ConfigurationIssue[],
): void {
  const basePath = `assets.items.${index}`;
  if (item.mode === 'stage') {
    if (!item.mountPath) {
      issues.push({
        path: `${basePath}.mountPath`,
        code: 'missing_mount_path',
        message: 'mountPath is required when mode is "stage"',
      });
    } else if (!isSafeAbsoluteMountPath(item.mountPath)) {
      issues.push({
        path: `${basePath}.mountPath`,
        code: 'invalid_mount_path',
        message:
          'mountPath must be a clean absolute POSIX path without "." or ".."',
      });
    }
    if (item.store.type !== 'git' && item.store.type !== 'inline') {
      issues.push({
        path: `${basePath}.store.type`,
        code: 'unsupported_stage_store',
        message: `Store type "${item.store.type}" is not supported for mode "stage"; use "link" instead`,
      });
    }
  } else {
    if (item.mountPath !== undefined) {
      issues.push({
        path: `${basePath}.mountPath`,
        code: 'forbidden_mount_path',
        message: 'mountPath is forbidden when mode is "link"',
      });
    }
    if (item.store.type === 'inline') {
      issues.push({
        path: `${basePath}.store.type`,
        code: 'invalid_link_store',
        message: 'Inline store cannot be used with mode "link"',
      });
    }
  }

  if (item.store.type === 'git' && !isHttpsGitUri(item.store.uri)) {
    issues.push({
      path: `${basePath}.store.uri`,
      code: 'invalid_git_uri',
      message: 'Git store uri must use https://',
    });
  }

  if (item.store.type === 'inline') {
    const entries = Object.keys(item.store.files);
    if (entries.length === 0) {
      issues.push({
        path: `${basePath}.store.files`,
        code: 'empty_inline_files',
        message: 'Inline store must declare at least one file',
      });
    }
    for (const filename of entries) {
      if (!isSafeInlineFileName(filename)) {
        issues.push({
          path: `${basePath}.store.files.${filename}`,
          code: 'invalid_inline_filename',
          message: `Unsafe inline filename "${filename}"`,
        });
      }
    }
  }
}

export function validateAssetsInvariants(
  doc: AlphaDtConfigDocument,
  issues: ConfigurationIssue[],
): void {
  const items = doc.assets.items ?? [];
  const seenNames = new Set<string>();
  const seenLinkedAliases = new Set<string>();

  items.forEach((item, index) => {
    if (seenNames.has(item.name)) {
      issues.push({
        path: `assets.items.${index}.name`,
        code: 'duplicate_asset_name',
        message: `Duplicate asset item name "${item.name}"`,
      });
    }
    seenNames.add(item.name);

    validateStoreLocator(item, index, issues);

    if (item.mode === 'link') {
      const alias = item.alias ?? item.name;
      if (seenLinkedAliases.has(alias)) {
        issues.push({
          path: `assets.items.${index}.alias`,
          code: 'duplicate_runtime_alias',
          message: `Duplicate linked_data alias "${alias}"`,
        });
      }
      seenLinkedAliases.add(alias);
    }
  });
}

export function validateConnectionAliases(
  doc: AlphaDtConfigDocument,
  issues: ConfigurationIssue[],
): void {
  const seenServices = new Set<string>();
  (doc.externalServices ?? []).forEach((svc, index) => {
    if (seenServices.has(svc.alias)) {
      issues.push({
        path: `externalServices.${index}.alias`,
        code: 'duplicate_runtime_alias',
        message: `Duplicate external_service alias "${svc.alias}"`,
      });
    }
    seenServices.add(svc.alias);
  });

  const seenPtwins = new Set<string>();
  (doc.physicalTwins ?? []).forEach((pt, index) => {
    if (seenPtwins.has(pt.alias)) {
      issues.push({
        path: `physicalTwins.${index}.alias`,
        code: 'duplicate_runtime_alias',
        message: `Duplicate physical_twin alias "${pt.alias}"`,
      });
    }
    seenPtwins.add(pt.alias);
  });
}

export function validateInfrastructureInvariants(
  doc: AlphaDtConfigDocument,
  issues: ConfigurationIssue[],
): void {
  const infra = doc.infrastructure;
  if (infra.computeProvider && infra.computeProviderId) {
    issues.push({
      path: 'infrastructure',
      code: 'conflicting_provider_pin',
      message: 'Specify either computeProvider or computeProviderId, not both',
    });
  }

  if (infra.platform === 'DOCKER' || infra.platform === 'ANY_CONTAINER') {
    if (!infra.runtimeImage) {
      issues.push({
        path: 'infrastructure.runtimeImage',
        code: 'missing_runtime_image',
        message: `runtimeImage is required for platform ${infra.platform}`,
      });
    }
    if (!doc.assets.lifecycle?.execute?.length) {
      issues.push({
        path: 'assets.lifecycle.execute',
        code: 'missing_execute_lifecycle',
        message: `assets.lifecycle.execute is required for platform ${infra.platform}`,
      });
    }
  }

  if (infra.platform === 'GITLAB_CI') {
    if (infra.mode === 'CONTINUOUS') {
      issues.push({
        path: 'infrastructure.mode',
        code: 'unsupported_gitlab_mode',
        message: 'GITLAB_CI does not support CONTINUOUS execution mode',
      });
    }
    const maxRuntime = infra.timeouts?.maxRuntimeSec;
    if (maxRuntime === undefined || maxRuntime <= 0) {
      issues.push({
        path: 'infrastructure.timeouts.maxRuntimeSec',
        code: 'invalid_gitlab_timeout',
        message: 'GITLAB_CI requires a positive finite maxRuntimeSec',
      });
    }
    if (infra.imagePullCredentialRef) {
      issues.push({
        path: 'infrastructure.imagePullCredentialRef',
        code: 'unsupported_gitlab_image_pull',
        message: 'imagePullCredentialRef is not applicable to GITLAB_CI',
      });
    }
  }
}
