import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { OPERATIONS } from '../nodes/Terradium/operations';
import { Terradium } from '../nodes/Terradium/Terradium.node';
import { isPaidTool } from '../nodes/shared/api';
import { API_KEY, BASE_URL, body, headers, mockHttp, node } from './helpers';

type Handler = Parameters<typeof mockHttp>[0];

function run(
	params: IDataObject,
	handler: Handler,
	opts: { items?: number; continueOnFail?: boolean; executionId?: string } = {},
) {
	const http = mockHttp(handler);
	const ctx = {
		getInputData: () => Array.from({ length: opts.items ?? 1 }, () => ({ json: {} })),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name in params ? params[name] : fallback,
		getCredentials: async () => ({ apiKey: API_KEY, baseUrl: BASE_URL }),
		getExecutionId: () => opts.executionId ?? '777',
		getNode: () => node,
		continueOnFail: () => opts.continueOnFail ?? false,
		helpers: {
			httpRequestWithAuthentication: (_cred: string, options: IHttpRequestOptions) =>
				http.request(options),
		},
	} as unknown as IExecuteFunctions;
	return { http, exec: () => new Terradium().execute.call(ctx) };
}

const charged = {
	result: {
		sessionId: 's1',
		status: 'planning',
		billing: {
			charged: true,
			price_usd: '0.50',
			balance_after_usd: '9.50',
			usage_id: 'u1',
			replayed: false,
		},
	},
};

describe('Terradium node', () => {
	it('dry runs a paid operation by default: dryRun true, no Idempotency-Key, flat dry run fields', async () => {
		const { http, exec } = run(
			{ resource: 'content', operation: 'generateDraft', title: 'Best CRM for clinics' },
			() => ({
				statusCode: 200,
				body: {
					result: {
						dryRun: { allowed: true, wouldConsume: 'one article', price_usd: '0.50', balance_usd: '9.00' },
					},
				},
			}),
		);
		const [out] = await exec();
		const req = http.calls[0]!.options;
		expect(req.url).toBe(`${BASE_URL}/api/v1/agent/tools/generate_draft`);
		expect(body(req)).toEqual({ title: 'Best CRM for clinics', dryRun: true });
		expect(headers(req)['Idempotency-Key']).toBeUndefined();
		expect(out![0]!.json).toMatchObject({ dry_run: true, dry_run_allowed: true, dry_run_price_usd: '0.50' });
	});

	it('runs a paid operation for real with a stable per-execution Idempotency-Key and flat billing', async () => {
		const { http, exec } = run(
			{
				resource: 'content',
				operation: 'generateDraft',
				title: 'T',
				dryRun: false,
				projectId: 'proj-1',
				additionalFields: { keywords: 'crm, clinics ,', format: 'listicle', promptId: '' },
			},
			() => ({ statusCode: 200, body: charged }),
			{ items: 2, executionId: '981' },
		);
		const [out] = await exec();
		expect(body(http.calls[0]!.options)).toEqual({
			title: 'T',
			keywords: ['crm', 'clinics'],
			format: 'listicle',
			projectId: 'proj-1',
		});
		expect(headers(http.calls[0]!.options)['Idempotency-Key']).toBe('n8n:981:0:generate_draft');
		expect(headers(http.calls[1]!.options)['Idempotency-Key']).toBe('n8n:981:1:generate_draft');
		expect(out![0]!.json).toEqual({
			sessionId: 's1',
			status: 'planning',
			billing_charged: true,
			billing_price_usd: '0.50',
			billing_balance_after_usd: '9.50',
			billing_usage_id: 'u1',
			billing_replayed: false,
		});
		expect(out![0]!.pairedItem).toEqual({ item: 0 });
	});

	it('uses the idempotency key override', async () => {
		const { http, exec } = run(
			{ resource: 'visibility', operation: 'runSample', dryRun: false, idempotencyKey: 'weekly-2026-51' },
			() => ({ statusCode: 200, body: charged }),
		);
		await exec();
		expect(headers(http.calls[0]!.options)['Idempotency-Key']).toBe('weekly-2026-51');
	});

	it('rejects a too short idempotency key before calling Terradium', async () => {
		const { http, exec } = run(
			{ resource: 'visibility', operation: 'runSample', dryRun: false, idempotencyKey: 'abc' },
			() => ({ statusCode: 200, body: charged }),
		);
		await expect(exec()).rejects.toThrow(/8 to 128/);
		expect(http.calls).toHaveLength(0);
	});

	it('splits list results into items and omits the project for account tools', async () => {
		const { http, exec } = run({ resource: 'project', operation: 'getMany', projectId: 'ignored' }, () => ({
			statusCode: 200,
			body: {
				result: {
					projects: [
						{ id: 'p1', name: 'A' },
						{ id: 'p2', name: 'B' },
					],
					locked: false,
					note: 'n',
				},
			},
		}));
		const [out] = await exec();
		expect(body(http.calls[0]!.options)).toEqual({});
		expect(out!.map((i) => i.json.id)).toEqual(['p1', 'p2']);
		expect(out![0]!.json._locked).toBe(false);
	});

	it('maps insufficient_balance to a NodeApiError with the top-up link', async () => {
		const { exec } = run({ resource: 'plan', operation: 'generateItem', itemId: 'i1', dryRun: false }, () => ({
			statusCode: 402,
			body: {
				error: {
					code: 'insufficient_balance',
					message: 'insufficient balance',
					hint: 'Share topup_url.',
					details: { price_usd: '0.50', balance_usd: '0.00', topup_url: 'https://app.terradium.io/billing?topup=5' },
				},
			},
		}));
		const err = (await exec().catch((e: unknown) => e)) as NodeApiError;
		expect(err).toBeInstanceOf(NodeApiError);
		expect(err.message).toBe('Not enough balance in the Terradium wallet');
		expect(err.description).toContain('https://app.terradium.io/billing?topup=5');
		expect(JSON.stringify(err)).not.toContain(API_KEY);
	});

	it('returns the error as an item with continueOnFail', async () => {
		const { exec } = run(
			{ resource: 'content', operation: 'listPosts' },
			() => ({
				statusCode: 422,
				body: { error: { code: 'project_required', message: 'say which one', hint: 'Pick one.' } },
			}),
			{ continueOnFail: true },
		);
		const [out] = await exec();
		expect(out![0]!.json).toMatchObject({ error_code: 'project_required', error_hint: 'Pick one.' });
	});

	it('maps a revoked key (401) without leaking it', async () => {
		const { exec } = run({ resource: 'wallet', operation: 'get' }, () => ({
			statusCode: 401,
			body: { error: 'unauthorized: send Authorization: Bearer td_mcp_...' },
		}));
		const err = (await exec().catch((e: unknown) => e)) as NodeApiError;
		expect(err.message).toBe('Terradium rejected the API key');
		expect(JSON.stringify(err)).not.toContain(API_KEY);
	});

	it('calls any tool with JSON arguments and applies dry run only to paid tools', async () => {
		const free = run(
			{ resource: 'tool', operation: 'call', toolName: 'get_setup_status', toolArguments: '{"a":1}', dryRun: true },
			() => ({ statusCode: 200, body: { result: { ok: true } } }),
		);
		const [out] = await free.exec();
		expect(body(free.http.calls[0]!.options)).toEqual({ a: 1 });
		expect(out![0]!.json).toEqual({ ok: true });

		const paid = run(
			{ resource: 'tool', operation: 'call', toolName: 'start_keyword_job', toolArguments: '{"mode":"seed"}' },
			() => ({ statusCode: 200, body: { result: {} } }),
		);
		await paid.exec();
		expect(body(paid.http.calls[0]!.options)).toEqual({ mode: 'seed', dryRun: true });

		const bad = run({ resource: 'tool', operation: 'call', toolName: 'x', toolArguments: '[1]' }, () => ({
			statusCode: 200,
		}));
		await expect(bad.exec()).rejects.toThrow(/JSON object/);
	});
});

describe('operation catalogue', () => {
	const properties = new Terradium().description.properties;

	it('covers the expected tools', () => {
		expect(OPERATIONS.map((o) => o.tool).sort()).toEqual(
			[
				'generate_draft',
				'generate_for_gap',
				'generate_plan_item',
				'get_account',
				'get_keyword_job',
				'get_post',
				'get_prices',
				'get_wallet',
				'list_plan_items',
				'list_plans',
				'list_posts',
				'list_projects',
				'list_prompts',
				'list_sessions',
				'list_usage',
				'plan_from_keyword_job',
				'publish_now',
				'run_sample',
				'set_plan_status',
				'start_keyword_job',
			].sort(),
		);
	});

	const shown = (name: string, resource: string, operation: string) =>
		properties.some((p) => {
			if (p.name !== name) return false;
			const show = p.displayOptions?.show ?? {};
			return (
				(show.resource as string[] | undefined)?.includes(resource) &&
				(show.operation as string[] | undefined)?.includes(operation)
			);
		});

	for (const op of OPERATIONS) {
		it(`${op.resource}/${op.value}: project picker ${op.scope === 'account' ? 'hidden' : 'shown'}, dry run ${isPaidTool(op.tool) ? 'on by default' : 'absent'}`, () => {
			expect(shown('projectId', op.resource, op.value)).toBe(op.scope !== 'account');
			expect(shown('dryRun', op.resource, op.value)).toBe(isPaidTool(op.tool));
			if (isPaidTool(op.tool)) {
				const p = properties.find(
					(x) =>
						x.name === 'dryRun' &&
						(x.displayOptions?.show?.operation as string[] | undefined)?.includes(op.value),
				);
				expect(p?.default).toBe(true);
				expect(p?.displayName).toBe('Dry Run (Price Check Only)');
			}
		});
	}
});
