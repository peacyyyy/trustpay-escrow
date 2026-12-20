import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { apiRouters, app } from '../app.js';
import {
  extractExpressRoutes,
  generateOpenApiSpec,
  renderApiDocsHtml,
  zodToOpenApiSchema,
} from '../docs/openapi.js';
import {
  createDisputeSchema,
  presignedUploadSchema,
  projectSchema,
  proposalSchema,
  reviewSchema,
} from '../shared/utils/validators.js';

describe('OpenAPI 3.1 Specification & Express Route Contract Tests (#482)', () => {
  it('serves a valid OpenAPI 3.1.0 specification at GET /api/openapi.json', async () => {
    const res = await request(app).get('/api/openapi.json');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/i);

    const spec = res.body;
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.jsonSchemaDialect).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(spec.info).toMatchObject({
      title: 'TrustPay Escrow API',
      version: expect.any(String),
    });

    // SEP-0010 security schemes
    expect(spec.components.securitySchemes).toMatchObject({
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'token',
      },
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
      sseTicketAuth: {
        type: 'apiKey',
        in: 'query',
        name: 'ticket',
      },
    });
  });

  it('derives request body schemas directly from shared Zod validators', () => {
    const spec = generateOpenApiSpec();

    expect(spec.components.schemas.CreateProjectRequest).toEqual(zodToOpenApiSchema(projectSchema));
    expect(spec.components.schemas.CreateProposalRequest).toEqual(zodToOpenApiSchema(proposalSchema));
    expect(spec.components.schemas.PresignedUploadRequest).toEqual(
      zodToOpenApiSchema(presignedUploadSchema)
    );
    expect(spec.components.schemas.CreateReviewRequest).toEqual(zodToOpenApiSchema(reviewSchema));
    expect(spec.components.schemas.CreateDisputeRequest).toEqual(
      zodToOpenApiSchema(createDisputeSchema)
    );

    // Ensure top-level $schema keys are stripped from embedded component schemas
    for (const schemaObj of Object.values(spec.components.schemas)) {
      expect(schemaObj).not.toHaveProperty('$schema');
      expect(Boolean(schemaObj.type || schemaObj.anyOf || schemaObj.oneOf)).toBe(true);
    }

    // Verify expected required fields derived from Zod definitions
    const createProject = spec.components.schemas.CreateProjectRequest as Record<string, any>;
    expect(createProject.properties).toHaveProperty('title');
    expect(createProject.properties).toHaveProperty('budget');
    expect(createProject.properties).toHaveProperty('category');
    expect(createProject.required).toEqual(expect.arrayContaining(['title', 'category', 'budget']));
  });

  it('documents every mounted Express route and HTTP method in paths', async () => {
    const res = await request(app).get('/api/openapi.json');
    expect(res.status).toBe(200);
    const spec = res.body;

    const mountedRoutes = apiRouters.flatMap(([prefix, router]) =>
      extractExpressRoutes(router, prefix),
    );
    expect(mountedRoutes.length).toBeGreaterThanOrEqual(30);

    const missingRoutes: string[] = [];
    for (const route of mountedRoutes) {
      const pathItem = spec.paths[route.path];
      if (!pathItem || !pathItem[route.method]) {
        missingRoutes.push(`${route.method.toUpperCase()} ${route.path}`);
      }
    }

    expect(missingRoutes).toEqual([]);
  });

  it('validates that all $ref targets in paths resolve to components.schemas', () => {
    const spec = generateOpenApiSpec();
    const schemaNames = new Set(Object.keys(spec.components.schemas));

    const refs: string[] = [];
    const collectRefs = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(collectRefs);
        return;
      }
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === '$ref' && typeof value === 'string') {
          refs.push(value);
        } else {
          collectRefs(value);
        }
      }
    };

    collectRefs(spec.paths);
    expect(refs.length).toBeGreaterThan(0);

    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\//);
      const name = ref.replace('#/components/schemas/', '');
      expect(schemaNames.has(name)).toBe(true);
    }
  });

  it('serves the interactive API docs viewer at GET /api/docs in non-production environments', async () => {
    const res = await request(app).get('/api/docs');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/i);
    expect(res.text).toContain('/api/openapi.json');
    expect(res.text).toContain('@scalar/api-reference');
    expect(renderApiDocsHtml()).toContain('TrustPay Escrow API Reference');
  });
});
