import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { describeError, errorItem, TerradiumApiError, toNodeApiError } from '../nodes/shared/errors';
import { callTool } from '../nodes/shared/transport';
import { BASE_URL, mockHttp, node } from './helpers';

const coded = (code: string, message: string, hint: string, details?: object) => ({
	error: { code, message, hint, ...(details ? { details } : {}) },
});

describe('error mapping', () => {
	it('maps project_required', () => {
		const info = describeError(
			422,
			coded(
				'project_required',
				'this key can reach several projects; say which one with projectId',
				'Confirm the project with the user.',
			),
		);
		expect(info.code).toBe('project_required');
		expect(info.message).toMatch(/Choose a project/);
		expect(info.description).toContain('say which one with projectId');
		expect(info.description).toContain('Hint: Confirm the project with the user.');
		expect(info.description).toContain('Project field');
	});

	it('maps project_not_allowed', () => {
		const info = describeError(
			422,
			coded('project_not_allowed', 'this key is limited to another project', 'Omit projectId.'),
		);
		expect(info.message).toBe('This Terradium key cannot reach that project');
		expect(info.description).toContain('Hint: Omit projectId.');
	});

	it('maps insufficient_balance with price, balance and topup_url', () => {
		const info = describeError(
			402,
			coded('insufficient_balance', 'insufficient balance', 'Share topup_url.', {
				error: 'insufficient_balance',
				price_usd: '0.50',
				balance_usd: '0.10',
				topup_url: 'https://app.terradium.io/billing?topup=5',
			}),
		);
		expect(info.httpCode).toBe(402);
		expect(info.message).toBe('Not enough balance in the Terradium wallet');
		expect(info.topupUrl).toBe('https://app.terradium.io/billing?topup=5');
		expect(info.description).toContain('Price $0.50, balance $0.10.');
		expect(info.description).toContain('Top up: https://app.terradium.io/billing?topup=5');
		expect(errorItem(info)).toMatchObject({
			error_code: 'insufficient_balance',
			topup_url: 'https://app.terradium.io/billing?topup=5',
			error_hint: 'Share topup_url.',
		});
	});

	it('maps spend_cap_reached and key_spend_limit_reached with their limits', () => {
		const cap = describeError(
			402,
			coded('spend_cap_reached', 'monthly spend cap reached', 'Raise it on the billing page.', {
				price_usd: '0.50',
				limit_usd: '50.00',
				spent_usd: '49.80',
			}),
		);
		expect(cap.message).toBe("The Terradium account's monthly spend cap is reached");
		expect(cap.description).toContain('Price $0.50, limit $50.00, spent $49.80.');

		const key = describeError(
			402,
			coded('key_spend_limit_reached', 'key limit reached', 'Raise it under Agents.'),
		);
		expect(key.message).toBe("This Terradium key's monthly spend limit is reached");
		expect(key.description).toContain('Hint: Raise it under Agents.');
	});

	it('maps a plain 404 for a tool that is not on REST', () => {
		const info = describeError(404, {
			error: 'unknown tool: get_overview (GET /api/v1/agent/tools lists them)',
		});
		expect(info.code).toBe('unknown_tool');
		expect(info.message).toBe('Terradium does not offer this tool over REST');
	});

	it('keeps an unknown coded error readable', () => {
		const info = describeError(422, coded('would_overwrite', 'the plan already has items', ''));
		expect(info.code).toBe('would_overwrite');
		expect(info.message).toBe('Terradium: the plan already has items');
	});

	it('reads a string body', () => {
		const info = describeError(500, '{"error":"could not call the tool"}');
		expect(info.message).toBe('Terradium: could not call the tool');
		expect(describeError(502, '').message).toBe('Terradium returned HTTP 502');
	});

	it('builds a NodeApiError with the Terradium message, hint and code', () => {
		const info = describeError(
			402,
			coded('insufficient_balance', 'insufficient balance', 'Share topup_url.', {
				topup_url: 'https://app.terradium.io/billing?topup=5',
			}),
		);
		const err = toNodeApiError(node, info, 3);
		expect(err).toBeInstanceOf(NodeApiError);
		expect(err.message).toBe('Not enough balance in the Terradium wallet');
		expect(err.description).toContain('Top up: https://app.terradium.io/billing?topup=5');
		expect(err.httpCode).toBe('402');
	});

	it('throws a TerradiumApiError from callTool on a coded 402', async () => {
		const http = mockHttp(() => ({
			statusCode: 402,
			body: coded('insufficient_balance', 'insufficient balance', 'top up', {
				topup_url: 'https://t.test',
			}),
		}));
		const err = await callTool(http.request, BASE_URL, {
			tool: 'generate_draft',
			args: { title: 't' },
			dryRun: false,
			idempotencyKey: 'n8n:1:0:generate_draft',
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(TerradiumApiError);
		expect((err as TerradiumApiError).info.topupUrl).toBe('https://t.test');
	});
});
