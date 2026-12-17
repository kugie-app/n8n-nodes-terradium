import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Standard Webhooks verification (https://www.standardwebhooks.com), matching
 * what Terradium sends (apps/api/internal/webhooks/signing.go):
 *
 *   webhook-id         the event id, also the dedupe key
 *   webhook-timestamp  unix seconds
 *   webhook-signature  space separated "v1,<base64 HMAC-SHA256>" values
 *
 * The signed content is "<id>.<timestamp>.<raw body>", keyed with the base64
 * decoded part of the whsec_ secret. Node's built-in crypto only.
 */

export const SECRET_PREFIX = 'whsec_';
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

export type VerifyFailure =
	| 'missing_secret'
	| 'invalid_secret'
	| 'missing_headers'
	| 'invalid_timestamp'
	| 'stale_timestamp'
	| 'bad_signature';

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure };

export interface VerifyInput {
	secret: string;
	id: string | undefined;
	timestamp: string | undefined;
	signature: string | undefined;
	body: string | Buffer;
	/** Unix seconds; defaults to the current time. */
	now?: number;
	toleranceSeconds?: number;
}

function secretKey(secret: string): Buffer | undefined {
	const trimmed = secret.trim();
	if (!trimmed.startsWith(SECRET_PREFIX)) return undefined;
	const raw = trimmed.slice(SECRET_PREFIX.length);
	if (raw === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return undefined;
	const key = Buffer.from(raw, 'base64');
	return key.length > 0 ? key : undefined;
}

export function sign(secret: string, id: string, timestamp: string, body: string | Buffer): string {
	const key = secretKey(secret);
	if (!key) throw new Error('The signing secret must start with whsec_');
	const mac = createHmac('sha256', key);
	mac.update(`${id}.${timestamp}.`);
	mac.update(body);
	return `v1,${mac.digest('base64')}`;
}

function safeEqual(a: string, b: string): boolean {
	const ab = Buffer.from(a);
	const bb = Buffer.from(b);
	if (ab.length !== bb.length) return false;
	return timingSafeEqual(ab, bb);
}

export function verifySignature(input: VerifyInput): VerifyResult {
	if (!input.secret || input.secret.trim() === '') return { ok: false, reason: 'missing_secret' };
	if (!secretKey(input.secret)) return { ok: false, reason: 'invalid_secret' };
	const id = input.id?.trim();
	const ts = input.timestamp?.trim();
	const header = input.signature?.trim();
	if (!id || !ts || !header) return { ok: false, reason: 'missing_headers' };
	if (!/^\d+$/.test(ts)) return { ok: false, reason: 'invalid_timestamp' };

	const now = input.now ?? Math.floor(Date.now() / 1000);
	const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
	if (Math.abs(now - Number(ts)) > tolerance) return { ok: false, reason: 'stale_timestamp' };

	const expected = sign(input.secret, id, ts, input.body);
	for (const candidate of header.split(/\s+/)) {
		if (safeEqual(candidate, expected)) return { ok: true };
	}
	return { ok: false, reason: 'bad_signature' };
}

/**
 * A bounded list of recently seen webhook ids. Terradium retries a delivery
 * until it gets a 2xx, so the same event can arrive more than once.
 */
export function rememberId(seen: string[], id: string, max = 200): { duplicate: boolean; seen: string[] } {
	if (seen.includes(id)) return { duplicate: true, seen };
	const next = [...seen, id];
	return { duplicate: false, seen: next.length > max ? next.slice(next.length - max) : next };
}
