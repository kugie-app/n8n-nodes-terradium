import { describe, expect, it } from 'vitest';

import {
	buildToolRequest,
	defaultIdempotencyKey,
	normalizeBaseUrl,
	PAID_TOOLS,
	validateIdempotencyKey,
} from '../nodes/shared/api';
import { flattenResult, splitList } from '../nodes/shared/output';
import { callTool } from '../nodes/shared/transport';
import { BASE_URL, body, headers, mockHttp } from './helpers';

describe('request building', () => {
	it('posts a free tool to /api/v1/agent/tools/{name} with JSON args and no idempotency key', () => {
		const r = buildToolRequest(`${BASE_URL}/`, {
			tool: 'list_posts',
			args: { limit: 5, projectId: 'p1' },
			idempotencyKey: 'ignored-for-free-tools',
		});
		expect(r.method).toBe('POST');
		expect(r.url).toBe(`${BASE_URL}/api/v1/agent/tools/list_posts`);
		expect(r.json).toBe(true);
		expect(r.body).toEqual({ limit: 5, projectId: 'p1' });
		expect(headers(r)['Idempotency-Key']).toBeUndefined();
		expect(headers(r)['Content-Type']).toBe('application/json');
		expect(headers(r).Authorization).toBeUndefined(); // added by n8n's credential layer
	});

	it('sends dryRun:true and no idempotency key for a paid dry run', () => {
		const r = buildToolRequest(BASE_URL, {
			tool: 'generate_draft',
			args: { title: 'x', idempotency_key: 'abcdefgh' },
			dryRun: true,
			idempotencyKey: 'n8n:1:0:generate_draft',
		});
		expect(body(r)).toEqual({ title: 'x', dryRun: true });
		expect(headers(r)['Idempotency-Key']).toBeUndefined();
	});

	it('sends the Idempotency-Key header and no dryRun for a real paid call', () => {
		const r = buildToolRequest(BASE_URL, {
			tool: 'run_sample',
			args: { dryRun: true, projectId: 'p1' },
			dryRun: false,
			idempotencyKey: '  n8n:42:3:run_sample  ',
		});
		expect(body(r)).toEqual({ projectId: 'p1' });
		expect(headers(r)['Idempotency-Key']).toBe('n8n:42:3:run_sample');
	});

	it('knows the six paid tools', () => {
		expect([...PAID_TOOLS].sort()).toEqual(
			[
				'generate_draft',
				'generate_for_gap',
				'generate_plan_item',
				'plan_from_keyword_job',
				'run_sample',
				'start_keyword_job',
			].sort(),
		);
	});

	it('makes a stable default idempotency key per execution, item and operation', () => {
		const a = defaultIdempotencyKey('981', 2, 'generate_draft');
		expect(a).toBe('n8n:981:2:generate_draft');
		expect(defaultIdempotencyKey('981', 2, 'generate_draft')).toBe(a);
		expect(defaultIdempotencyKey('981', 3, 'generate_draft')).not.toBe(a);
		expect(defaultIdempotencyKey('982', 2, 'generate_draft')).not.toBe(a);
		expect(validateIdempotencyKey(a)).toBeUndefined();
		expect(validateIdempotencyKey('short')).toMatch(/8 to 128/);
		expect(validateIdempotencyKey('x'.repeat(129))).toMatch(/8 to 128/);
		expect(defaultIdempotencyKey('9'.repeat(200), 0, 'run_sample').length).toBe(128);
	});

	it('normalizes the base URL', () => {
		expect(normalizeBaseUrl(undefined)).toBe('https://api.terradium.io');
		expect(normalizeBaseUrl(' https://x.test// ')).toBe('https://x.test');
	});

	it('returns the result field of a 200 answer', async () => {
		const http = mockHttp(() => ({ statusCode: 200, body: { result: { posts: [] } } }));
		await expect(callTool(http.request, BASE_URL, { tool: 'list_posts', args: {} })).resolves.toEqual(
			{ posts: [] },
		);
		expect(http.calls[0]!.options.returnFullResponse).toBe(true);
		expect(http.calls[0]!.options.ignoreHttpStatusErrors).toBe(true);
	});
});

describe('billing flattening', () => {
	it('lifts the billing block into flat fields', () => {
		const out = flattenResult(
			{
				sessionId: 's1',
				status: 'planning',
				billing: {
					charged: true,
					price_usd: '0.50',
					balance_after_usd: '24.50',
					usage_id: 'u1',
					replayed: false,
				},
			},
			{ paid: true, dryRun: false },
		);
		expect(out).toEqual({
			sessionId: 's1',
			status: 'planning',
			billing_charged: true,
			billing_price_usd: '0.50',
			billing_balance_after_usd: '24.50',
			billing_usage_id: 'u1',
			billing_replayed: false,
		});
	});

	it('emits null billing fields for a paid call that returned no block', () => {
		const out = flattenResult({ sessionId: 's1' }, { paid: true, dryRun: false });
		expect(out.billing_charged).toBeNull();
		expect(out.billing_usage_id).toBeNull();
		expect('billing' in out).toBe(false);
	});

	it('flattens a dry run, including a refusal with its top-up link', () => {
		const out = flattenResult(
			{
				dryRun: {
					allowed: false,
					wouldConsume: 'one article',
					price_usd: '0.50',
					balance_usd: '0.10',
					error: {
						code: 'insufficient_balance',
						message: 'insufficient balance',
						details: { topup_url: 'https://app.terradium.io/billing?topup=5' },
					},
				},
			},
			{ paid: true, dryRun: true },
		);
		expect(out).toMatchObject({
			dry_run: true,
			dry_run_allowed: false,
			dry_run_would_consume: 'one article',
			dry_run_price_usd: '0.50',
			dry_run_balance_usd: '0.10',
			dry_run_error_code: 'insufficient_balance',
			dry_run_topup_url: 'https://app.terradium.io/billing?topup=5',
		});
		expect(out.billing_charged).toBeUndefined();
	});

	it('wraps a non-object result', () => {
		expect(flattenResult('done')).toEqual({ result: 'done' });
	});

	it('splits a list into one item per row and carries paging fields', () => {
		const rows = splitList(
			{ usage: [{ id: 'a' }, { id: 'b' }], next_before: 'cur', extra: { nested: true } },
			'usage',
		);
		expect(rows).toEqual([
			{ id: 'a', _next_before: 'cur' },
			{ id: 'b', _next_before: 'cur' },
		]);
	});
});
