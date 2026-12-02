export interface IExecutionProviderReferenceCheck {
  hasActiveOrUnsettledExecutions(providerId: string): Promise<boolean>;
}
