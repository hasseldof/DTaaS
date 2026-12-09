import type {
  ExecutionActionKind,
  ExecutionRecord,
} from '../executions.types.js';

export interface ActionTimeoutSettings {
  readonly observeTimeoutSec: number;
  readonly dockerDefaultStopTimeoutSec: number;
}

export function resolveActionTimeoutSec(
  execution: Pick<ExecutionRecord, 'computeProviderKind' | 'dtConfig'>,
  kind: ExecutionActionKind,
  settings: ActionTimeoutSettings,
): number {
  const timeouts = execution.dtConfig.infrastructure.timeouts;
  switch (kind) {
    case 'provision':
      return timeouts.stagingSec;
    case 'save':
      return timeouts.saveSec;
    case 'terminate':
      return timeouts.terminateSec;
    case 'stop':
      return execution.computeProviderKind === 'docker'
        ? settings.dockerDefaultStopTimeoutSec + settings.observeTimeoutSec
        : settings.observeTimeoutSec;
    case 'release':
      return settings.observeTimeoutSec + 15;
  }
}
