const PROBLEM_RESPONSE = {
  description: 'RFC 9457 Problem Details error response',
  content: {
    'application/problem+json': {
      schema: { $ref: '#/components/schemas/ProblemDetails' },
    },
  },
};

const COMMON_AUTH_ERRORS = {
  '401': PROBLEM_RESPONSE,
  '403': PROBLEM_RESPONSE,
};

function jsonContent(schemaRef: string): Record<string, unknown> {
  return {
    content: {
      'application/json': {
        schema: { $ref: `#/components/schemas/${schemaRef}` },
      },
    },
  };
}

function jsonArrayContent(schemaRef: string): Record<string, unknown> {
  return {
    content: {
      'application/json': {
        schema: {
          type: 'array',
          items: { $ref: `#/components/schemas/${schemaRef}` },
        },
      },
    },
  };
}

function uuidParam(name = 'id'): Record<string, unknown> {
  return {
    name,
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  };
}

function errorResponses(codes: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(codes.map((code) => [code, PROBLEM_RESPONSE]));
}

export function buildExecutionPaths(): Record<string, unknown> {
  return {
    '/me/executions': {
      post: {
        summary: 'Start a digital twin execution',
        requestBody: {
          required: true,
          content: {
            'application/yaml': {
              schema: { $ref: '#/components/schemas/DtConfiguration' },
            },
            'application/json': {
              schema: { $ref: '#/components/schemas/DtConfiguration' },
            },
          },
        },
        responses: {
          '202': {
            description: 'Execution accepted and starting',
            ...jsonContent('ExecutionSummary'),
          },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      get: {
        summary: 'List caller executions',
        responses: {
          '200': {
            description: 'Execution summary list',
            ...jsonArrayContent('ExecutionSummary'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/executions': {
      get: {
        summary: 'List visible executions',
        responses: {
          '200': {
            description: 'Execution summary list',
            ...jsonArrayContent('ExecutionSummary'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/executions/{id}': {
      get: {
        summary: 'Get execution status, actions and paged output',
        parameters: [
          uuidParam('id'),
          {
            name: 'outputAfterId',
            in: 'query',
            schema: { type: 'integer', minimum: 0 },
          },
          {
            name: 'outputLimit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 5000 },
          },
        ],
        responses: {
          '200': {
            description: 'Execution details',
            ...jsonContent('ExecutionDetails'),
          },
          ...errorResponses(['400', '404']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/executions/{id}/save': {
      post: {
        summary: 'Trigger save lifecycle script on running execution',
        parameters: [uuidParam('id')],
        responses: {
          '202': {
            description: 'Save action queued',
            ...jsonContent('SaveAcceptedResponse'),
          },
          ...errorResponses(['400', '404', '409', '422', '501']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/executions/{id}/terminate': {
      post: {
        summary: 'Terminate starting or running execution',
        parameters: [uuidParam('id')],
        responses: {
          '202': {
            description: 'Termination requested',
            ...jsonContent('ExecutionDetails'),
          },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
  };
}

export function buildCredentialPaths(): Record<string, unknown> {
  return {
    '/me/credentials': {
      post: {
        summary: 'Enrol user credential',
        requestBody: {
          required: true,
          ...jsonContent('CreateCredentialRequest'),
        },
        responses: {
          '201': {
            description: 'Created',
            ...jsonContent('CredentialMetadata'),
          },
          ...errorResponses(['400', '409', '501']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      get: {
        summary: 'List caller credentials',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('CredentialMetadata'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/platform/credentials': {
      get: {
        summary: 'List platform-configured credentials (read-only metadata)',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('CredentialMetadata'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/credentials': {
      get: {
        summary: 'List all visible credentials',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('CredentialMetadata'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/credentials/{id}/secret': {
      put: {
        summary: 'Rotate user credential secret',
        parameters: [uuidParam('id')],
        requestBody: {
          required: true,
          ...jsonContent('RotateCredentialRequest'),
        },
        responses: {
          '200': {
            description: 'OK',
            ...jsonContent('CredentialMetadata'),
          },
          ...errorResponses(['400', '404', '409', '422', '501']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/credentials/{id}': {
      get: {
        summary: 'Get credential metadata',
        parameters: [uuidParam('id')],
        responses: {
          '200': {
            description: 'OK',
            ...jsonContent('CredentialMetadata'),
          },
          ...errorResponses(['400', '404']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      delete: {
        summary: 'Soft-delete and purge credential',
        parameters: [uuidParam('id')],
        responses: {
          '200': {
            description: 'OK',
            ...jsonContent('DeleteCredentialResult'),
          },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
  };
}

export function buildComputeProviderPaths(): Record<string, unknown> {
  return {
    '/me/compute-providers': {
      post: {
        summary: 'Register user compute provider',
        requestBody: {
          required: true,
          ...jsonContent('CreateComputeProviderRequest'),
        },
        responses: {
          '201': {
            description: 'Created',
            ...jsonContent('ComputeProvider'),
          },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      get: {
        summary: 'List caller compute providers',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('ComputeProvider'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/platform/compute-providers': {
      get: {
        summary: 'List platform-configured compute providers (read-only)',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('ComputeProvider'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/compute-providers': {
      get: {
        summary: 'List all visible compute providers',
        responses: {
          '200': {
            description: 'OK',
            ...jsonArrayContent('ComputeProvider'),
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    '/compute-providers/{id}': {
      get: {
        summary: 'Get compute provider',
        parameters: [uuidParam('id')],
        responses: {
          '200': {
            description: 'OK',
            ...jsonContent('ComputeProvider'),
          },
          ...errorResponses(['400', '404']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      patch: {
        summary: 'Update compute provider',
        parameters: [uuidParam('id')],
        requestBody: {
          required: true,
          ...jsonContent('UpdateComputeProviderRequest'),
        },
        responses: {
          '200': {
            description: 'OK',
            ...jsonContent('ComputeProvider'),
          },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
      delete: {
        summary: 'Delete idle compute provider',
        parameters: [uuidParam('id')],
        responses: {
          '204': { description: 'Deleted' },
          ...errorResponses(['400', '404', '409']),
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
  };
}

export function buildAllOpenApiPaths(): Record<string, unknown> {
  return {
    '/openapi.json': {
      get: {
        summary: 'Retrieve OpenAPI 3.1 contract document',
        responses: {
          '200': {
            description: 'OpenAPI 3.1 JSON specification',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: true },
              },
            },
          },
          ...COMMON_AUTH_ERRORS,
        },
      },
    },
    ...buildExecutionPaths(),
    ...buildCredentialPaths(),
    ...buildComputeProviderPaths(),
  };
}
