import type { IDataObject, INodeProperties, INodePropertyOptions } from 'n8n-workflow';

import { isPaidTool } from '../shared/api';

/**
 * One table describes every operation: which tool it calls, whether it takes a
 * project, which array to split into items, and its fields. The node's
 * properties and the request arguments are both generated from it, so they
 * cannot disagree.
 *
 * Tools deliberately absent: get_overview, list_actions and list_gaps exist
 * over MCP but are not on the REST allowlist (apps/api internal/mcp/rest.go),
 * so a REST call to them returns 404. "Call Any Tool" reaches anything that
 * is added to the allowlist later.
 */

export type Scope = 'project' | 'account' | 'optional';

type FieldKind = 'string' | 'number' | 'boolean' | 'options' | 'list';

export interface FieldDef {
	/** The tool argument name. */
	arg: string;
	/** The n8n parameter name (defaults to arg). Same name means same definition. */
	param?: string;
	displayName: string;
	kind: FieldKind;
	required?: boolean;
	description: string;
	placeholder?: string;
	options?: INodePropertyOptions[];
	default?: string | number | boolean;
	/** Extra displayOptions.show conditions, e.g. { mode: ['seed'] }. */
	showWhen?: Record<string, string[]>;
}

export interface OperationDef {
	resource: string;
	value: string;
	name: string;
	action: string;
	description: string;
	tool: string;
	scope: Scope;
	listKey?: string;
	fields?: FieldDef[];
	/** Optional fields, grouped in an "Additional Fields" collection. */
	extra?: FieldDef[];
	notice?: string;
}

const FORMAT_OPTIONS: INodePropertyOptions[] = [
	{ name: 'Automatic', value: '' },
	{ name: 'Comparison', value: 'comparison' },
	{ name: 'How To', value: 'how_to' },
	{ name: 'Listicle', value: 'listicle' },
];

const limit = (max: number, def: number): FieldDef => ({
	arg: 'limit',
	displayName: 'Limit',
	kind: 'number',
	default: def,
	description: `Max number of results to return (Terradium caps this at ${max})`,
});

export const OPERATIONS: OperationDef[] = [
	// Project
	{
		resource: 'project',
		value: 'getMany',
		name: 'Get Many',
		action: 'Get many projects',
		description: 'List the projects this key can act on',
		tool: 'list_projects',
		scope: 'account',
		listKey: 'projects',
	},
	{
		resource: 'project',
		value: 'getAccount',
		name: 'Get Account',
		action: 'Get the account',
		description: 'Get the account, its wallet summary and what is free or paid',
		tool: 'get_account',
		scope: 'account',
	},

	// Visibility
	{
		resource: 'visibility',
		value: 'listPrompts',
		name: 'List Tracked Questions',
		action: 'List tracked questions',
		description: 'List the questions tracked in AI answers for a project',
		tool: 'list_prompts',
		scope: 'project',
		listKey: 'prompts',
		extra: [
			limit(100, 50),
			{
				arg: 'offset',
				displayName: 'Offset',
				kind: 'number',
				default: 0,
				description: 'How many rows to skip, for paging',
			},
			{
				arg: 'search',
				displayName: 'Search',
				kind: 'string',
				description: 'Only questions containing this text',
			},
			{
				arg: 'status',
				param: 'promptStatus',
				displayName: 'Status',
				kind: 'options',
				default: '',
				options: [
					{ name: 'Any', value: '' },
					{ name: 'Active', value: 'active' },
					{ name: 'Archived', value: 'archived' },
				],
				description: 'Only questions with this status',
			},
			{
				arg: 'topic',
				displayName: 'Topic',
				kind: 'string',
				description: 'Only questions in this topic, by name',
			},
		],
	},
	{
		resource: 'visibility',
		value: 'runSample',
		name: 'Run Sample',
		action: 'Run a visibility sample',
		description:
			'Paid: ask every active tracked question on the configured AI engines now (charged per answer)',
		tool: 'run_sample',
		scope: 'project',
	},

	// Content
	{
		resource: 'content',
		value: 'listSessions',
		name: 'List Generations',
		action: 'List article generations',
		description: 'Recent article generations and their status; a completed one has a contentId',
		tool: 'list_sessions',
		scope: 'project',
		listKey: 'sessions',
		extra: [limit(100, 20)],
	},
	{
		resource: 'content',
		value: 'listPosts',
		name: 'List Posts',
		action: 'List published posts',
		description: 'Published articles, newest first',
		tool: 'list_posts',
		scope: 'project',
		listKey: 'posts',
		extra: [limit(100, 20)],
	},
	{
		resource: 'content',
		value: 'getPost',
		name: 'Get Post',
		action: 'Get a published post',
		description: "Get one published article's markdown by slug",
		tool: 'get_post',
		scope: 'project',
		fields: [
			{
				arg: 'slug',
				displayName: 'Slug',
				kind: 'string',
				required: true,
				description: "The post's slug, from List Posts",
			},
		],
	},
	{
		resource: 'content',
		value: 'generateDraft',
		name: 'Generate Draft',
		action: 'Generate an article draft',
		description: 'Paid: start writing an article; it is written in the background',
		tool: 'generate_draft',
		scope: 'project',
		fields: [
			{
				arg: 'title',
				displayName: 'Title',
				kind: 'string',
				required: true,
				description: 'Working title, or the question you want to win in AI answers',
			},
		],
		extra: [
			{
				arg: 'keywords',
				displayName: 'Keywords',
				kind: 'list',
				description: 'Comma-separated keywords to cover',
			},
			{
				arg: 'format',
				displayName: 'Format',
				kind: 'options',
				default: '',
				options: FORMAT_OPTIONS,
				description: 'Article format',
			},
			{
				arg: 'promptId',
				displayName: 'Tracked Question ID',
				kind: 'string',
				description: 'Tracked question this article targets, for citation lift attribution',
			},
		],
	},
	{
		resource: 'content',
		value: 'generateForGap',
		name: 'Generate for Gap',
		action: 'Generate an article for a visibility gap',
		description: 'Paid: write an article aimed at one tracked question where the project is weak',
		tool: 'generate_for_gap',
		scope: 'project',
		fields: [
			{
				arg: 'promptId',
				param: 'gapPromptId',
				displayName: 'Tracked Question ID',
				kind: 'string',
				required: true,
				description: 'The tracked question to write for, from List Tracked Questions',
			},
		],
		extra: [
			{
				arg: 'format',
				displayName: 'Format',
				kind: 'options',
				default: '',
				options: FORMAT_OPTIONS,
				description: 'Article format; Automatic infers it from the question',
			},
		],
	},
	{
		resource: 'content',
		value: 'publishNow',
		name: 'Publish Now',
		action: 'Publish an article now',
		description: 'Publish a finished article immediately; it becomes public',
		tool: 'publish_now',
		scope: 'project',
		notice: 'This makes the article public right away. There is no dry run for publishing.',
		fields: [
			{
				arg: 'contentId',
				displayName: 'Content ID',
				kind: 'string',
				required: true,
				description: 'The contentId of a completed generation, from List Generations',
			},
		],
	},

	// Plan
	{
		resource: 'plan',
		value: 'getMany',
		name: 'Get Many',
		action: 'Get many plans',
		description: 'List the editorial calendars of a project',
		tool: 'list_plans',
		scope: 'project',
		listKey: 'plans',
	},
	{
		resource: 'plan',
		value: 'listItems',
		name: 'List Items',
		action: 'List plan items',
		description: 'The scheduled articles in one plan',
		tool: 'list_plan_items',
		scope: 'project',
		listKey: 'items',
		fields: [
			{
				arg: 'planId',
				displayName: 'Plan ID',
				kind: 'string',
				required: true,
				description: "The plan's ID, from Get Many",
			},
		],
	},
	{
		resource: 'plan',
		value: 'setStatus',
		name: 'Set Status',
		action: 'Set a plan status',
		description: 'Move a plan between draft, active, completed and archived',
		tool: 'set_plan_status',
		scope: 'project',
		notice:
			'Activating a plan makes Terradium write and charge for each of its articles on its date.',
		fields: [
			{
				arg: 'planId',
				displayName: 'Plan ID',
				kind: 'string',
				required: true,
				description: "The plan's ID, from Get Many",
			},
			{
				arg: 'status',
				param: 'planStatus',
				displayName: 'Status',
				kind: 'options',
				required: true,
				default: 'draft',
				options: [
					{ name: 'Active', value: 'active' },
					{ name: 'Archived', value: 'archived' },
					{ name: 'Completed', value: 'completed' },
					{ name: 'Draft', value: 'draft' },
				],
				description: 'Only an active plan feeds the scheduler',
			},
		],
	},
	{
		resource: 'plan',
		value: 'startKeywordJob',
		name: 'Start Keyword Research',
		action: 'Start keyword research',
		description: 'Paid: research and cluster keywords; one cluster becomes one article',
		tool: 'start_keyword_job',
		scope: 'project',
		fields: [
			{
				arg: 'mode',
				displayName: 'Mode',
				kind: 'options',
				required: true,
				default: 'seed',
				options: [
					{ name: 'From Seed Keywords', value: 'seed' },
					{ name: 'From a Domain', value: 'domain' },
				],
				description: 'Expand from keywords you supply, or mine a site\'s existing rankings',
			},
			{
				arg: 'seeds',
				displayName: 'Seed Keywords',
				kind: 'list',
				required: true,
				description: 'Comma-separated seed keywords',
				showWhen: { mode: ['seed'] },
			},
			{
				arg: 'domain',
				displayName: 'Domain',
				kind: 'string',
				required: true,
				placeholder: 'example.com',
				description: 'The domain to mine',
				showWhen: { mode: ['domain'] },
			},
		],
		extra: [
			{
				arg: 'limit',
				param: 'keywordLimit',
				displayName: 'Keyword Limit',
				kind: 'number',
				default: 0,
				description: 'How many keywords to discover before clustering (0 uses the default)',
			},
			{
				arg: 'locationCode',
				displayName: 'Location Code',
				kind: 'number',
				default: 0,
				description:
					'DataForSEO location code; 0 uses the brand profile country or the deployment default',
			},
			{
				arg: 'languageCode',
				displayName: 'Language Code',
				kind: 'string',
				placeholder: 'en',
				description: 'Language of the keywords, e.g. en or ID; empty uses the brand profile',
			},
		],
	},
	{
		resource: 'plan',
		value: 'getKeywordJob',
		name: 'Get Keyword Research',
		action: 'Get keyword research',
		description: 'Progress of a keyword job and, once completed, its clusters',
		tool: 'get_keyword_job',
		scope: 'project',
		fields: [
			{
				arg: 'jobId',
				displayName: 'Job ID',
				kind: 'string',
				required: true,
				description: 'The jobId from Start Keyword Research',
			},
		],
	},
	{
		resource: 'plan',
		value: 'planFromKeywordJob',
		name: 'Create Plan From Keyword Research',
		action: 'Create a plan from keyword research',
		description: 'Paid: turn a completed keyword job into a draft editorial calendar with headlines',
		tool: 'plan_from_keyword_job',
		scope: 'project',
		fields: [
			{
				arg: 'jobId',
				displayName: 'Job ID',
				kind: 'string',
				required: true,
				description: 'The jobId from Start Keyword Research',
			},
		],
		extra: [
			{
				arg: 'name',
				displayName: 'Plan Name',
				kind: 'string',
				description: 'What to call the plan',
			},
			{
				arg: 'planType',
				displayName: 'Plan Type',
				kind: 'options',
				default: '',
				options: [
					{ name: 'Default (30 Days)', value: '' },
					{ name: '14 Days', value: '14-day' },
					{ name: '30 Days', value: '30-day' },
					{ name: 'Every Cluster', value: 'all' },
				],
				description: 'How long the plan runs',
			},
			{
				arg: 'startDate',
				displayName: 'Start Date',
				kind: 'string',
				placeholder: '2027-01-04',
				description: 'YYYY-MM-DD; defaults to today (UTC)',
			},
			{
				arg: 'includeWeekends',
				displayName: 'Include Weekends',
				kind: 'boolean',
				default: false,
				description: 'Whether to schedule on Saturdays and Sundays too',
			},
			{
				arg: 'includeClusters',
				displayName: 'Include Clusters',
				kind: 'list',
				description: 'Comma-separated cluster IDs to schedule; empty considers every cluster',
			},
			{
				arg: 'excludeClusters',
				displayName: 'Exclude Clusters',
				kind: 'list',
				description: 'Comma-separated cluster IDs never to schedule',
			},
		],
	},
	{
		resource: 'plan',
		value: 'generateItem',
		name: 'Generate Item',
		action: 'Generate a plan item',
		description: 'Paid: write the article one calendar row calls for',
		tool: 'generate_plan_item',
		scope: 'project',
		fields: [
			{
				arg: 'itemId',
				displayName: 'Item ID',
				kind: 'string',
				required: true,
				description: "The plan item's ID, from List Items",
			},
		],
	},

	// Wallet
	{
		resource: 'wallet',
		value: 'get',
		name: 'Get',
		action: 'Get the wallet',
		description: 'Balance, monthly spend cap and prices',
		tool: 'get_wallet',
		scope: 'account',
	},
	{
		resource: 'wallet',
		value: 'getPrices',
		name: 'Get Prices',
		action: 'Get prices',
		description: 'The price of every paid step',
		tool: 'get_prices',
		scope: 'account',
	},
	{
		resource: 'wallet',
		value: 'listUsage',
		name: 'List Usage',
		action: 'List usage',
		description: 'What the account spent: one row per paid action, newest first',
		tool: 'list_usage',
		scope: 'optional',
		listKey: 'usage',
		extra: [
			limit(200, 50),
			{
				arg: 'all_projects',
				param: 'allProjects',
				displayName: 'All Projects',
				kind: 'boolean',
				default: false,
				description: 'Whether to include every project on the account, not just the chosen one',
			},
			{
				arg: 'tool',
				param: 'usageTool',
				displayName: 'Tool',
				kind: 'string',
				placeholder: 'generate_draft',
				description: 'Only rows for this tool',
			},
			{
				arg: 'since',
				displayName: 'Since',
				kind: 'string',
				placeholder: '2026-12-01',
				description: 'From this date or RFC 3339 time',
			},
			{
				arg: 'until',
				displayName: 'Until',
				kind: 'string',
				description: 'Up to (not including) this date or time',
			},
			{
				arg: 'before',
				displayName: 'Before (Page Cursor)',
				kind: 'string',
				description: 'The _next_before value from the previous page',
			},
		],
	},
];

export const RESOURCES: INodePropertyOptions[] = [
	{ name: 'Content', value: 'content' },
	{ name: 'Plan', value: 'plan' },
	{ name: 'Project', value: 'project' },
	{ name: 'Tool', value: 'tool' },
	{ name: 'Visibility', value: 'visibility' },
	{ name: 'Wallet', value: 'wallet' },
];

export function findOperation(resource: string, operation: string): OperationDef | undefined {
	return OPERATIONS.find((o) => o.resource === resource && o.value === operation);
}

function paramName(f: FieldDef): string {
	return f.param ?? f.arg;
}

function fieldProperty(f: FieldDef, show?: Record<string, string[]>): INodeProperties {
	const p: INodeProperties = {
		displayName: f.displayName,
		name: paramName(f),
		type: f.kind === 'list' ? 'string' : f.kind,
		default: f.default ?? (f.kind === 'number' ? 0 : f.kind === 'boolean' ? false : ''),
		description: f.description,
	};
	if (f.required) p.required = true;
	if (f.placeholder) p.placeholder = f.placeholder;
	if (f.options) p.options = f.options;
	if (f.kind === 'number') p.typeOptions = { minValue: 0 };
	if (show) p.displayOptions = { show: { ...show, ...(f.showWhen ?? {}) } };
	return p;
}

function operationOption(o: OperationDef): INodePropertyOptions {
	return { name: o.name, value: o.value, action: o.action, description: o.description };
}

/** Generates the node's resource, operation and field properties. */
export function operationProperties(): INodeProperties[] {
	const props: INodeProperties[] = [];
	const resources = [...new Set(OPERATIONS.map((o) => o.resource))];
	for (const resource of resources) {
		const ops = OPERATIONS.filter((o) => o.resource === resource).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		const firstOperation = ops[0]?.value ?? '';
		props.push({
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: { show: { resource: [resource] } },
			options: ops.map(operationOption),
			default: firstOperation,
		});
	}

	for (const op of OPERATIONS) {
		const show = { resource: [op.resource], operation: [op.value] };
		if (op.notice) {
			props.push({
				displayName: op.notice,
				name: `${op.resource}${op.value}Notice`,
				type: 'notice',
				default: '',
				displayOptions: { show },
			});
		}
		for (const f of op.fields ?? []) props.push(fieldProperty(f, show));
		if (op.extra?.length) {
			props.push({
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show },
				options: op.extra.map((f) => fieldProperty(f)),
			});
		}
	}
	return props;
}

function toList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter((v) => v !== '');
	if (typeof value !== 'string') return [];
	return value
		.split(',')
		.map((v) => v.trim())
		.filter((v) => v !== '');
}

/**
 * Builds a tool's arguments from the node's parameters. Empty optional values
 * are left out so the server applies its own defaults.
 */
export function buildArgs(
	op: OperationDef,
	getParam: (name: string) => unknown,
	additional: IDataObject,
): IDataObject {
	const args: IDataObject = {};
	const put = (f: FieldDef, value: unknown, optional: boolean) => {
		if (f.kind === 'list') {
			const list = toList(value);
			if (list.length || !optional) args[f.arg] = list;
			return;
		}
		if (value === undefined || value === null) return;
		if (optional) {
			if (f.kind === 'string' || f.kind === 'options') {
				if (String(value).trim() === '') return;
			}
			if (f.kind === 'number' && Number(value) === 0 && f.arg !== 'offset') return;
			if (f.kind === 'boolean' && value === false) return;
		}
		args[f.arg] = typeof value === 'string' ? value.trim() : value;
	};

	for (const f of op.fields ?? []) {
		if (f.showWhen) {
			const visible = Object.entries(f.showWhen).every(([k, vals]) =>
				vals.includes(String(getParam(k))),
			);
			if (!visible) continue;
		}
		put(f, getParam(paramName(f)), false);
	}
	for (const f of op.extra ?? []) {
		const name = paramName(f);
		if (name in additional) put(f, additional[name], true);
	}
	return args;
}

export function isPaidOperation(op: OperationDef): boolean {
	return isPaidTool(op.tool);
}
