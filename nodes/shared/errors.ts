import type { IDataObject, INode, JsonObject } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { DASHBOARD_AGENTS_URL, parseBody } from './api';

/**
 * A Terradium error, read from either error shape the API sends:
 *
 *   { "error": "plain message" }                                  (auth, routing)
 *   { "error": { "code", "message", "hint", "details": {...} } }   (tool errors)
 *
 * The details of a refused charge carry price_usd, balance_usd and, for
 * insufficient_balance, topup_url.
 */
export interface TerradiumErrorInfo {
	httpCode: number;
	code: string;
	/** Short, readable headline for the n8n error panel. */
	message: string;
	/** Terradium's own message, hint and next steps. */
	description: string;
	serverMessage: string;
	hint?: string;
	topupUrl?: string;
	details?: IDataObject;
}

const HEADLINES: Record<string, string> = {
	unauthorized: 'Terradium rejected the API key',
	project_required: 'Choose a project: this key reaches more than one Terradium project',
	project_not_allowed: 'This Terradium key cannot reach that project',
	insufficient_balance: 'Not enough balance in the Terradium wallet',
	spend_cap_reached: "The Terradium account's monthly spend cap is reached",
	key_spend_limit_reached: "This Terradium key's monthly spend limit is reached",
	idempotency_key_reused: 'This idempotency key was already used for a different Terradium call',
	unknown_tool: 'Terradium does not offer this tool over REST',
	rate_limited: 'Too many requests to Terradium',
	not_available: 'This Terradium feature is not available on this deployment',
};

const NEXT_STEPS: Record<string, string> = {
	unauthorized:
		'The key is missing, invalid or revoked. Create a key under Agents in the Terradium dashboard (' +
		DASHBOARD_AGENTS_URL +
		'), it starts with td_mcp_, and paste it into the Terradium credential.',
	project_required:
		'Pick a project in the Project field, or use a key that is locked to one project.',
	project_not_allowed:
		'Clear the Project field to use the key\'s own project, or use a key with access to that project.',
	spend_cap_reached: 'Raise the monthly spend cap on the Terradium billing page.',
	key_spend_limit_reached: 'Raise this key\'s monthly limit under Agents in the Terradium dashboard.',
	idempotency_key_reused:
		'Use a new idempotency key, or leave the field empty so the node makes one per execution.',
	unknown_tool: 'The Terradium node lists the tools available over REST; GET /api/v1/agent/tools returns them too.',
	rate_limited: 'Wait a minute and try again.',
};

function str(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Reads a Terradium error response. Pure, so it can be tested. */
export function describeError(httpCode: number, rawBody: unknown): TerradiumErrorInfo {
	const body = parseBody(rawBody);
	let code = 'error';
	let serverMessage = '';
	let hint: string | undefined;
	let details: IDataObject | undefined;

	if (body && typeof body === 'object' && !Array.isArray(body)) {
		const err = (body as IDataObject).error;
		if (err && typeof err === 'object' && !Array.isArray(err)) {
			const e = err as IDataObject;
			code = str(e.code) ?? code;
			serverMessage = str(e.message) ?? '';
			hint = str(e.hint);
			if (e.details && typeof e.details === 'object' && !Array.isArray(e.details)) {
				details = e.details as IDataObject;
			}
		} else {
			serverMessage = str(err) ?? str((body as IDataObject).message) ?? '';
			code = str((body as IDataObject).code) ?? code;
		}
	} else if (typeof body === 'string') {
		serverMessage = body;
	}

	if (code === 'error') {
		if (httpCode === 401) code = 'unauthorized';
		else if (httpCode === 404 && serverMessage.startsWith('unknown tool')) code = 'unknown_tool';
		else if (httpCode === 429) code = 'rate_limited';
	}

	const topupUrl = details ? str(details.topup_url) : undefined;
	const headline =
		HEADLINES[code] ??
		(serverMessage ? `Terradium: ${serverMessage}` : `Terradium returned HTTP ${httpCode}`);

	const parts: string[] = [];
	if (serverMessage && !headline.endsWith(serverMessage)) parts.push(serverMessage);
	if (details && code !== 'insufficient_balance') {
		const price = str(details.price_usd);
		const limit = str(details.limit_usd);
		const spent = str(details.spent_usd);
		if (price && limit && spent) parts.push(`Price $${price}, limit $${limit}, spent $${spent}.`);
	}
	if (code === 'insufficient_balance' && details) {
		const price = str(details.price_usd);
		const balance = str(details.balance_usd);
		if (price && balance) parts.push(`Price $${price}, balance $${balance}.`);
	}
	if (hint) parts.push(`Hint: ${hint}`);
	if (topupUrl) parts.push(`Top up: ${topupUrl}`);
	const next = NEXT_STEPS[code];
	if (next) parts.push(next);

	return {
		httpCode,
		code,
		message: headline,
		description: parts.join(' '),
		serverMessage,
		hint,
		topupUrl,
		details,
	};
}

/** The output row for continueOnFail: the facts a workflow can branch on. */
export function errorItem(info: TerradiumErrorInfo): IDataObject {
	const out: IDataObject = {
		error: info.message,
		error_code: info.code,
		error_http_code: info.httpCode,
		error_description: info.description,
	};
	if (info.hint) out.error_hint = info.hint;
	if (info.topupUrl) out.topup_url = info.topupUrl;
	return out;
}

/** The NodeApiError the n8n UI shows. It never carries request headers. */
export function toNodeApiError(node: INode, info: TerradiumErrorInfo, itemIndex?: number): NodeApiError {
	const response: JsonObject = {
		code: info.code,
		message: info.serverMessage || info.message,
	};
	if (info.hint) response.hint = info.hint;
	if (info.topupUrl) response.topup_url = info.topupUrl;
	return new NodeApiError(node, response, {
		message: info.message,
		description: info.description,
		httpCode: String(info.httpCode),
		itemIndex,
	});
}

/** Thrown by the transport; carries the parsed error. */
export class TerradiumApiError extends Error {
	readonly info: TerradiumErrorInfo;

	constructor(info: TerradiumErrorInfo) {
		super(info.message);
		this.name = 'TerradiumApiError';
		this.info = info;
	}
}

/**
 * Any error as the n8n error to throw: a Terradium answer becomes a
 * NodeApiError, an n8n error passes through, and anything else (a network
 * failure) keeps only its message, never the request options, which carry the
 * Authorization header.
 */
export function asNodeError(
	node: INode,
	error: unknown,
	itemIndex?: number,
): NodeApiError | NodeOperationError {
	if (error instanceof TerradiumApiError) return toNodeApiError(node, error.info, itemIndex);
	if (error instanceof NodeApiError || error instanceof NodeOperationError) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new NodeOperationError(node, `Could not reach Terradium: ${message}`, { itemIndex });
}
