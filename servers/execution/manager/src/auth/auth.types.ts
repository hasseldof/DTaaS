export type OwnerType = 'user' | 'platform';

export interface CallerIdentity {
  readonly sub: string;
}

export interface OwnedResourceMeta {
  readonly ownerType: OwnerType;
  readonly ownerId: string | null;
}

export interface CredentialResourceMeta extends OwnedResourceMeta {
  readonly domain: string;
}

export type AuthzDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'not_found' | 'forbidden' };

export interface ReadScopeFilter {
  readonly userId: string;
  readonly includePlatform: boolean;
}
