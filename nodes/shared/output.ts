import type { IDataObject } from 'n8n-workflow';

function isObject(value: unknown): value is IDataObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

const BILLING_FIELDS = ['charged', 'price_usd', 'balance_after_usd', 'usage_id', 'replayed'] as const;

/**
 * Lifts a paid tool's `billing` block (and a dry run's `dryRun` block) into
 * flat fields next to the result, so an IF or Set node can read them without
 * digging: billing_charged, billing_price_usd, billing_balance_after_usd,
 * billing_usage_id, billing_replayed; dry_run_allowed, dry_run_price_usd, ...
 *
 * `paid` with `dryRun` false always emits the billing fields (null when the
 * server sent no block), so downstream nodes see a stable shape.
 */
export function flattenResult(
	result: unknown,
	opts: { paid?: boolean; dryRun?: boolean } = {},
): IDataObject {
	if (!isObject(result)) {
		return { result: result as IDataObject[keyof IDataObject] };
	}
	const { billing, dryRun, ...rest } = result;
	const out: IDataObject = { ...rest };

	if (isObject(billing) || (opts.paid && !opts.dryRun)) {
		const b = isObject(billing) ? billing : {};
		for (const f of BILLING_FIELDS) {
			out[`billing_${f}`] = b[f] ?? null;
		}
		if (b.comped !== undefined) out.billing_comped = b.comped;
	}

	if (isObject(dryRun) || (opts.paid && opts.dryRun)) {
		const d = isObject(dryRun) ? dryRun : {};
		const err = isObject(d.error) ? d.error : undefined;
		const details = err && isObject(err.details) ? err.details : undefined;
		out.dry_run = true;
		out.dry_run_allowed = d.allowed ?? null;
		out.dry_run_would_consume = d.wouldConsume ?? null;
		out.dry_run_price_usd = d.price_usd ?? null;
		out.dry_run_balance_usd = d.balance_usd ?? null;
		out.dry_run_error_code = err?.code ?? null;
		out.dry_run_error_message = err?.message ?? null;
		if (details?.topup_url) out.dry_run_topup_url = details.topup_url;
	}
	return out;
}

/**
 * Turns a list result into one item per row. `listKey` names the array
 * (posts, sessions, ...). Other top-level fields that matter for paging, such
 * as next_before or totalCount, are copied onto every row with a leading
 * underscore so a loop can read them.
 */
export function splitList(result: unknown, listKey: string): IDataObject[] {
	if (!isObject(result)) return [flattenResult(result)];
	const rows = result[listKey];
	if (!Array.isArray(rows)) return [flattenResult(result)];
	const meta: IDataObject = {};
	for (const [k, v] of Object.entries(result)) {
		if (k !== listKey && (typeof v !== 'object' || v === null)) meta[`_${k}`] = v;
	}
	return rows.map((row) => (isObject(row) ? { ...row, ...meta } : { value: row, ...meta }));
}
