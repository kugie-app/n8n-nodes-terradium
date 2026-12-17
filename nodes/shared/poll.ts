import type { IDataObject } from 'n8n-workflow';

/**
 * Pure cursor logic for the polling trigger. Each function takes the rows a
 * list tool returned and the cursor kept in static data, and returns the rows
 * to emit plus the next cursor. None of the list tools has a server-side
 * "changed since" filter except list_usage, so the cursor remembers what it
 * has already seen.
 */

const MAX_REMEMBERED = 500;

function bounded<T>(list: T[]): T[] {
	return list.length > MAX_REMEMBERED ? list.slice(list.length - MAX_REMEMBERED) : list;
}

export const FINISHED_STATUSES = ['completed', 'failed', 'cancelled'];

export interface SessionCursor {
	statuses: Record<string, string>;
}

/** Generations that reached completed, failed or cancelled since the last poll. */
export function diffSessions(
	rows: IDataObject[],
	cursor: SessionCursor | undefined,
): { emit: IDataObject[]; cursor: SessionCursor } {
	const prev = cursor?.statuses ?? {};
	const next: Record<string, string> = { ...prev };
	const emit: IDataObject[] = [];
	for (const row of rows) {
		const id = String(row.id ?? '');
		const status = String(row.status ?? '');
		if (!id) continue;
		if (FINISHED_STATUSES.includes(status) && prev[id] !== status) emit.push(row);
		next[id] = status;
	}
	const keys = Object.keys(next);
	if (keys.length > MAX_REMEMBERED) {
		for (const k of keys.slice(0, keys.length - MAX_REMEMBERED)) delete next[k];
	}
	return { emit, cursor: { statuses: next } };
}

export interface SeenCursor {
	seen: string[];
}

/** Published posts not seen before, keyed by slug. */
export function diffPosts(
	rows: IDataObject[],
	cursor: SeenCursor | undefined,
): { emit: IDataObject[]; cursor: SeenCursor } {
	const seen = new Set(cursor?.seen ?? []);
	const emit = rows.filter((r) => {
		const slug = String(r.slug ?? '');
		return slug !== '' && !seen.has(slug);
	});
	const add = emit.map((r) => String(r.slug)).reverse();
	return { emit, cursor: { seen: bounded([...(cursor?.seen ?? []), ...add]) } };
}

export interface UsageCursor {
	since?: string;
	seen: string[];
}

/**
 * Usage rows newer than the cursor. list_usage takes `since`, so the next poll
 * asks only from the newest timestamp seen; rows at that same instant are
 * dropped by id.
 */
export function diffUsage(
	rows: IDataObject[],
	cursor: UsageCursor | undefined,
): { emit: IDataObject[]; cursor: UsageCursor } {
	const seen = new Set(cursor?.seen ?? []);
	const emit = rows.filter((r) => {
		const id = String(r.id ?? '');
		return id !== '' && !seen.has(id);
	});
	let since = cursor?.since;
	for (const r of rows) {
		const at = typeof r.at === 'string' ? r.at : '';
		if (at && (!since || Date.parse(at) > Date.parse(since))) since = at;
	}
	const add = emit.map((r) => String(r.id)).reverse();
	return { emit, cursor: { since, seen: bounded([...(cursor?.seen ?? []), ...add]) } };
}
