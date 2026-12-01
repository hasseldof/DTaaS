export interface ConfigurationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export class ConfigurationValidationError extends Error {
  readonly issues: readonly ConfigurationIssue[];

  constructor(message: string, issues: readonly ConfigurationIssue[]) {
    super(message);
    this.name = 'ConfigurationValidationError';
    this.issues = issues;
  }
}
