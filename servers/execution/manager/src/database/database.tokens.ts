export const EXECUTIONS_PG_POOL = Symbol('EXECUTIONS_PG_POOL');
export const CREDENTIALS_PG_POOL = Symbol('CREDENTIALS_PG_POOL');
export const PROVIDERS_PG_POOL = Symbol('PROVIDERS_PG_POOL');
export const DATABASE_HEALTH_CHECKER = Symbol('DATABASE_HEALTH_CHECKER');

export type ContextDbName = 'executions' | 'credentials' | 'providers';

export interface IDatabaseHealthChecker {
  checkAll(): Promise<Record<ContextDbName, boolean>>;
}
