import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	CREDENTIAL_NAME,
	defaultIdempotencyKey,
	isPaidTool,
	normalizeBaseUrl,
	validateIdempotencyKey,
} from '../shared/api';
import type { Requester } from '../shared/api';
import { asNodeError, errorItem, TerradiumApiError } from '../shared/errors';
import { flattenResult, splitList } from '../shared/output';
import { getProjects, getTools } from '../shared/loadOptions';
import { callTool } from '../shared/transport';
import {
	buildArgs,
	findOperation,
	isPaidOperation,
	operationProperties,
	OPERATIONS,
	RESOURCES,
} from './operations';

function perResource(
	build: (resource: string, operations: string[]) => INodeProperties | undefined,
	filter: (op: (typeof OPERATIONS)[number]) => boolean,
): INodeProperties[] {
	const out: INodeProperties[] = [];
	const resources = [...new Set(OPERATIONS.map((o) => o.resource))];
	for (const resource of resources) {
		const ops = OPERATIONS.filter((o) => o.resource === resource && filter(o)).map((o) => o.value);
		if (ops.length === 0) continue;
		const p = build(resource, ops);
		if (p) out.push(p);
	}
	return out;
}

const projectProperty = (show: IDataObject): INodeProperties => ({
	displayName: 'Project Name or ID',
	name: 'projectId',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getProjects' },
	default: '',
	description:
		'The project to act on. Leave empty when the key is locked to one project. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	displayOptions: { show: show as Record<string, string[]> },
});

const dryRunProperty = (show: IDataObject): INodeProperties => ({
	displayName: 'Dry Run (Price Check Only)',
	name: 'dryRun',
	type: 'boolean',
	default: true,
	description:
		'Whether to only ask Terradium for the price and whether the balance covers it. Nothing is charged or created. Turn off to run the paid step for real.',
	displayOptions: { show: show as Record<string, string[]> },
});

const idempotencyProperty = (show: IDataObject): INodeProperties => ({
	displayName: 'Idempotency Key',
	name: 'idempotencyKey',
	type: 'string',
	default: '',
	description:
		'Optional, 8 to 128 characters. Retrying with the same key and arguments returns the first result without charging again. Empty uses one key per execution, input item and operation.',
	displayOptions: { show: { ...(show as Record<string, string[]>), dryRun: [false] } },
});

const toolProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['tool'] } },
		options: [
			{
				name: 'Call Any Tool',
				value: 'call',
				action: 'Call any tool',
				description: 'Call any Terradium tool available over REST, with JSON arguments',
			},
		],
		default: 'call',
	},
	{
		displayName: 'Tool Name or ID',
		name: 'toolName',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getTools' },
		required: true,
		default: '',
		description:
			'The tool to call. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
		displayOptions: { show: { resource: ['tool'], operation: ['call'] } },
	},
	{
		displayName: 'Arguments (JSON)',
		name: 'toolArguments',
		type: 'json',
		default: '{}',
		description: "The tool's arguments as a JSON object, as GET /api/v1/agent/tools describes them",
		displayOptions: { show: { resource: ['tool'], operation: ['call'] } },
	},
	projectProperty({ resource: ['tool'], operation: ['call'] }),
	{
		...dryRunProperty({ resource: ['tool'], operation: ['call'] }),
		description:
			'Whether to only ask for the price when the tool is paid (generate_draft, generate_for_gap, generate_plan_item, run_sample, start_keyword_job, plan_from_keyword_job). Ignored for free tools.',
	},
	idempotencyProperty({ resource: ['tool'], operation: ['call'] }),
];

export class Terradium implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Terradium',
		name: 'terradium',
		icon: { light: 'file:../../icons/terradium.svg', dark: 'file:../../icons/terradium.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Track AI visibility, write and publish articles, and manage plans and the wallet in Terradium',
		defaults: { name: 'Terradium' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: CREDENTIAL_NAME, required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: RESOURCES,
				default: 'content',
			},
			...operationProperties(),
			...toolProperties,
			...perResource(
				(resource, operation) => projectProperty({ resource: [resource], operation }),
				(o) => o.scope !== 'account',
			),
			...perResource(
				(resource, operation) => dryRunProperty({ resource: [resource], operation }),
				isPaidOperation,
			),
			...perResource(
				(resource, operation) => idempotencyProperty({ resource: [resource], operation }),
				isPaidOperation,
			),
			...perResource(
				(resource, operation) => ({
					displayName: 'Split Into Items',
					name: 'splitIntoItems',
					type: 'boolean',
					default: true,
					description:
						'Whether to output one item per row. Off returns the whole response as one item, with any paging cursor.',
					displayOptions: { show: { resource: [resource], operation } },
				}),
				(o) => !!o.listKey,
			),
		],
	};

	methods = {
		loadOptions: { getProjects, getTools },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const credentials = await this.getCredentials(CREDENTIAL_NAME);
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);
		const request: Requester = (options) =>
			this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_NAME, options);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				let tool: string;
				let args: IDataObject;
				let listKey: string | undefined;
				let takesProject: boolean;

				if (resource === 'tool') {
					tool = String(this.getNodeParameter('toolName', i)).trim();
					if (!tool) throw new NodeOperationError(this.getNode(), 'Choose a tool', { itemIndex: i });
					const raw = this.getNodeParameter('toolArguments', i, '{}') as unknown;
					let parsed: unknown = raw;
					if (typeof raw === 'string') {
						try {
							parsed = raw.trim() === '' ? {} : JSON.parse(raw);
						} catch {
							throw new NodeOperationError(this.getNode(), 'Arguments must be valid JSON', {
								itemIndex: i,
							});
						}
					}
					if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
						throw new NodeOperationError(this.getNode(), 'Arguments must be a JSON object', {
							itemIndex: i,
						});
					}
					args = { ...(parsed as IDataObject) };
					takesProject = true;
				} else {
					const op = findOperation(resource, operation);
					if (!op) {
						throw new NodeOperationError(
							this.getNode(),
							`Unknown operation ${resource}/${operation}`,
							{ itemIndex: i },
						);
					}
					tool = op.tool;
					listKey = op.listKey;
					takesProject = op.scope !== 'account';
					const additional = op.extra?.length
						? (this.getNodeParameter('additionalFields', i, {}) as IDataObject)
						: {};
					args = buildArgs(op, (name) => this.getNodeParameter(name, i, ''), additional);
				}

				if (takesProject && args.projectId === undefined) {
					const projectId = String(this.getNodeParameter('projectId', i, '') ?? '').trim();
					if (projectId) args.projectId = projectId;
				}

				const paid = isPaidTool(tool);
				let dryRun = false;
				let idempotencyKey: string | undefined;
				if (paid) {
					dryRun =
						resource === 'tool' && args.dryRun !== undefined
							? args.dryRun === true
							: (this.getNodeParameter('dryRun', i, true) as boolean);
					if (!dryRun) {
						const override = String(this.getNodeParameter('idempotencyKey', i, '') ?? '').trim();
						const bodyKey =
							typeof args.idempotency_key === 'string' ? args.idempotency_key.trim() : '';
						idempotencyKey =
							override || bodyKey || defaultIdempotencyKey(this.getExecutionId(), i, tool);
						const problem = validateIdempotencyKey(idempotencyKey);
						if (problem) throw new NodeOperationError(this.getNode(), problem, { itemIndex: i });
					}
				}

				const result = await callTool(request, baseUrl, { tool, args, dryRun, idempotencyKey });

				const split =
					listKey !== undefined && (this.getNodeParameter('splitIntoItems', i, true) as boolean);
				const rows = split ? splitList(result, listKey!) : [flattenResult(result, { paid, dryRun })];
				for (const json of rows) out.push({ json, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					const json =
						error instanceof TerradiumApiError
							? errorItem(error.info)
							: { error: (error as Error).message };
					out.push({ json, pairedItem: { item: i } });
					continue;
				}
				throw asNodeError(this.getNode(), error, i);
			}
		}
		return [out];
	}
}
