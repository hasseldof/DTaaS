export interface ICredentialConfigSync {
  syncConfiguredCredentials(): Promise<readonly string[]>;
}
