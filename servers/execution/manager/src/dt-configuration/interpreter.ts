import { loadAll } from 'js-yaml';
import { ConfigurationValidationError } from './errors.js';
import type {
  IDtConfigSchemaParser,
  IDtConfigurationInterpreter,
} from './interfaces/dt-configuration-interpreter.interface.js';
import type { NormalizedDtConfig } from './model.js';
import AlphaDtConfigParser from './schemas/alpha-0.1.parser.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeInput(
  rawDocument: string | Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (typeof rawDocument !== 'string') {
    if (!isPlainObject(rawDocument)) {
      throw new ConfigurationValidationError(
        'DT configuration root must be a YAML or JSON object',
        [
          {
            path: '',
            code: 'invalid_root',
            message: 'DT configuration root must be a YAML or JSON object',
          },
        ],
      );
    }
    return { ...rawDocument };
  }

  let docs: unknown[];
  try {
    docs = loadAll(rawDocument);
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Malformed YAML document';
    throw new ConfigurationValidationError(message, [
      { path: '', code: 'malformed_yaml', message },
    ]);
  }

  if (docs.length !== 1 || !isPlainObject(docs[0])) {
    throw new ConfigurationValidationError(
      'DT configuration must be a single YAML object document',
      [
        {
          path: '',
          code: 'invalid_document_count',
          message:
            docs.length > 1
              ? 'Multi-document YAML streams are not permitted'
              : 'DT configuration must be a non-empty YAML mapping',
        },
      ],
    );
  }
  return docs[0];
}

export default class DtConfigurationInterpreter implements IDtConfigurationInterpreter {
  private readonly parsers = new Map<string, IDtConfigSchemaParser>();

  constructor(
    parsers: readonly IDtConfigSchemaParser[] = [new AlphaDtConfigParser()],
  ) {
    for (const parser of parsers) {
      this.parsers.set(parser.schemaVersion, parser);
    }
  }

  interpret(
    rawDocument: string | Readonly<Record<string, unknown>>,
  ): NormalizedDtConfig {
    const decoded = decodeInput(rawDocument);
    const version = decoded.schemaVersion;
    if (typeof version !== 'string' || !this.parsers.has(version)) {
      throw new ConfigurationValidationError(
        `Unsupported or missing schemaVersion "${String(version ?? '')}"`,
        [
          {
            path: 'schemaVersion',
            code: 'unsupported_schema_version',
            message: `Unsupported schemaVersion; supported versions: ${[...this.parsers.keys()].join(', ')}`,
          },
        ],
      );
    }
    return this.parsers.get(version)!.parse(decoded);
  }

  inputJsonSchema(): Record<string, unknown> {
    const schemas = [...this.parsers.values()].map((parser) =>
      parser.jsonSchema(),
    );
    if (schemas.length === 1) {
      return schemas[0];
    }
    return { oneOf: schemas };
  }
}
