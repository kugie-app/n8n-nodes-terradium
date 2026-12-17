import type { IDataObject, IHttpRequestOptions, IN8nHttpFullResponse, INode } from 'n8n-workflow';

export const API_KEY = 'td_mcp_test_secret_key_value_1234567890';
export const BASE_URL = 'https://api.terradium.test';

export const node: INode = {
	id: 'node-1',
	name: 'Terradium',
	type: '@terradium/n8n-nodes-terradium.terradium',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

export interface Recorded {
	options: IHttpRequestOptions;
}

/** A mocked HTTP layer: answers each request from the handler and records it. */
export function mockHttp(
	handler: (options: IHttpRequestOptions) => { statusCode: number; body?: unknown },
) {
	const calls: Recorded[] = [];
	const request = async (options: IHttpRequestOptions): Promise<IN8nHttpFullResponse> => {
		calls.push({ options });
		const r = handler(options);
		return { statusCode: r.statusCode, body: r.body ?? '', headers: {} } as IN8nHttpFullResponse;
	};
	return { calls, request };
}

export function body(options: IHttpRequestOptions): IDataObject {
	return (options.body ?? {}) as IDataObject;
}

export function headers(options: IHttpRequestOptions): IDataObject {
	return (options.headers ?? {}) as IDataObject;
}
