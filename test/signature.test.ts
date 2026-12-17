import { createHmac, randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';

import { rememberId, sign, verifySignature } from '../nodes/shared/signature';

const SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const BODY = '{"type":"content.generated","timestamp":"2026-12-17T10:00:00Z","data":{"sessionId":"s1"}}';
const NOW = 1_800_000_000;

/** Independent reference: the Standard Webhooks algorithm, written out. */
function reference(secret: string, id: string, ts: string, body: string): string {
	const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
	return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
}

describe('Standard Webhooks signatures', () => {
	const id = 'evt_0123456789abcdef';
	const ts = String(NOW);

	it('signs like the reference algorithm (and so like Terradium)', () => {
		expect(sign(SECRET, id, ts, BODY)).toBe(reference(SECRET, id, ts, BODY));
	});

	it('accepts a valid signature', () => {
		const signature = reference(SECRET, id, ts, BODY);
		expect(verifySignature({ secret: SECRET, id, timestamp: ts, signature, body: BODY, now: NOW })).toEqual({
			ok: true,
		});
		expect(
			verifySignature({ secret: SECRET, id, timestamp: ts, signature, body: Buffer.from(BODY), now: NOW }),
		).toEqual({ ok: true });
	});

	it('accepts when any of several space separated signatures matches (secret rotation)', () => {
		const old = reference(`whsec_${randomBytes(24).toString('base64')}`, id, ts, BODY);
		const signature = `${old} ${reference(SECRET, id, ts, BODY)}`;
		expect(verifySignature({ secret: SECRET, id, timestamp: ts, signature, body: BODY, now: NOW }).ok).toBe(
			true,
		);
	});

	it('rejects a bad signature, a tampered body and a wrong secret', () => {
		const good = reference(SECRET, id, ts, BODY);
		const flipped = good.slice(0, -2) + (good.endsWith('A=') ? 'B=' : 'A=');
		expect(
			verifySignature({ secret: SECRET, id, timestamp: ts, signature: flipped, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'bad_signature' });
		expect(
			verifySignature({ secret: SECRET, id, timestamp: ts, signature: good, body: `${BODY} `, now: NOW }),
		).toEqual({ ok: false, reason: 'bad_signature' });
		const other = `whsec_${randomBytes(24).toString('base64')}`;
		expect(
			verifySignature({ secret: other, id, timestamp: ts, signature: good, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'bad_signature' });
		expect(
			verifySignature({ secret: SECRET, id: 'evt_other', timestamp: ts, signature: good, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'bad_signature' });
		expect(
			verifySignature({ secret: SECRET, id, timestamp: ts, signature: 'v1,short', body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'bad_signature' });
	});

	it('rejects a stale or future timestamp outside 5 minutes', () => {
		const oldTs = String(NOW - 301);
		const signature = reference(SECRET, id, oldTs, BODY);
		expect(
			verifySignature({ secret: SECRET, id, timestamp: oldTs, signature, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'stale_timestamp' });
		const futureTs = String(NOW + 301);
		expect(
			verifySignature({
				secret: SECRET,
				id,
				timestamp: futureTs,
				signature: reference(SECRET, id, futureTs, BODY),
				body: BODY,
				now: NOW,
			}),
		).toEqual({ ok: false, reason: 'stale_timestamp' });
		const edgeTs = String(NOW - 300);
		expect(
			verifySignature({
				secret: SECRET,
				id,
				timestamp: edgeTs,
				signature: reference(SECRET, id, edgeTs, BODY),
				body: BODY,
				now: NOW,
			}).ok,
		).toBe(true);
	});

	it('rejects missing headers, a malformed timestamp and a bad secret', () => {
		const signature = reference(SECRET, id, ts, BODY);
		expect(
			verifySignature({ secret: SECRET, id: undefined, timestamp: ts, signature, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'missing_headers' });
		expect(
			verifySignature({ secret: SECRET, id, timestamp: '17x', signature, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'invalid_timestamp' });
		expect(verifySignature({ secret: '', id, timestamp: ts, signature, body: BODY, now: NOW })).toEqual({
			ok: false,
			reason: 'missing_secret',
		});
		expect(
			verifySignature({ secret: 'not-a-secret', id, timestamp: ts, signature, body: BODY, now: NOW }),
		).toEqual({ ok: false, reason: 'invalid_secret' });
	});
});

describe('dedupe on webhook-id', () => {
	it('flags a repeated id and keeps the list bounded', () => {
		let seen: string[] = [];
		const first = rememberId(seen, 'evt_1');
		expect(first.duplicate).toBe(false);
		seen = first.seen;
		expect(rememberId(seen, 'evt_1').duplicate).toBe(true);
		for (let i = 0; i < 300; i++) seen = rememberId(seen, `evt_x${i}`, 200).seen;
		expect(seen).toHaveLength(200);
		expect(seen).not.toContain('evt_1');
	});
});
