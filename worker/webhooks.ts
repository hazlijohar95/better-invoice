// Sends webhooks what changed. `server/webhooks.blood` notes each change and says which webhooks to
// tell, and a message on the queue is the id of one. Everything else is in the webhook's row, so a
// message that comes twice, late or never does no harm: `next_at` lets one run at a time send to it, in
// order, and `received` says where to go on.
import { env, waitUntil } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";

/** How many changes one run sends, and how long the other side may take over each. */
const PAGE = 20;
const ANSWER_MS = 10_000;
/** How long a run has a webhook to itself: more than a page can take, and less than `retryDelay` in the config. */
const LEASE_MS = 240_000;
/** How long the database may take to answer. */
const WAIT_MS = 10_000;
/** After a failure we wait as long as it has been failing already, between these two. */
const MIN_RETRY_MS = 60_000;
const MAX_RETRY_MS = 6 * 60 * 60 * 1000;
/** After this long without a success we give up, until its owner turns it on again. */
const GIVE_UP_MS = 3 * 24 * 60 * 60 * 1000;
/** How long changes are kept. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** The most messages a queue takes in one go. */
const SEND_SIZE = 100;

type Hook = { id: string; url: string; secret: string; received: number; failingSince: number | null; lease: number };
type Change = { number: number; kind: string; documentId: string; eventId: string | null; createdAt: number };

const encoder = new TextEncoder();

/** Asks for these webhooks to be sent to, without holding up the request that changed something. */
export function ring(ids: string[]): void {
	// If it fails, the next change or the daily job makes up for it.
	waitUntil(send(ids).catch((error) => console.error(`queueing webhooks: ${error}`)));
}

async function send(ids: string[]): Promise<void> {
	for (let i = 0; i < ids.length; i += SEND_SIZE) await env.WEBHOOKS.sendBatch(ids.slice(i, i + SEND_SIZE).map((body) => ({ body })));
}

/** Sends to each of these webhooks what it doesn't have yet. */
export async function deliver(ids: readonly string[]): Promise<void> {
	await Promise.all([...new Set(ids)].map(deliverTo));
}

async function deliverTo(id: string): Promise<void> {
	const found = await take(id);
	if (!found) return;
	const { hook, changes } = found;
	let received = hook.received;
	for (const change of changes) {
		const problem = await post(hook, change);
		if (problem) return putOff(hook, received, problem);
		received = change.number;
	}
	if (await finish(hook, received)) await env.WEBHOOKS.send(id);
}

/** The webhook and its next changes, unless it's gone, off, to be tried later, or being sent to already. */
async function take(id: string): Promise<{ hook: Hook; changes: Change[] } | undefined> {
	const sql = neon(env.DATABASE_URL);
	const now = Date.now();
	const lease = now + LEASE_MS;
	const [hooks, rows] = await sql.transaction(
		[
			sql.query("UPDATE webhooks SET next_at = $3 WHERE id = $1 AND next_at <= $2 RETURNING url, secret, received, failing_since", [id, now, lease]),
			sql.query(
				`SELECT number, kind, invoice_id, event_id, c.created_at FROM changes c JOIN webhooks w ON w.user_id = c.user_id
				WHERE w.id = $1 AND c.number > w.received ORDER BY number LIMIT ${PAGE}`,
				[id],
			),
		],
		{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
	);
	const row = hooks?.[0];
	if (!row || !rows) return undefined;
	return {
		hook: { id, url: row.url, secret: row.secret, received: Number(row.received), failingSince: row.failing_since === null ? null : Number(row.failing_since), lease },
		// Postgres's large integers come as text.
		changes: rows.map((c) => ({ number: Number(c.number), kind: c.kind, documentId: c.invoice_id, eventId: c.event_id, createdAt: Number(c.created_at) })),
	};
}

/** Sends one change, signed as https://www.standardwebhooks.com says. Gives what went wrong, or "". */
async function post(hook: Hook, change: Change): Promise<string> {
	const { number, kind, documentId, eventId, createdAt } = change;
	const about = kind.startsWith("purchase.") ? "purchaseId" : kind.startsWith("adjustment.") ? "adjustmentId" : kind.startsWith("statement.") ? "statementId" : kind.startsWith("preset.") ? "presetId" : kind.startsWith("books.") ? "month" : "invoiceId";
	// The same as `GET /api/changes` gives.
	const body = JSON.stringify({
		type: kind,
		timestamp: new Date(createdAt).toISOString().replace(/\.\d+Z$/, "Z"),
		data: { number, invoiceId: null, purchaseId: null, adjustmentId: null, statementId: null, presetId: null, month: null, eventId, [about]: documentId },
	});
	// It stays the same when a change is sent again.
	const id = `${hook.id}-${number}`;
	const at = String(Math.floor(Date.now() / 1000));
	try {
		const reply = await fetch(hook.url, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"User-Agent": "Invoice-Webhooks/1",
				"webhook-id": id,
				"webhook-timestamp": at,
				"webhook-signature": `v1,${await sign(hook.secret, `${id}.${at}.${body}`)}`,
			},
			body,
			// Another address isn't the one its owner entered.
			redirect: "manual",
			signal: AbortSignal.timeout(ANSWER_MS),
		});
		await reply.body?.cancel();
		return reply.ok ? "" : `It answered ${reply.status}.`;
	} catch (error) {
		return error instanceof Error && error.name === "TimeoutError" ? `It didn't answer within ${ANSWER_MS / 1000} seconds.` : "It couldn't be reached.";
	}
}

async function sign(secret: string, text: string): Promise<string> {
	const bytes = Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
	const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text)))));
}

/** Notes what it took and lets go of it. Whether there's more by now. */
async function finish(hook: Hook, received: number): Promise<boolean> {
	const [row] = await neon(env.DATABASE_URL).query(
		`UPDATE webhooks SET next_at = 0, received = $3, failing_since = NULL, problem = '',
			sent_at = CASE WHEN received < $3 THEN $4 ELSE sent_at END
		WHERE id = $1 AND next_at = $2
		RETURNING received < (SELECT max(number) FROM changes c WHERE c.user_id = webhooks.user_id) AS more`,
		[hook.id, hook.lease, received, Date.now()],
		{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
	);
	return row?.more === true;
}

/** Notes what it took before it failed, and comes back later or gives up. */
async function putOff(hook: Hook, received: number, problem: string): Promise<void> {
	const now = Date.now();
	const took = received > hook.received;
	const since = took ? now : (hook.failingSince ?? now);
	const off = now - since >= GIVE_UP_MS;
	const wait = Math.min(Math.max(now - since, MIN_RETRY_MS), MAX_RETRY_MS);
	await neon(env.DATABASE_URL).query(
		`UPDATE webhooks SET next_at = $3, received = $4, failing_since = $5, problem = $6, sent_at = COALESCE($7, sent_at)
		WHERE id = $1 AND next_at = $2`,
		// A little early, so that the message below never finds it closed.
		[hook.id, hook.lease, off ? null : now + wait - 5000, received, since, problem, took ? now : null],
		{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
	);
	if (!off) await env.WEBHOOKS.send(hook.id, { delaySeconds: Math.ceil(wait / 1000) });
}

/** Once a day: webhooks whose message got lost, and what's too old to keep: changes, and what agents asked. */
export async function catchUp(now: number): Promise<void> {
	const sql = neon(env.DATABASE_URL);
	const [, , late] = await sql.transaction(
		[
			sql.query("DELETE FROM changes WHERE created_at < $1", [now - KEEP_MS]),
			// They hold an email address that someone else may have given.
			sql.query("DELETE FROM claims WHERE ends_at < $1", [now]),
			sql.query("SELECT id FROM webhooks WHERE next_at <= $1 AND received < (SELECT max(number) FROM changes c WHERE c.user_id = webhooks.user_id)", [now]),
		],
		{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
	);
	await send((late ?? []).map((row) => row.id));
}
