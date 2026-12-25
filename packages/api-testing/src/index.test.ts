import { prepareFixtureCollection } from './fixture-collection.js';
import type { EgressPolicy } from '@qa/discovery';
import { describe, expect, it } from 'vitest';
import {
  executeApiRequest,
  exportPostmanCollection,
  parseOpenApiSpec,
  parsePostmanCollection,
  validateReadOnlySql,
} from './index.js';

describe('@qa/api-testing unit tests', () => {
  describe('parseOpenApiSpec', () => {
    it('parses YAML OpenAPI 3.x and resolves local $ref schemas', () => {
      const yamlSpec = `
openapi: 3.0.3
info:
  title: Fixture API
  version: 1.0.0
servers:
  - url: http://127.0.0.1:13100
paths:
  /api/health:
    get:
      summary: Health check
      operationId: getHealth
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/HealthResponse'
components:
  schemas:
    HealthResponse:
      type: object
      required: [ok, service]
      properties:
        ok:
          type: boolean
        service:
          type: string
`;
      const parsed = parseOpenApiSpec(yamlSpec);
      expect(parsed.title).toBe('Fixture API');
      expect(parsed.specVersion).toBe('3.0.3');
      expect(parsed.endpoints).toHaveLength(1);
      expect(parsed.endpoints[0]).toMatchObject({
        method: 'GET',
        path: '/api/health',
        summary: 'Health check',
        operationId: 'getHealth',
      });
      expect(parsed.endpoints[0]?.responseSchema).toMatchObject({
        type: 'object',
        required: ['ok', 'service'],
      });
    });

    it('parses JSON Swagger 2.0 spec', () => {
      const swaggerJson = JSON.stringify({
        swagger: '2.0',
        info: { title: 'Legacy API', version: '2.0.0' },
        host: 'api.example.com',
        basePath: '/v1',
        paths: {
          '/items': {
            get: {
              summary: 'List items',
              responses: {
                '200': {
                  description: 'Items',
                  schema: { $ref: '#/definitions/ItemsList' },
                },
              },
            },
          },
        },
        definitions: {
          ItemsList: { type: 'object', properties: { items: { type: 'array' } } },
        },
      });
      const parsed = parseOpenApiSpec(swaggerJson);
      expect(parsed.specVersion).toBe('2.0');
      expect(parsed.servers).toEqual(['https://api.example.com/v1']);
      expect(parsed.endpoints[0]?.responseSchema).toMatchObject({ type: 'object' });
    });

    it('rejects external http://, https://, and file:// $ref for SSRF protection', () => {
      const withHttpRef = JSON.stringify({
        openapi: '3.0.0',
        info: { title: 'Evil', version: '1.0.0' },
        paths: {
          '/x': {
            get: {
              responses: {
                '200': {
                  content: {
                    'application/json': {
                      schema: { $ref: 'http://169.254.169.254/latest/meta-data/' },
                    },
                  },
                },
              },
            },
          },
        },
      });
      expect(() => parseOpenApiSpec(withHttpRef)).toThrow(/SSRF protection/i);

      const withHttpsRef = withHttpRef.replace(
        'http://169.254.169.254/latest/meta-data/',
        'https://evil.example.com/schema.json',
      );
      expect(() => parseOpenApiSpec(withHttpsRef)).toThrow(/SSRF protection/i);

      const withFileRef = withHttpRef.replace(
        'http://169.254.169.254/latest/meta-data/',
        'file:///etc/passwd',
      );
      expect(() => parseOpenApiSpec(withFileRef)).toThrow(/SSRF protection/i);
    });
  });

  describe('Postman collection import & export', () => {
    it('imports Postman v2.1 collection and redacts secret headers, query tokens, and bearer bodies', () => {
      const rawCollection = JSON.stringify({
        info: {
          name: 'Sample Collection',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [
          {
            name: 'Auth Folder',
            item: [
              {
                name: 'Get Secret',
                request: {
                  method: 'GET',
                  header: [
                    { key: 'Authorization', value: 'Bearer my-secret-jwt' },
                    { key: 'X-API-Key', value: 'sk-live-12345' },
                    { key: 'Accept', value: 'application/json' },
                  ],
                  url: {
                    raw: 'https://example.com/api/data?token=abc123&page=1',
                    query: [
                      { key: 'token', value: 'abc123' },
                      { key: 'page', value: '1' },
                    ],
                  },
                },
              },
            ],
          },
        ],
      });

      const parsed = parsePostmanCollection(rawCollection);
      expect(parsed.name).toBe('Sample Collection');
      expect(parsed.requests).toHaveLength(1);
      const req = parsed.requests[0]!;
      expect(req.name).toBe('Auth Folder / Get Secret');
      expect(req.headers.Authorization).toBe('[REDACTED]');
      expect(req.headers['X-API-Key']).toBe('[REDACTED]');
      expect(req.headers.Accept).toBe('application/json');
      expect(req.url).toContain('token=%5BREDACTED%5D');
      expect(req.queryParams.token).toBe('[REDACTED]');
      expect(req.queryParams.page).toBe('1');
    });

    it('exports Postman v2.1 collection with secret headers and tokens redacted', () => {
      const exported = exportPostmanCollection('Exported Suite', [
        {
          name: 'Health',
          method: 'POST',
          url: 'https://example.com/api/echo?api_key=secret999',
          headers: {
            Authorization: 'Bearer top-secret-token',
            'X-Custom': 'ok',
          },
          body: { note: 'Bearer another-secret-token' },
        },
      ]);

      expect(exported.info.name).toBe('Exported Suite');
      expect(exported.info.schema).toContain('v2.1.0');
      const item = exported.item[0]!;
      const authHeader = item.request.header.find((h) => h.key === 'Authorization');
      expect(authHeader?.value).toBe('[REDACTED]');
      expect(item.request.url.raw).toContain('api_key=%5BREDACTED%5D');
      expect(item.request.body?.raw).toContain('Bearer [REDACTED]');
      expect(item.request.body?.raw).not.toContain('another-secret-token');
    });
  });

  describe('executeApiRequest and fixture collection guards', () => {
    const strictPolicy: EgressPolicy = {
      allowedOrigins: ['https://example.com'],
      allowPrivateTargets: false,
    };

    it('blocks POST/PUT/PATCH/DELETE unless allowStateChange === true', async () => {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const res = await executeApiRequest({
          method,
          url: 'https://example.com/api/echo',
          egressPolicy: strictPolicy,
        });
        expect(res.status).toBe('blocked');
        expect(res.errorMessage).toMatch(/allowStateChange/i);
      }
    });

    it('blocks metadata access and disallowed loopback collection targets before dispatch', async () => {
      const res = await executeApiRequest({
        method: 'GET',
        url: 'http://169.254.169.254/latest/meta-data/',
        egressPolicy: {
          allowedOrigins: ['http://169.254.169.254'],
          allowPrivateTargets: false,
        },
      });
      expect(res.status).toBe('blocked');
      expect(res.errorMessage).toMatch(/SSRF/i);

      const plan = await prepareFixtureCollection({
        baseUrl: 'http://127.0.0.1:8080',
        egressPolicy: {
          allowedOrigins: ['http://127.0.0.1:8080'],
          allowPrivateTargets: false,
        },
        collection: {
          info: {
            name: 'SSRF Test',
            schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
          },
          item: [
            {
              name: 'Metadata',
              request: {
                method: 'GET',
                url: 'http://127.0.0.1:8080/admin',
              },
            },
          ],
        },
      });
      expect(plan.status).toBe('blocked');
      expect(plan).toMatchObject({ errorMessage: expect.stringMatching(/SSRF/i) });
    });
  });

  describe('validateReadOnlySql', () => {
    it('accepts valid SELECT and WITH queries', () => {
      expect(validateReadOnlySql('SELECT id, name FROM organizations LIMIT 10').ok).toBe(true);
      expect(
        validateReadOnlySql(
          "WITH active AS (SELECT id FROM projects WHERE name = 'delete;test') SELECT * FROM active;",
        ).ok,
      ).toBe(true);
    });

    it('rejects multi-statements, comments hiding writes, and forbidden keywords', () => {
      expect(validateReadOnlySql('SELECT 1; SELECT 2').ok).toBe(false);
      expect(validateReadOnlySql('SELECT 1; DROP TABLE users').ok).toBe(false);
      expect(validateReadOnlySql('SELECT 1 /* INSERT INTO users VALUES (1) */').ok).toBe(false);
      expect(validateReadOnlySql('SELECT 1 -- DELETE FROM users').ok).toBe(false);

      const forbiddenQueries = [
        'INSERT INTO users VALUES (1)',
        'UPDATE users SET name = \'x\'',
        'DELETE FROM users',
        'DROP TABLE users',
        'ALTER TABLE users ADD COLUMN x TEXT',
        'TRUNCATE TABLE users',
        'CREATE TABLE evil (id INT)',
        'GRANT ALL ON users TO public',
        'REVOKE ALL ON users FROM public',
        "COPY users TO '/tmp/out.csv'",
        'CALL my_proc()',
        'DO $$ BEGIN END $$',
        'SELECT pg_sleep(10)',
        'SELECT * INTO new_tbl FROM users',
      ];

      for (const q of forbiddenQueries) {
        const res = validateReadOnlySql(q);
        expect(res.ok, `Expected rejection for: ${q}`).toBe(false);
      }
    });
  });
});
