import type { NormalizedDtConfig } from '../model.js';

export const DT_CONFIGURATION_INTERPRETER = Symbol(
  'DT_CONFIGURATION_INTERPRETER',
);

export interface IDtConfigSchemaParser {
  readonly schemaVersion: string;
  parse(decoded: Readonly<Record<string, unknown>>): NormalizedDtConfig;
  jsonSchema(): Record<string, unknown>;
}

export interface IDtConfigurationInterpreter {
  interpret(
    rawDocument: string | Readonly<Record<string, unknown>>,
  ): NormalizedDtConfig;
  inputJsonSchema(): Record<string, unknown>;
}
