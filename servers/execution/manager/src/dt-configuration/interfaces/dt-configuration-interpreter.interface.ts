import type {
  DtConfigPartKind,
  DtManifest,
  ExternalService,
  InfrastructureSpec,
  NormalizedAsset,
  NormalizedDtConfig,
  PhysicalTwin,
} from '../model.js';

export const DT_CONFIGURATION_INTERPRETER = Symbol(
  'DT_CONFIGURATION_INTERPRETER',
);

export type NormalizedPart =
  | { readonly part: 'manifest'; readonly value: DtManifest }
  | { readonly part: 'asset'; readonly value: NormalizedAsset }
  | { readonly part: 'infrastructure'; readonly value: InfrastructureSpec }
  | { readonly part: 'external-service'; readonly value: ExternalService }
  | { readonly part: 'physical-twin'; readonly value: PhysicalTwin };

export interface IDtPartSchemaParser {
  readonly schema: string;
  readonly part: DtConfigPartKind;
  parse(
    doc: Readonly<Record<string, unknown>>,
    docIndex: number,
  ): NormalizedPart;
  jsonSchema(): Record<string, unknown>;
}

export interface IDtConfigurationInterpreter {
  interpret(rawInput: string | readonly unknown[]): NormalizedDtConfig;
  inputJsonSchema(): Record<string, unknown>;
}
