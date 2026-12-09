export interface IComputeProviderConfigSync {
  syncConfiguredProviders(): Promise<void>;
  disableByDeletedCredentials(
    credentialIds: readonly string[],
  ): Promise<number>;
}
