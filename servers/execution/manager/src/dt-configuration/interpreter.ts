import { loadAll } from 'js-yaml';
import {
  type ConfigurationIssue,
  ConfigurationValidationError,
} from './errors.js';
import type {
  IDtConfigurationInterpreter,
  IDtPartSchemaParser,
} from './interfaces/dt-configuration-interpreter.interface.js';
import type {
  DtManifest,
  ExternalService,
  InfrastructureSpec,
  NormalizedAsset,
  NormalizedDtConfig,
  PhysicalTwin,
} from './model.js';
import { createDefaultV1Alpha1Parsers } from './schemas/v1alpha1.parsers.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeDocuments(
  rawInput: string | readonly unknown[],
): readonly Record<string, unknown>[] {
  if (typeof rawInput === 'string') {
    let loaded: unknown[];
    try {
      loaded = loadAll(rawInput);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Malformed YAML stream';
      throw new ConfigurationValidationError(message, [
        { path: '', code: 'malformed_yaml', message },
      ]);
    }
    const nonEmpty = loaded.filter((doc) => doc !== null && doc !== undefined);
    if (nonEmpty.length === 0) {
      throw new ConfigurationValidationError(
        'DT configuration stream must contain at least one YAML document',
        [
          {
            path: '',
            code: 'empty_stream',
            message:
              'DT configuration stream must contain at least one YAML document',
          },
        ],
      );
    }
    const issues: ConfigurationIssue[] = [];
    const docs: Record<string, unknown>[] = [];
    nonEmpty.forEach((doc, index) => {
      if (!isPlainObject(doc)) {
        issues.push({
          path: `documents[${index}]`,
          code: 'invalid_document',
          message: 'Each YAML document must be a mapping object',
        });
      } else {
        docs.push(doc);
      }
    });
    if (issues.length > 0) {
      throw new ConfigurationValidationError(
        'One or more YAML documents are not mapping objects',
        issues,
      );
    }
    return docs;
  }

  if (!Array.isArray(rawInput) || rawInput.length === 0) {
    throw new ConfigurationValidationError(
      'DT configuration JSON body must be a non-empty array of part documents',
      [
        {
          path: '',
          code: 'invalid_root',
          message:
            'DT configuration JSON body must be a non-empty array of part documents',
        },
      ],
    );
  }

  const issues: ConfigurationIssue[] = [];
  const docs: Record<string, unknown>[] = [];
  rawInput.forEach((doc, index) => {
    if (!isPlainObject(doc)) {
      issues.push({
        path: `documents[${index}]`,
        code: 'invalid_document',
        message: 'Each document element must be a JSON object',
      });
    } else {
      docs.push({ ...doc });
    }
  });
  if (issues.length > 0) {
    throw new ConfigurationValidationError(
      'One or more JSON array elements are not objects',
      issues,
    );
  }
  return docs;
}

export default class DtConfigurationInterpreter implements IDtConfigurationInterpreter {
  private readonly partParsers = new Map<string, IDtPartSchemaParser>();

  constructor(
    parsers: readonly IDtPartSchemaParser[] = createDefaultV1Alpha1Parsers(),
  ) {
    for (const parser of parsers) {
      this.partParsers.set(parser.schema, parser);
    }
  }

  interpret(rawInput: string | readonly unknown[]): NormalizedDtConfig {
    const docs = decodeDocuments(rawInput);
    const issues: ConfigurationIssue[] = [];

    let manifest: DtManifest | undefined;
    let infrastructure: InfrastructureSpec | undefined;
    const assets: NormalizedAsset[] = [];
    const assetNames = new Set<string>();
    const externalServices: ExternalService[] = [];
    const externalServiceNames = new Set<string>();
    const physicalTwins: Array<{
      readonly docIndex: number;
      readonly value: PhysicalTwin;
    }> = [];
    const physicalTwinNames = new Set<string>();

    docs.forEach((doc, docIndex) => {
      const schemaUri = doc.schema;
      if (typeof schemaUri !== 'string' || !this.partParsers.has(schemaUri)) {
        issues.push({
          path: `documents[${docIndex}].schema`,
          code: 'unsupported_schema',
          message: `Unsupported or missing schema "${String(schemaUri ?? '')}"; supported schemas: ${[...this.partParsers.keys()].join(', ')}`,
        });
        return;
      }

      const parser = this.partParsers.get(schemaUri)!;
      try {
        const normalized = parser.parse(doc, docIndex);
        switch (normalized.part) {
          case 'manifest':
            if (manifest !== undefined) {
              issues.push({
                path: `documents[${docIndex}]`,
                code: 'duplicate_singleton',
                message: 'At most one manifest document may be submitted',
              });
            } else {
              manifest = normalized.value;
            }
            break;
          case 'infrastructure':
            if (infrastructure !== undefined) {
              issues.push({
                path: `documents[${docIndex}]`,
                code: 'duplicate_singleton',
                message: 'At most one infrastructure document may be submitted',
              });
            } else {
              infrastructure = normalized.value;
            }
            break;
          case 'asset':
            if (assetNames.has(normalized.value.name)) {
              issues.push({
                path: `documents[${docIndex}].name`,
                code: 'duplicate_name',
                message: `Duplicate asset name "${normalized.value.name}"`,
              });
            } else {
              assetNames.add(normalized.value.name);
              assets.push(normalized.value);
            }
            break;
          case 'external-service':
            if (externalServiceNames.has(normalized.value.name)) {
              issues.push({
                path: `documents[${docIndex}].name`,
                code: 'duplicate_name',
                message: `Duplicate external-service name "${normalized.value.name}"`,
              });
            } else {
              externalServiceNames.add(normalized.value.name);
              externalServices.push(normalized.value);
            }
            break;
          case 'physical-twin':
            if (physicalTwinNames.has(normalized.value.name)) {
              issues.push({
                path: `documents[${docIndex}].name`,
                code: 'duplicate_name',
                message: `Duplicate physical-twin name "${normalized.value.name}"`,
              });
            } else {
              physicalTwinNames.add(normalized.value.name);
              physicalTwins.push({ docIndex, value: normalized.value });
            }
            break;
        }
      } catch (error: unknown) {
        if (error instanceof ConfigurationValidationError) {
          issues.push(...error.issues);
        } else {
          throw error;
        }
      }
    });

    if (manifest === undefined) {
      issues.push({
        path: '',
        code: 'missing_singleton',
        message: 'A manifest document is required',
      });
    }
    if (infrastructure === undefined) {
      issues.push({
        path: '',
        code: 'missing_singleton',
        message: 'An infrastructure document is required',
      });
    }

    // Version-safe cross-part validation on canonical normalized records
    for (const pt of physicalTwins) {
      pt.value.connections?.forEach((conn, connIndex) => {
        if ('via' in conn && !externalServiceNames.has(conn.via)) {
          issues.push({
            path: `documents[${pt.docIndex}].connections.${connIndex}.via`,
            code: 'unresolved_external_service',
            message: `Referenced external-service "${conn.via}" was not declared in this DT configuration`,
          });
        }
      });
    }

    if (issues.length > 0 || !manifest || !infrastructure) {
      throw new ConfigurationValidationError(
        `DT configuration validation failed with ${issues.length} issue(s)`,
        issues,
      );
    }

    return {
      manifest,
      assets,
      infrastructure,
      externalServices,
      physicalTwins: physicalTwins.map((pt) => pt.value),
      rawDocuments: docs,
    };
  }

  inputJsonSchema(): Record<string, unknown> {
    const schemas = [...this.partParsers.values()].map((parser) =>
      parser.jsonSchema(),
    );
    return {
      type: 'array',
      minItems: 2,
      items: {
        oneOf: schemas,
        discriminator: { propertyName: 'schema' },
      },
    };
  }
}
