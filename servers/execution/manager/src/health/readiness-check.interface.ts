export const READINESS_CHECKS = Symbol('READINESS_CHECKS');

export interface IReadinessCheck {
  readonly name: string;
  check(): Promise<boolean>;
}
