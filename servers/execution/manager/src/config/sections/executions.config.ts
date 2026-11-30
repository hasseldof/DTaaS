import { z } from 'zod';
import type { SectionEnvMap } from '../config.parsers.js';

export const executionsConfigSchema = z
  .object({
    startDeadlineSec: z.coerce.number().int().min(10).default(600),
    observeIntervalSec: z.coerce.number().int().min(1).default(5),
    observeTimeoutSec: z.coerce.number().int().min(1).default(15),
    abortGraceSec: z.coerce.number().int().min(1).default(30),
    tickerIntervalMs: z.coerce.number().int().min(100).default(2000),
    dockerDefaultStopTimeoutSec: z.coerce.number().int().min(1).default(15),
    actionHeartbeatSec: z.coerce.number().int().min(10).default(15),
    gitlabClockSkewSec: z.coerce.number().int().min(0).default(60),
  })
  .strict();

export type ExecutionsSettings = Readonly<
  z.infer<typeof executionsConfigSchema>
>;

export const EXECUTIONS_ENV: SectionEnvMap<ExecutionsSettings> = {
  startDeadlineSec: 'EXECUTION_MANAGER_EXECUTIONS_START_DEADLINE_SEC',
  observeIntervalSec: 'EXECUTION_MANAGER_EXECUTIONS_OBSERVE_INTERVAL_SEC',
  observeTimeoutSec: 'EXECUTION_MANAGER_EXECUTIONS_OBSERVE_TIMEOUT_SEC',
  abortGraceSec: 'EXECUTION_MANAGER_EXECUTIONS_ABORT_GRACE_SEC',
  tickerIntervalMs: 'EXECUTION_MANAGER_EXECUTIONS_TICKER_INTERVAL_MS',
  dockerDefaultStopTimeoutSec:
    'EXECUTION_MANAGER_EXECUTIONS_DOCKER_STOP_TIMEOUT_SEC',
  actionHeartbeatSec: 'EXECUTION_MANAGER_EXECUTIONS_ACTION_HEARTBEAT_SEC',
  gitlabClockSkewSec: 'EXECUTION_MANAGER_EXECUTIONS_GITLAB_CLOCK_SKEW_SEC',
};
