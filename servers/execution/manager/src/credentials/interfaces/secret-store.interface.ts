import type {
  ManagedWriteResult,
  RotateResult,
  SecretPayload,
  SecretPayloadKind,
  StoredSecret,
} from '../credentials.types.js';

export interface ISecretStore {
  read(
    secretRef: string,
    expectedKind: SecretPayloadKind,
  ): Promise<StoredSecret>;
  createManaged?(
    credentialId: string,
    payload: SecretPayload,
  ): Promise<ManagedWriteResult>;
  // Rejects with SecretWriteConflictError when the secret was deleted or replaced concurrently.
  rotateManaged?(
    secretRef: string,
    payload: SecretPayload,
  ): Promise<RotateResult>;
  deleteManaged?(secretRef: string): Promise<void>;
  healthCheck(): Promise<boolean>;
}
