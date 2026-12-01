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
  rotateManaged?(
    secretRef: string,
    payload: SecretPayload,
  ): Promise<RotateResult>;
  deleteManaged?(secretRef: string): Promise<void>;
  healthCheck(): Promise<boolean>;
}
