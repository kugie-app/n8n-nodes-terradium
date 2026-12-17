import type { IDataObject } from 'n8n-workflow';

import type { Requester, ToolCall } from './api';
import { buildListToolsRequest, buildToolRequest, parseBody } from './api';
import { describeError, TerradiumApiError } from './errors';

function ok(status: number): boolean {
	return status >= 200 && status < 300;
}

/**
 * Calls one Terradium tool and returns its `result`. A non-2xx answer becomes a
 * TerradiumApiError carrying the parsed code, message, hint and top-up link.
 */
export async function callTool(request: Requester, baseUrl: string, call: ToolCall): Promise<unknown> {
	const response = await request(buildToolRequest(baseUrl, call));
	const body = parseBody(response.body);
	if (!ok(response.statusCode)) {
		throw new TerradiumApiError(describeError(response.statusCode, body));
	}
	if (body && typeof body === 'object' && !Array.isArray(body) && 'result' in body) {
		return (body as IDataObject).result;
	}
	return body;
}

export interface ToolInfo {
	name: string;
	description: string;
}

export async function listTools(request: Requester, baseUrl: string): Promise<ToolInfo[]> {
	const response = await request(buildListToolsRequest(baseUrl));
	const body = parseBody(response.body);
	if (!ok(response.statusCode)) {
		throw new TerradiumApiError(describeError(response.statusCode, body));
	}
	const data = (body as IDataObject | undefined)?.data;
	if (!Array.isArray(data)) return [];
	return data
		.filter((t): t is IDataObject => !!t && typeof t === 'object')
		.map((t) => ({ name: String(t.name ?? ''), description: String(t.description ?? '') }))
		.filter((t) => t.name !== '');
}

/** Sends any request and throws the parsed Terradium error on a non-2xx answer. */
export async function send(
	request: Requester,
	options: Parameters<Requester>[0],
): Promise<{ statusCode: number; body: unknown }> {
	const response = await request({
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		...options,
	});
	const body = parseBody(response.body);
	if (!ok(response.statusCode)) {
		throw new TerradiumApiError(describeError(response.statusCode, body));
	}
	return { statusCode: response.statusCode, body };
}
