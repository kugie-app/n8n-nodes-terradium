import { randomBytes } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	IHttpRequestOptions,
	IPollFunctions,
	IWebhookFunctions,
} from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { sign } from '../nodes/shared/signature';
import { diffPosts, diffSessions, diffUsage } from '../nodes/shared/poll';
import { TerradiumPollTrigger } from '../nodes/TerradiumPollTrigger/TerradiumPollTrigger.node';
import { MANUAL_CREDENTIAL, TerradiumTrigger } from '../nodes/TerradiumTrigger/TerradiumTrigger.node';
import { API_KEY, BASE_URL, body, mockHttp, node } from './helpers';

const SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const OTHER_SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const WEBHOOK_URL = 'https://n8n.example.com/webhook/abc/webhook';

let workflowSeq = 0;

function webhookCall(opts: {
	params: IDataObject;
	staticData?: IDataObject;
	payload?: IDataObject;
	id?: string;
	ts?: number;
	secret?: string;
	signature?: string;
	workflowId?: string;
	/** The TerradiumApi credential; undefined means none is selected. */
	credential?: IDataObject;
}) {
	const payload = opts.payload ?? {
		type: 'content.generated',
		timestamp: '2026-12-17T10:00:00Z',
		data: { sessionId: 's1' },
	};
	const raw = JSON.stringify(payload);
	const id = opts.id ?? `evt_${randomBytes(8).toString('hex')}`;
	const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
	const signature = opts.signature ?? sign(opts.secret ?? SECRET, id, ts, raw);
	const response = { status: 0, json: undefined as unknown };
	const res = {
		status(code: number) {
			response.status = code;
			return this;
		},
		json(v: unknown) {
			response.json = v;
			return this;
		},
	};
	const staticData = opts.staticData ?? {};
	const workflowId = opts.workflowId ?? `wf-${++workflowSeq}`;
	const ctx = {
		getNodeParameter: (name: string, fallback?: unknown) =>
			name in opts.params ? opts.params[name] : fallback,
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => {
			if (!opts.credential) throw new Error('Node does not have any credentials set');
			return opts.credential;
		},
		getRequestObject: () => ({ rawBody: Buffer.from(raw) }),
		getResponseObject: () => res,
		getHeaderData: () => ({ 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': signature }),
		getBodyData: () => payload,
		getWorkflow: () => ({ id: workflowId }),
		getNode: () => node,
		helpers: { returnJsonArray: (d: IDataObject) => [{ json: d }] },
	} as unknown as IWebhookFunctions;
	return { response, staticData, run: () => new TerradiumTrigger().webhook.call(ctx) };
}

const manual = { setupMode: 'manual', signingSecret: SECRET, events: ['content.generated'], options: {} };

describe('Terradium Trigger webhook', () => {
	it('starts the workflow on a valid signature', async () => {
		const call = webhookCall({ params: manual, id: 'evt_ok' });
		const out = await call.run();
		expect(out.workflowData?.[0]?.[0]?.json).toEqual({
			webhook_id: 'evt_ok',
			type: 'content.generated',
			timestamp: '2026-12-17T10:00:00Z',
			data: { sessionId: 's1' },
		});
	});

	it('answers 401 and does not run the workflow on a bad signature', async () => {
		const call = webhookCall({ params: manual, secret: `whsec_${randomBytes(24).toString('base64')}` });
		const out = await call.run();
		expect(out.workflowData).toBeUndefined();
		expect(out.noWebhookResponse).toBe(true);
		expect(call.response.status).toBe(401);
		expect(call.response.json).toEqual({ error: 'invalid signature: bad_signature' });
	});

	it('answers 401 on a stale timestamp', async () => {
		const call = webhookCall({ params: manual, ts: Math.floor(Date.now() / 1000) - 600 });
		const out = await call.run();
		expect(out.workflowData).toBeUndefined();
		expect(call.response.status).toBe(401);
		expect(call.response.json).toEqual({ error: 'invalid signature: stale_timestamp' });
	});

	it('answers 401 when no secret is configured', async () => {
		const call = webhookCall({ params: { ...manual, signingSecret: '' } });
		await call.run();
		expect(call.response.status).toBe(401);
	});

	it('runs once per webhook-id', async () => {
		const staticData: IDataObject = {};
		const first = await webhookCall({ params: manual, staticData, id: 'evt_dup', workflowId: 'wf-dup' }).run();
		expect(first.workflowData).toBeDefined();
		const again = await webhookCall({ params: manual, staticData, id: 'evt_dup', workflowId: 'wf-dup' }).run();
		expect(again.workflowData).toBeUndefined();
		expect(again.webhookResponse).toEqual({ received: true, duplicate: true });
		// Also deduped when static data was not persisted (same process).
		const fresh = await webhookCall({ params: manual, staticData: {}, id: 'evt_dup', workflowId: 'wf-dup' }).run();
		expect(fresh.workflowData).toBeUndefined();
	});

	it('acknowledges but ignores events that were not selected', async () => {
		const out = await webhookCall({
			params: manual,
			payload: { type: 'wallet.topped_up', timestamp: 't', data: {} },
		}).run();
		expect(out.workflowData).toBeUndefined();
		expect(out.webhookResponse).toEqual({ received: true, ignored: true });
	});

	it('passes test events unless turned off', async () => {
		const payload = { type: 'webhook.test', timestamp: 't', data: {} };
		expect((await webhookCall({ params: manual, payload }).run()).workflowData).toBeDefined();
		const off = await webhookCall({
			params: { ...manual, options: { includeTestEvents: false } },
			payload,
		}).run();
		expect(off.workflowData).toBeUndefined();
	});

	it('uses the credential secret with manual setup on node version 1.1', async () => {
		const params = { setupMode: MANUAL_CREDENTIAL, events: ['content.generated'], options: {} };
		const credential = { apiKey: API_KEY, webhookSigningSecret: SECRET };
		expect((await webhookCall({ params, credential }).run()).workflowData).toBeDefined();

		const wrong = webhookCall({ params, credential: { ...credential, webhookSigningSecret: OTHER_SECRET } });
		await wrong.run();
		expect(wrong.response.status).toBe(401);

		const none = webhookCall({ params });
		await none.run();
		expect(none.response.status).toBe(401);
		expect(none.response.json).toEqual({ error: 'invalid signature: missing_secret' });
	});

	it('keeps using a version 1 node field when it is set, even if the credential has a secret', async () => {
		const credential = { apiKey: API_KEY, webhookSigningSecret: OTHER_SECRET };
		expect((await webhookCall({ params: manual, credential }).run()).workflowData).toBeDefined();
	});

	it('falls back to the credential when a version 1 node field is empty', async () => {
		const params = { ...manual, signingSecret: '' };
		const credential = { apiKey: API_KEY, webhookSigningSecret: SECRET };
		expect((await webhookCall({ params, credential }).run()).workflowData).toBeDefined();
	});

	it('verifies with the stored secret in automatic mode', async () => {
		const params = { setupMode: 'automatic', events: ['content.generated'], options: {} };
		const ok = await webhookCall({ params, staticData: { webhookId: 'w1', webhookSecret: SECRET } }).run();
		expect(ok.workflowData).toBeDefined();
		const missing = webhookCall({ params, staticData: {} });
		await missing.run();
		expect(missing.response.status).toBe(401);
	});
});

function hookCtx(params: IDataObject, staticData: IDataObject, handler: Parameters<typeof mockHttp>[0]) {
	const http = mockHttp(handler);
	const ctx = {
		getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ apiKey: API_KEY, baseUrl: BASE_URL }),
		getNodeWebhookUrl: () => WEBHOOK_URL,
		getWorkflow: () => ({ id: 'wf-9' }),
		getNode: () => node,
		helpers: {
			httpRequestWithAuthentication: (_c: string, o: IHttpRequestOptions) => http.request(o),
		},
	} as unknown as IHookFunctions;
	return { http, ctx };
}

describe('Terradium Trigger subscribe and unsubscribe', () => {
	const methods = new TerradiumTrigger().webhookMethods.default;
	const auto = {
		setupMode: 'automatic',
		events: ['content.published', 'content.failed'],
		options: { projectId: 'p1' },
	};

	it('does nothing in manual mode', async () => {
		const { http, ctx } = hookCtx(manual, {}, () => ({ statusCode: 500 }));
		expect(await methods.checkExists.call(ctx)).toBe(true);
		expect(await methods.create.call(ctx)).toBe(true);
		expect(await methods.delete.call(ctx)).toBe(true);
		expect(http.calls).toHaveLength(0);
	});

	it('creates the endpoint and stores its id and secret', async () => {
		const staticData: IDataObject = {};
		const { http, ctx } = hookCtx(auto, staticData, () => ({
			statusCode: 201,
			body: { endpoint: { id: 'ep_1', url: WEBHOOK_URL }, secret: SECRET },
		}));
		expect(await methods.create.call(ctx)).toBe(true);
		const req = http.calls[0]!.options;
		expect(req.method).toBe('POST');
		expect(req.url).toBe(`${BASE_URL}/api/v1/agent/webhooks`);
		expect(body(req)).toMatchObject({
			url: WEBHOOK_URL,
			events: ['content.published', 'content.failed'],
			projectId: 'p1',
		});
		expect(staticData).toEqual({ webhookId: 'ep_1', webhookSecret: SECRET });
	});

	it('explains how to fall back to manual when the API has no agent webhook routes', async () => {
		const { ctx } = hookCtx(auto, {}, () => ({ statusCode: 404, body: '404 page not found' }));
		await expect(methods.create.call(ctx)).rejects.toThrow(/cannot create webhooks with an agent key/);
	});

	it('checks that the stored endpoint still exists', async () => {
		const staticData: IDataObject = { webhookId: 'ep_1', webhookSecret: SECRET };
		const yes = hookCtx(auto, staticData, () => ({
			statusCode: 200,
			body: { data: [{ id: 'ep_1', url: WEBHOOK_URL }] },
		}));
		expect(await methods.checkExists.call(yes.ctx)).toBe(true);
		expect(yes.http.calls[0]!.options.method).toBe('GET');

		const gone = hookCtx(auto, staticData, () => ({ statusCode: 200, body: { data: [] } }));
		expect(await methods.checkExists.call(gone.ctx)).toBe(false);
		expect(staticData.webhookId).toBeUndefined();
	});

	it('deletes the endpoint and forgets it; a 404 counts as deleted', async () => {
		const staticData: IDataObject = { webhookId: 'ep_1', webhookSecret: SECRET };
		const { http, ctx } = hookCtx(auto, staticData, () => ({ statusCode: 204 }));
		expect(await methods.delete.call(ctx)).toBe(true);
		expect(http.calls[0]!.options).toMatchObject({
			method: 'DELETE',
			url: `${BASE_URL}/api/v1/agent/webhooks/ep_1`,
		});
		expect(staticData).toEqual({});

		const gone: IDataObject = { webhookId: 'ep_2' };
		const g = hookCtx(auto, gone, () => ({ statusCode: 404, body: { error: 'webhook not found', code: 'not_found' } }));
		expect(await methods.delete.call(g.ctx)).toBe(true);
	});
});

describe('Terradium Poll Trigger', () => {
	function pollCtx(params: IDataObject, staticData: IDataObject, result: IDataObject, mode = 'trigger') {
		const http = mockHttp(() => ({ statusCode: 200, body: { result } }));
		const ctx = {
			getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
			getWorkflowStaticData: () => staticData,
			getCredentials: async () => ({ apiKey: API_KEY, baseUrl: BASE_URL }),
			getMode: () => mode,
			getNode: () => node,
			helpers: {
				httpRequestWithAuthentication: (_c: string, o: IHttpRequestOptions) => http.request(o),
				returnJsonArray: (d: IDataObject[]) => d.map((json) => ({ json })),
			},
		} as unknown as IPollFunctions;
		return { http, run: () => new TerradiumPollTrigger().poll.call(ctx) };
	}

	it('seeds on the first poll, then emits newly finished generations', async () => {
		const staticData: IDataObject = {};
		const params = { event: 'generationFinished', options: { projectId: 'p1' } };
		const first = pollCtx(params, staticData, {
			sessions: [
				{ id: 'a', status: 'completed' },
				{ id: 'b', status: 'writing' },
			],
		});
		expect(await first.run()).toBeNull();
		expect(body(first.http.calls[0]!.options)).toEqual({ limit: 100, projectId: 'p1' });

		const second = pollCtx(params, staticData, {
			sessions: [
				{ id: 'c', status: 'failed' },
				{ id: 'a', status: 'completed' },
				{ id: 'b', status: 'completed', contentId: 'c1' },
			],
		});
		const out = await second.run();
		expect(out?.[0]?.map((i) => i.json.id)).toEqual(['c', 'b']);
		expect(await second.run()).toBeNull();
	});

	it('passes the usage cursor as since', async () => {
		const staticData: IDataObject = { cursor_usageRecorded: { since: '2026-12-17T10:00:00Z', seen: ['u1'] } };
		const p = pollCtx({ event: 'usageRecorded', options: { allProjects: true } }, staticData, {
			usage: [
				{ id: 'u2', at: '2026-12-17T11:00:00Z' },
				{ id: 'u1', at: '2026-12-17T10:00:00Z' },
			],
		});
		const out = await p.run();
		expect(body(p.http.calls[0]!.options)).toEqual({
			limit: 200,
			all_projects: true,
			since: '2026-12-17T10:00:00Z',
		});
		expect(out?.[0]?.map((i) => i.json.id)).toEqual(['u2']);
		expect((staticData.cursor_usageRecorded as IDataObject).since).toBe('2026-12-17T11:00:00Z');
	});

	it('shows one sample row in a manual test without moving the cursor', async () => {
		const staticData: IDataObject = {};
		const p = pollCtx({ event: 'postPublished' }, staticData, { posts: [{ slug: 'x' }, { slug: 'y' }] }, 'manual');
		const out = await p.run();
		expect(out?.[0]).toHaveLength(1);
		expect(staticData).toEqual({});
	});

	it('diffs posts and usage by id', () => {
		const posts = diffPosts([{ slug: 'b' }, { slug: 'a' }], { seen: ['a'] });
		expect(posts.emit).toEqual([{ slug: 'b' }]);
		expect(posts.cursor.seen).toEqual(['a', 'b']);
		const sessions = diffSessions([{ id: 'x', status: 'cancelled' }], undefined);
		expect(sessions.emit).toHaveLength(1);
		const usage = diffUsage([], undefined);
		expect(usage).toEqual({ emit: [], cursor: { since: undefined, seen: [] } });
	});
});
