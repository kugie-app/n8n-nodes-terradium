import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { CREDENTIAL_NAME, normalizeBaseUrl } from '../shared/api';
import type { Requester } from '../shared/api';
import { asNodeError } from '../shared/errors';
import { getProjects } from '../shared/loadOptions';
import type { SeenCursor, SessionCursor, UsageCursor } from '../shared/poll';
import { diffPosts, diffSessions, diffUsage } from '../shared/poll';
import { callTool } from '../shared/transport';

const SOURCES: Record<string, { tool: string; listKey: string }> = {
	generationFinished: { tool: 'list_sessions', listKey: 'sessions' },
	postPublished: { tool: 'list_posts', listKey: 'posts' },
	usageRecorded: { tool: 'list_usage', listKey: 'usage' },
};

export class TerradiumPollTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Terradium Poll Trigger',
		name: 'terradiumPollTrigger',
		icon: { light: 'file:../../icons/terradium.svg', dark: 'file:../../icons/terradium.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description:
			'Starts the workflow when Terradium has something new, by polling. Use it when webhooks are not an option.',
		defaults: { name: 'Terradium Poll Trigger' },
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: CREDENTIAL_NAME, required: true }],
		properties: [
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				required: true,
				options: [
					{
						name: 'Article Generation Finished',
						value: 'generationFinished',
						description: 'A generation reached completed, failed or cancelled (list_sessions)',
					},
					{
						name: 'Post Published',
						value: 'postPublished',
						description: 'A new article is live (list_posts)',
					},
					{
						name: 'Usage Recorded',
						value: 'usageRecorded',
						description: 'A paid action was charged or refunded (list_usage)',
					},
				],
				default: 'generationFinished',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'All Projects',
						name: 'allProjects',
						type: 'boolean',
						default: false,
						description: 'Whether to watch usage across every project on the account (Usage Recorded only)',
					},
					{
						displayName: 'Project Name or ID',
						name: 'projectId',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getProjects' },
						default: '',
						description:
							'The project to watch. Empty uses the key\'s project, which works when the key is locked to one project or the account has one. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: { getProjects },
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const event = this.getNodeParameter('event') as string;
		const source = SOURCES[event];
		if (!source) return null;
		const credentials = await this.getCredentials(CREDENTIAL_NAME);
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);
		const request: Requester = (options) =>
			this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_NAME, options);

		const data = this.getWorkflowStaticData('node') as IDataObject;
		const cursorKey = `cursor_${event}`;
		const cursor = data[cursorKey] as IDataObject | undefined;
		const manual = this.getMode() === 'manual';

		const args: IDataObject = { limit: event === 'usageRecorded' ? 200 : 100 };
		const options = this.getNodeParameter('options', {}) as IDataObject;
		const projectId = String(options.projectId ?? '').trim();
		if (projectId) args.projectId = projectId;
		if (event === 'usageRecorded') {
			if (options.allProjects === true) args.all_projects = true;
			const since = (cursor as UsageCursor | undefined)?.since;
			if (since) args.since = since;
		}

		let result: unknown;
		try {
			result = await callTool(request, baseUrl, { tool: source.tool, args });
		} catch (error) {
			throw asNodeError(this.getNode(), error);
		}
		const rows = ((result as IDataObject)?.[source.listKey] ?? []) as IDataObject[];

		let diff: { emit: IDataObject[]; cursor: IDataObject };
		if (event === 'generationFinished') {
			const d = diffSessions(rows, cursor as SessionCursor | undefined);
			diff = { emit: d.emit, cursor: d.cursor as unknown as IDataObject };
		} else if (event === 'postPublished') {
			const d = diffPosts(rows, cursor as SeenCursor | undefined);
			diff = { emit: d.emit, cursor: d.cursor as unknown as IDataObject };
		} else {
			const d = diffUsage(rows, cursor as UsageCursor | undefined);
			diff = { emit: d.emit, cursor: d.cursor as unknown as IDataObject };
		}

		if (manual) {
			// A test run shows the newest row so the workflow can be built, and
			// leaves the cursor alone.
			const sample = diff.emit.length ? diff.emit : rows;
			return sample.length ? [this.helpers.returnJsonArray(sample.slice(0, 1))] : null;
		}

		const first = cursor === undefined;
		data[cursorKey] = diff.cursor;
		// The first poll only records what already exists, so activating the
		// workflow does not replay history.
		if (first || diff.emit.length === 0) return null;
		return [this.helpers.returnJsonArray(diff.emit)];
	}
}
