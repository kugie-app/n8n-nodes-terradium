import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { CREDENTIAL_NAME, normalizeBaseUrl, WEBHOOKS_PATH } from '../shared/api';
import type { Requester } from '../shared/api';
import { asNodeError, TerradiumApiError } from '../shared/errors';
import { getProjects } from '../shared/loadOptions';
import { DEFAULT_TOLERANCE_SECONDS, rememberId, verifySignature } from '../shared/signature';
import { send } from '../shared/transport';

export const TRIGGER_EVENTS = [
	{
		name: 'Article Failed',
		value: 'content.failed',
		description: 'An article generation failed (the charge is refunded)',
	},
	{ name: 'Article Generated', value: 'content.generated', description: 'An article finished writing' },
	{ name: 'Article Published', value: 'content.published', description: 'An article went live' },
	{
		name: 'Plan Activated',
		value: 'plan.activated',
		description: 'An editorial calendar was set to active',
	},
	{
		name: 'Visibility Run Completed',
		value: 'visibility.run.completed',
		description: 'A visibility sample finished collecting AI answers',
	},
	{
		name: 'Wallet Low Balance',
		value: 'wallet.low_balance',
		description: 'The wallet balance fell below its threshold',
	},
	{ name: 'Wallet Topped Up', value: 'wallet.topped_up', description: 'Funds were added to the wallet' },
];

const TEST_EVENT = 'webhook.test';

interface TriggerStaticData extends IDataObject {
	webhookId?: string;
	webhookSecret?: string;
	seenIds?: string[];
}

// Webhook ids seen by this process, per workflow. Static data written from a
// webhook call is only persisted when an execution runs, so this in-memory
// list catches fast retries too.
const recent = new Map<string, string[]>();

function header(headers: IDataObject, name: string): string | undefined {
	const v = headers[name] ?? headers[name.toLowerCase()];
	if (Array.isArray(v)) return v.length ? String(v[0]) : undefined;
	return typeof v === 'string' ? v : undefined;
}

function requester(fns: IHookFunctions): Requester {
	return (options) => fns.helpers.httpRequestWithAuthentication.call(fns, CREDENTIAL_NAME, options);
}

export class TerradiumTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Terradium Trigger',
		name: 'terradiumTrigger',
		icon: { light: 'file:../../icons/terradium.svg', dark: 'file:../../icons/terradium.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when Terradium finishes something, from a signed webhook',
		defaults: { name: 'Terradium Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: CREDENTIAL_NAME,
				required: true,
				displayOptions: { show: { setupMode: ['automatic'] } },
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Setup',
				name: 'setupMode',
				type: 'options',
				noDataExpression: true,
				required: true,
				options: [
					{
						name: 'Manual (Paste the Signing Secret)',
						value: 'manual',
						description:
							'Add this node\'s webhook URL in the Terradium dashboard under Agents, Webhooks',
					},
					{
						name: 'Automatic (Subscribe With the API Key)',
						value: 'automatic',
						description:
							'The node creates and deletes the Terradium webhook endpoint itself when the workflow is activated or deactivated',
					},
				],
				default: 'manual',
			},
			{
				displayName:
					'In Terradium, open Agents, then Webhooks, add an endpoint with this node\'s Production URL (shown above) and the same events, then paste the signing secret it shows (whsec_...) below.',
				name: 'manualNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { setupMode: ['manual'] } },
			},
			{
				displayName:
					'Automatic setup needs a Terradium API that lets agent keys manage webhooks (/api/v1/agent/webhooks). If activation reports that it is not available, switch to Manual.',
				name: 'automaticNotice',
				type: 'notice',
				default: '',
				displayOptions: { show: { setupMode: ['automatic'] } },
			},
			{
				displayName: 'Signing Secret',
				name: 'signingSecret',
				type: 'string',
				typeOptions: { password: true },
				required: true,
				default: '',
				placeholder: 'whsec_...',
				description: 'The signing secret Terradium shows once when you add the endpoint',
				displayOptions: { show: { setupMode: ['manual'] } },
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				options: TRIGGER_EVENTS,
				default: [],
				description: 'Which Terradium events start the workflow',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Project Name or ID',
						name: 'projectId',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getProjects' },
						default: '',
						description:
							'Automatic setup only: limit the endpoint to this project. Empty covers every project the key reaches. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Include Test Events',
						name: 'includeTestEvents',
						type: 'boolean',
						default: true,
						description:
							'Whether the "Send test" button in Terradium (event webhook.test) starts the workflow',
					},
					{
						displayName: 'Timestamp Tolerance (Seconds)',
						name: 'toleranceSeconds',
						type: 'number',
						typeOptions: { minValue: 30 },
						default: DEFAULT_TOLERANCE_SECONDS,
						description: 'Reject deliveries signed longer ago than this, to stop replays',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: { getProjects },
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				if (this.getNodeParameter('setupMode') !== 'automatic') return true;
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				if (!data.webhookId) return false;
				const credentials = await this.getCredentials(CREDENTIAL_NAME);
				const baseUrl = normalizeBaseUrl(credentials.baseUrl);
				try {
					const { body } = await send(requester(this), {
						method: 'GET',
						url: `${baseUrl}${WEBHOOKS_PATH}`,
					});
					const list = (body as IDataObject)?.data;
					const url = this.getNodeWebhookUrl('default');
					const found =
						Array.isArray(list) &&
						list.some((e) => (e as IDataObject)?.id === data.webhookId && (e as IDataObject)?.url === url);
					if (found) return true;
				} catch (error) {
					if (!(error instanceof TerradiumApiError) || error.info.httpCode !== 404) {
						throw asNodeError(this.getNode(), error);
					}
				}
				delete data.webhookId;
				delete data.webhookSecret;
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				if (this.getNodeParameter('setupMode') !== 'automatic') return true;
				const credentials = await this.getCredentials(CREDENTIAL_NAME);
				const baseUrl = normalizeBaseUrl(credentials.baseUrl);
				const events = this.getNodeParameter('events', []) as string[];
				if (!events.length) {
					throw new NodeOperationError(this.getNode(), 'Choose at least one event');
				}
				const body: IDataObject = {
					url: this.getNodeWebhookUrl('default'),
					events,
					description: `n8n workflow ${this.getWorkflow().id ?? ''}`.trim(),
				};
				const options = this.getNodeParameter('options', {}) as IDataObject;
				const projectId = String(options.projectId ?? '').trim();
				if (projectId) body.projectId = projectId;

				let response: unknown;
				try {
					({ body: response } = await send(requester(this), {
						method: 'POST',
						url: `${baseUrl}${WEBHOOKS_PATH}`,
						body,
					}));
				} catch (error) {
					if (error instanceof TerradiumApiError) {
						if (error.info.httpCode === 404 || error.info.httpCode === 405) {
							throw new NodeOperationError(
								this.getNode(),
								'This Terradium API cannot create webhooks with an agent key yet',
								{
									description:
										'Switch Setup to Manual: add this node\'s Production URL under Agents, Webhooks in the Terradium dashboard and paste the signing secret into the node.',
								},
							);
						}
					}
					throw asNodeError(this.getNode(), error);
				}
				const r = (response ?? {}) as IDataObject;
				const endpoint = (r.endpoint ?? r) as IDataObject;
				const id = typeof endpoint.id === 'string' ? endpoint.id : undefined;
				const secret = typeof r.secret === 'string' ? r.secret : undefined;
				if (!id || !secret) {
					throw new NodeOperationError(
						this.getNode(),
						'Terradium created the webhook but did not return its id and signing secret',
					);
				}
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				data.webhookId = id;
				data.webhookSecret = secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				if (this.getNodeParameter('setupMode') !== 'automatic') return true;
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				if (!data.webhookId) return true;
				const credentials = await this.getCredentials(CREDENTIAL_NAME);
				const baseUrl = normalizeBaseUrl(credentials.baseUrl);
				try {
					await send(requester(this), {
						method: 'DELETE',
						url: `${baseUrl}${WEBHOOKS_PATH}/${encodeURIComponent(data.webhookId)}`,
					});
				} catch (error) {
					// Already gone is fine; anything else means the endpoint may remain.
					if (!(error instanceof TerradiumApiError) || error.info.httpCode !== 404) return false;
				}
				delete data.webhookId;
				delete data.webhookSecret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const res = this.getResponseObject();
		const reject = (status: number, reason: string): IWebhookResponseData => {
			res.status(status).json({ error: reason });
			return { noWebhookResponse: true };
		};

		const setupMode = this.getNodeParameter('setupMode') as string;
		const options = this.getNodeParameter('options', {}) as IDataObject;
		const data = this.getWorkflowStaticData('node') as TriggerStaticData;
		const secret =
			setupMode === 'manual'
				? String(this.getNodeParameter('signingSecret', '') ?? '')
				: String(data.webhookSecret ?? '');

		const req = this.getRequestObject() as unknown as { rawBody?: Buffer | string };
		const headers = this.getHeaderData() as IDataObject;
		const raw = req.rawBody ?? JSON.stringify(this.getBodyData());

		const verdict = verifySignature({
			secret,
			id: header(headers, 'webhook-id'),
			timestamp: header(headers, 'webhook-timestamp'),
			signature: header(headers, 'webhook-signature'),
			body: raw,
			toleranceSeconds: Number(options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS),
		});
		if (!verdict.ok) return reject(401, `invalid signature: ${verdict.reason}`);

		const webhookId = header(headers, 'webhook-id')!;
		const key = `${this.getWorkflow().id ?? ''}:${this.getNode().id}`;
		const memory = rememberId(recent.get(key) ?? [], webhookId);
		recent.set(key, memory.seen);
		const stored = rememberId(data.seenIds ?? [], webhookId);
		data.seenIds = stored.seen;
		if (memory.duplicate || stored.duplicate) {
			return { webhookResponse: { received: true, duplicate: true } };
		}

		const body = this.getBodyData() as IDataObject;
		const type = typeof body.type === 'string' ? body.type : '';
		const events = this.getNodeParameter('events', []) as string[];
		const includeTest = options.includeTestEvents !== false;
		const wanted = type === TEST_EVENT ? includeTest : events.length === 0 || events.includes(type);
		if (!wanted) return { webhookResponse: { received: true, ignored: true } };

		return {
			workflowData: [
				this.helpers.returnJsonArray({
					webhook_id: webhookId,
					type,
					timestamp: body.timestamp ?? null,
					data: (body.data as IDataObject) ?? {},
				}),
			],
		};
	}
}
