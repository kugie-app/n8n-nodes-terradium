import type { INodeTypes } from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { TerradiumApi } from '../credentials/TerradiumApi.credentials';
import { buildListToolsRequest } from '../nodes/shared/api';
import { TerradiumApiError } from '../nodes/shared/errors';
import { listTools } from '../nodes/shared/transport';
import { API_KEY, BASE_URL, mockHttp } from './helpers';

const workflow = new Workflow({
	nodes: [],
	connections: {},
	active: false,
	nodeTypes: {} as INodeTypes,
});

/**
 * Resolves an n8n "={{ ... }}" credential expression with n8n's own expression engine, the way n8n
 * passes $credentials to a credential's authenticate and test request.
 */
function evaluate(expression: string, credentials: Record<string, string>): string {
	return String(
		workflow.expression.getParameterValue(expression, null, 0, 0, '', [], 'internal', {
			$credentials: credentials,
		}),
	);
}

describe('TerradiumApi credential', () => {
	const cred = new TerradiumApi();

	it('stores the key as a password field and defaults the base URL', () => {
		const apiKey = cred.properties.find((p) => p.name === 'apiKey');
		const baseUrl = cred.properties.find((p) => p.name === 'baseUrl');
		expect(apiKey?.typeOptions?.password).toBe(true);
		expect(apiKey?.required).toBe(true);
		expect(baseUrl?.default).toBe('https://api.terradium.io');
	});

	it('sends the key as a Bearer token', () => {
		const header = (cred.authenticate as { properties: { headers: Record<string, string> } })
			.properties.headers.Authorization;
		expect(evaluate(header, { apiKey: API_KEY })).toBe(`Bearer ${API_KEY}`);
	});

	it('tests the key with GET /api/v1/agent/tools on the configured base URL', () => {
		const req = cred.test.request;
		expect(req.method).toBe('GET');
		expect(req.url).toBe('/api/v1/agent/tools');
		expect(evaluate(String(req.baseURL), { baseUrl: `${BASE_URL}///` })).toBe(BASE_URL);
		expect(evaluate(String(req.baseURL), { baseUrl: '' })).toBe('https://api.terradium.io');
		const rule = cred.test.rules?.[0] as { properties: { value: number; message: string } };
		expect(rule.properties.value).toBe(401);
		expect(rule.properties.message).toMatch(/missing, invalid or revoked/);
	});

	it('passes against a mocked API that accepts the key', async () => {
		const http = mockHttp(() => ({
			statusCode: 200,
			body: { data: [{ name: 'list_projects', description: 'Free.' }] },
		}));
		const tools = await listTools(http.request, BASE_URL);
		expect(tools).toEqual([{ name: 'list_projects', description: 'Free.' }]);
		expect(http.calls[0]!.options).toMatchObject(buildListToolsRequest(BASE_URL));
	});

	for (const [label, body] of [
		['missing', { error: 'unauthorized: send Authorization: Bearer td_mcp_...' }],
		['invalid', { error: 'unauthorized: send Authorization: Bearer td_mcp_...' }],
		['revoked', ''],
	] as const) {
		it(`turns a 401 for a ${label} key into a readable error without the key`, async () => {
			const http = mockHttp(() => ({ statusCode: 401, body }));
			const err = await listTools(http.request, BASE_URL).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(TerradiumApiError);
			const info = (err as TerradiumApiError).info;
			expect(info.code).toBe('unauthorized');
			expect(info.message).toBe('Terradium rejected the API key');
			expect(info.description).toMatch(/missing, invalid or revoked/);
			expect(JSON.stringify(info)).not.toContain(API_KEY);
		});
	}
});
