import type { IDataObject, ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { CREDENTIAL_NAME, isPaidTool, normalizeBaseUrl } from './api';
import type { Requester } from './api';
import { callTool, listTools } from './transport';

async function context(fns: ILoadOptionsFunctions): Promise<{ request: Requester; baseUrl: string }> {
	const credentials = await fns.getCredentials(CREDENTIAL_NAME);
	const request: Requester = (options) =>
		fns.helpers.httpRequestWithAuthentication.call(fns, CREDENTIAL_NAME, options);
	return { request, baseUrl: normalizeBaseUrl(credentials.baseUrl) };
}

/** Projects for the picker. The first entry leaves projectId out. */
export async function getProjects(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const { request, baseUrl } = await context(this);
	const result = (await callTool(request, baseUrl, { tool: 'list_projects', args: {} })) as IDataObject;
	const projects = Array.isArray(result?.projects) ? (result.projects as IDataObject[]) : [];
	const first = result?.locked
		? 'Key Default (This Key Is Locked to One Project)'
		: 'Key Default (Only Works With One Active Project)';
	return [
		{ name: first, value: '' },
		...projects.map((p) => ({
			name: p.domain ? `${String(p.name)} (${String(p.domain)})` : String(p.name),
			value: String(p.id),
		})),
	];
}

/** Tools available over REST, for "Call Any Tool". */
export async function getTools(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const { request, baseUrl } = await context(this);
	const tools = await listTools(request, baseUrl);
	return tools
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((t) => ({
			name: isPaidTool(t.name) ? `${t.name} (paid)` : t.name,
			value: t.name,
			description: t.description,
		}));
}
