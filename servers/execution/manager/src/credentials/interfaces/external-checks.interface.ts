export interface IComputeProviderCredentialCheck {
  isCredentialReferenced(credentialMetadataId: string): Promise<boolean>;
}

export interface IExecutionExistenceCheck {
  exists(executionId: string): Promise<boolean>;
}
