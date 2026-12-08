import { z } from 'zod';
import {
  createCredentialDtoSchema,
  rotateCredentialDtoSchema,
} from '../credentials/index.js';
import type { IDtConfigurationInterpreter } from '../dt-configuration/index.js';
import {
  createComputeProviderDtoSchema,
  updateComputeProviderDtoSchema,
} from '../provider-registry/index.js';
import { buildAllOpenApiPaths } from './openapi.paths.js';

function stripMetaSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...schema };
  delete copy.$schema;
  return copy;
}

function toComponentInputSchema(schema: z.ZodType): Record<string, unknown> {
  return stripMetaSchema(
    z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>,
  );
}

function buildResponseSchemas(): Record<string, unknown> {
  const executionSummary = {
    type: 'object',
    required: [
      'id',
      'dtId',
      'dtVersion',
      'status',
      'computeProviderId',
      'computeProviderKind',
      'releaseState',
      'reachability',
      'outcome',
      'createdAt',
      'startedRunningAt',
      'updatedAt',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      dtId: { type: 'string' },
      dtVersion: { type: ['string', 'null'] },
      status: {
        type: 'string',
        enum: [
          'starting',
          'running',
          'terminating',
          'completed',
          'failed',
          'terminated',
        ],
      },
      computeProviderId: { type: 'string', format: 'uuid' },
      computeProviderKind: { type: 'string', enum: ['docker', 'gitlab'] },
      releaseState: {
        type: 'string',
        enum: ['not_needed', 'pending', 'released', 'abandoned'],
      },
      reachability: { $ref: '#/components/schemas/ExecutionReachability' },
      outcome: {
        oneOf: [
          { type: 'null' },
          {
            type: 'object',
            required: ['reason', 'detail', 'exitCode', 'at'],
            properties: {
              reason: { type: 'string' },
              detail: { type: ['string', 'null'] },
              exitCode: { type: ['integer', 'null'] },
              at: { type: 'string', format: 'date-time' },
            },
          },
        ],
      },
      createdAt: { type: 'string', format: 'date-time' },
      startedRunningAt: { type: ['string', 'null'] },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  };

  return {
    ProblemDetails: {
      type: 'object',
      required: ['type', 'title', 'status', 'detail'],
      properties: {
        type: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'integer' },
        detail: { type: 'string' },
        instance: { type: 'string' },
        issues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              code: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
      },
    },
    ExecutionReachability: {
      type: 'object',
      required: [
        'isReachable',
        'lastObservedAt',
        'unreachableSince',
        'lastAttemptAt',
      ],
      properties: {
        isReachable: { type: 'boolean' },
        lastObservedAt: { type: ['string', 'null'] },
        unreachableSince: { type: ['string', 'null'] },
        lastAttemptAt: { type: ['string', 'null'] },
      },
    },
    ExecutionAction: {
      type: 'object',
      required: [
        'id',
        'kind',
        'status',
        'exitCode',
        'failureReason',
        'failureDetail',
        'createdAt',
        'startedAt',
        'finishedAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        kind: {
          type: 'string',
          enum: ['provision', 'save', 'terminate', 'stop', 'release'],
        },
        status: {
          type: 'string',
          enum: [
            'pending',
            'running',
            'succeeded',
            'failed',
            'unreachable',
            'aborted',
            'timed_out',
            'interrupted',
          ],
        },
        exitCode: { type: ['integer', 'null'] },
        failureReason: { type: ['string', 'null'] },
        failureDetail: { type: ['string', 'null'] },
        createdAt: { type: 'string', format: 'date-time' },
        startedAt: { type: ['string', 'null'] },
        finishedAt: { type: ['string', 'null'] },
      },
    },
    ExecutionOutputItem: {
      type: 'object',
      required: ['id', 'executionId', 'source', 'content', 'observedAt'],
      properties: {
        id: { type: 'integer' },
        executionId: { type: 'string', format: 'uuid' },
        executionActionId: { type: ['string', 'null'] },
        source: { type: 'string' },
        content: { type: 'string' },
        observedAt: { type: 'string', format: 'date-time' },
      },
    },
    ExecutionSummary: executionSummary,
    ExecutionDetails: {
      allOf: [
        { $ref: '#/components/schemas/ExecutionSummary' },
        {
          type: 'object',
          required: ['actions', 'output', 'nextOutputAfterId'],
          properties: {
            actions: {
              type: 'array',
              items: { $ref: '#/components/schemas/ExecutionAction' },
            },
            output: {
              type: 'array',
              items: { $ref: '#/components/schemas/ExecutionOutputItem' },
            },
            nextOutputAfterId: { type: ['integer', 'null'] },
          },
        },
      ],
    },
    SaveAcceptedResponse: {
      type: 'object',
      required: ['actionId', 'executionId'],
      properties: {
        actionId: { type: 'string', format: 'uuid' },
        executionId: { type: 'string', format: 'uuid' },
      },
    },
    CredentialMetadata: {
      type: 'object',
      required: [
        'id',
        'name',
        'ownerType',
        'ownerId',
        'domain',
        'payloadKind',
        'host',
        'secretVersion',
        'managedBy',
        'createdAt',
        'rotatedAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        ownerType: { type: 'string', enum: ['user', 'platform'] },
        ownerId: { type: ['string', 'null'] },
        domain: { type: 'string' },
        payloadKind: {
          type: 'string',
          enum: ['token', 'basic', 'key_pair', 'tls_client_cert'],
        },
        host: { type: ['string', 'null'] },
        secretVersion: { type: ['integer', 'null'] },
        managedBy: { type: 'string', enum: ['api', 'config'] },
        createdAt: { type: 'string', format: 'date-time' },
        rotatedAt: { type: ['string', 'null'] },
      },
    },
    DeleteCredentialResult: {
      type: 'object',
      required: ['id', 'deletedAt', 'purgeState'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        deletedAt: { type: 'string', format: 'date-time' },
        purgeState: { type: 'string', enum: ['queued'] },
      },
    },
    ComputeProvider: {
      type: 'object',
      required: [
        'id',
        'name',
        'displayName',
        'ownerType',
        'ownerId',
        'providerKind',
        'os',
        'arch',
        'isContinuousSupported',
        'maxJobDurationSec',
        'priority',
        'capabilities',
        'config',
        'credentialMetadataId',
        'managedBy',
        'status',
        'deletingAt',
        'createdAt',
        'updatedAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        displayName: { type: 'string' },
        ownerType: { type: 'string', enum: ['user', 'platform'] },
        ownerId: { type: ['string', 'null'] },
        providerKind: { type: 'string', enum: ['docker', 'gitlab'] },
        os: { type: 'string' },
        arch: { type: 'string' },
        isContinuousSupported: { type: 'boolean' },
        maxJobDurationSec: { type: 'integer' },
        priority: { type: 'integer' },
        capabilities: { type: 'object', additionalProperties: true },
        config: { type: 'object', additionalProperties: true },
        credentialMetadataId: { type: ['string', 'null'] },
        managedBy: { type: 'string', enum: ['api', 'config'] },
        status: { type: 'string', enum: ['ready', 'disabled'] },
        deletingAt: { type: ['string', 'null'] },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
  };
}

export function buildOpenApiDocument(
  interpreter: IDtConfigurationInterpreter,
  routePrefix: string,
): Record<string, unknown> {
  const dtSchema = stripMetaSchema(interpreter.inputJsonSchema());
  const basePath = routePrefix ? `/${routePrefix}` : '';

  return {
    openapi: '3.1.0',
    info: {
      title: 'DTaaS Execution Manager API',
      version: '0.1.0',
      description:
        'Distributed execution orchestrator, credential registry and compute-provider placement API.',
    },
    servers: [{ url: basePath || '/' }],
    security: [{ BearerAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        DtConfiguration: dtSchema,
        CreateCredentialRequest: toComponentInputSchema(
          createCredentialDtoSchema,
        ),
        RotateCredentialRequest: toComponentInputSchema(
          rotateCredentialDtoSchema,
        ),
        CreateComputeProviderRequest: toComponentInputSchema(
          createComputeProviderDtoSchema,
        ),
        UpdateComputeProviderRequest: toComponentInputSchema(
          updateComputeProviderDtoSchema,
        ),
        ...buildResponseSchemas(),
      },
    },
    paths: buildAllOpenApiPaths(),
  };
}
