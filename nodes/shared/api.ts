import type { IDataObject, IHttpRequestOptions, IN8nHttpFullResponse } from 'n8n-workflow';

/**
 * The Terradium agent REST surface, as served by apps/api (internal/mcp/rest.go):
 *
 *   GET  /api/v1/agent/tools          the tools this key can call, with input schemas
 *   POST /api/v1/agent/tools/{name}   call one; the JSON body is the tool's arguments
 *
 * Auth is the td_mcp_ key as a Bearer token. Paid tools take dryRun:true for a
 * price check and an Idempotency-Key header so a retried call is not charged twice.
 */

export const DEFAULT_BASE_URL = 'https://api.terradium.io';
export const TOOLS_PATH = '/api/v1/agent/tools';
export const WEBHOOKS_PATH = '/api/v1/agent/webhooks';
export const CREDENTIAL_NAME = 'terradiumApi';
export const DASHBOARD_AGENTS_URL = 'https://app.terradium.io/agents';

/** Tools that charge the wallet. Each accepts dryRun and an idempotency key. */
export const PAID_TOOLS: readonly string[] = [
	'generate_draft',
	'generate_for_gap',
	'generate_plan_item',
	'run_sample',
	'start_keyword_job',
	'plan_from_keyword_job',
];

export function isPaidTool(tool: string): boolean {
	return PAID_TOOLS.includes(tool);
}

/** Sends one HTTP request with the Terradium credential attached. */
export type Requester = (options: IHttpRequestOptions) => Promise<IN8nHttpFullResponse>;

export function normalizeBaseUrl(raw: unknown): string {
	const value = typeof raw === 'string' ? raw.trim() : '';
	if (value === '') return DEFAULT_BASE_URL;
	return value.replace(/\/+$/, '');
}

export interface ToolCall {
	tool: string;
	args: IDataObject;
	/** Only meaningful for paid tools. */
	dryRun?: boolean;
	idempotencyKey?: string;
}

const IDEMPOTENCY_MIN = 8;
const IDEMPOTENCY_MAX = 128;

/**
 * The default idempotency key: stable for one execution, one input item and one
 * tool, so n8n's "Retry On Fail" (which reruns the node inside the same
 * execution) replays the first charge instead of paying again.
 */
export function defaultIdempotencyKey(executionId: string, itemIndex: number, tool: string): string {
	const key = `n8n:${executionId}:${itemIndex}:${tool}`;
	return key.length > IDEMPOTENCY_MAX ? key.slice(0, IDEMPOTENCY_MAX) : key;
}

export function validateIdempotencyKey(key: string): string | undefined {
	const trimmed = key.trim();
	if (trimmed.length < IDEMPOTENCY_MIN || trimmed.length > IDEMPOTENCY_MAX) {
		return `The idempotency key must be ${IDEMPOTENCY_MIN} to ${IDEMPOTENCY_MAX} characters long`;
	}
	return undefined;
}

/** Builds the HTTP request for one tool call. Pure, so it can be tested. */
export function buildToolRequest(baseUrl: string, call: ToolCall): IHttpRequestOptions {
	const body: IDataObject = { ...call.args };
	const headers: IDataObject = {
		Accept: 'application/json',
		'Content-Type': 'application/json',
	};
	if (isPaidTool(call.tool)) {
		if (call.dryRun) {
			body.dryRun = true;
			// A price check never charges, so it needs no idempotency key.
			delete body.idempotency_key;
		} else {
			delete body.dryRun;
			if (call.idempotencyKey) headers['Idempotency-Key'] = call.idempotencyKey.trim();
		}
	}
	return {
		method: 'POST',
		url: `${normalizeBaseUrl(baseUrl)}${TOOLS_PATH}/${encodeURIComponent(call.tool)}`,
		body,
		json: true,
		headers,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
}

export function buildListToolsRequest(baseUrl: string): IHttpRequestOptions {
	return {
		method: 'GET',
		url: `${normalizeBaseUrl(baseUrl)}${TOOLS_PATH}`,
		json: true,
		headers: { Accept: 'application/json' },
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
}

/** Parses a body that may have arrived as a string. */
export function parseBody(body: unknown): unknown {
	if (typeof body !== 'string') return body;
	const trimmed = body.trim();
	if (trimmed === '') return {};
	try {
		return JSON.parse(trimmed);
	} catch {
		return trimmed;
	}
}
