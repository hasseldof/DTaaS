import type {
  AuthzDecision,
  CallerIdentity,
  CredentialResourceMeta,
  OwnedResourceMeta,
  ReadScopeFilter,
} from '../auth.types.js';

export interface IAuthorizationPolicy {
  canViewExecution(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision;
  canMutateExecution(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision;
  readableExecutionFilter(caller: CallerIdentity): ReadScopeFilter;

  canViewCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
  ): AuthzDecision;
  canMutateCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
  ): AuthzDecision;
  canBindCredential(
    caller: CallerIdentity,
    meta: CredentialResourceMeta,
    domain: string,
  ): AuthzDecision;
  readableCredentialFilter(caller: CallerIdentity): ReadScopeFilter;

  canViewComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision;
  canMutateComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision;
  canUseComputeProvider(
    caller: CallerIdentity,
    meta: OwnedResourceMeta,
  ): AuthzDecision;
  readableComputeProviderFilter(caller: CallerIdentity): ReadScopeFilter;
}
