import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class TerradiumApi implements ICredentialType {
	name = 'terradiumApi';

	displayName = 'Terradium API';

	icon: Icon = { light: 'file:../icons/terradium.svg', dark: 'file:../icons/terradium.dark.svg' };

	documentationUrl = 'https://github.com/kugie-app/n8n-nodes-terradium#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'td_mcp_...',
			description:
				'A Terradium agent key. Create one under Agents in the Terradium dashboard; it starts with td_mcp_.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.terradium.io',
			description: 'Change only for a self-hosted or staging Terradium API',
		},
		{
			displayName: 'Webhook Signing Secret',
			name: 'webhookSigningSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			placeholder: 'whsec_...',
			description:
				'Optional. Only for the Terradium Trigger with manual setup: the signing secret Terradium shows once when you add a webhook endpoint under Agents, Webhooks. Each endpoint has its own secret, so use one credential per trigger.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// GET /api/v1/agent/tools is free and answers 401 for a missing, invalid or
	// revoked key, so it proves the key without spending anything.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{($credentials.baseUrl || "https://api.terradium.io").replace(/\\/+$/, "")}}',
			url: '/api/v1/agent/tools',
			method: 'GET',
		},
		rules: [
			{
				type: 'responseCode',
				properties: {
					value: 401,
					message:
						'Terradium rejected the API key: it is missing, invalid or revoked. Create a key under Agents in the Terradium dashboard.',
				},
			},
		],
	};
}
