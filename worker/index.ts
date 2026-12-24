// The API's connection to Cloudflare and Neon. The API itself is Blood, in `server/`; `edge/` builds it to
// `api.wasm`, which calls the functions in `host` below. Everything that isn't /api/ is a file in
// `public/`, served without running this.
import { env } from "cloudflare:workers";
import { neon, NeonDbError, type FullQueryResults } from "@neondatabase/serverless";
import api from "./api.wasm";

// JavaScript Promise Integration: wasm calls a function that returns a promise and is parked until
// it settles. TypeScript doesn't describe it yet.
declare global {
	namespace WebAssembly {
		const Suspending: new (f: (at: number, size: number) => Promise<number>) => WebAssembly.ImportValue;
		function promising(f: Handle): (...args: Parameters<Handle>) => Promise<void>;
	}
}

type Handle = (headAt: number, headSize: number, bodyAt: number, bodySize: number) => void;

type Api = {
	memory: WebAssembly.Memory;
	blood_alloc(size: number, align: number): number;
	cf_handle: Handle;
};

/** A database value: a number, text, or neither for null. */
type Cell = { n?: number | null; s?: string | null };

type Ask =
	| { Sql: { queries: { text: string; values: Cell[] }[] } }
	| { Google: { url: string; form: string; token: string } };

/** Room for an invoice with the largest logo and signature the app takes. */
const MAX_BODY = 2 * 1024 * 1024;
/** How long Postgres or Google may take to answer. */
const WAIT_MS = 10_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export default {
	async fetch(request) {
		const body = await read(request);
		if (!body) return refuse(413, "This is too large to save. Try a smaller logo or signature.");
		return handle(request, body);
	},
} satisfies ExportedHandler;

function refuse(status: number, message: string): Response {
	return Response.json({ code: String(status), message }, { status });
}

/** The body, or nothing as soon as it turns out to be larger than `MAX_BODY`. */
async function read(request: Request): Promise<Uint8Array | undefined> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of request.body ?? []) {
		size += part.length;
		if (size > MAX_BODY) return undefined;
		parts.push(part);
	}
	return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** Each request gets its own instance, so nothing of one person's is in memory for the next. */
async function handle(request: Request, body: Uint8Array): Promise<Response> {
	let answer = new Uint8Array();
	let response: Response | undefined;

	const bytes = (at: number, size: number) => new Uint8Array(wasm.memory.buffer, at >>> 0, size >>> 0);
	const text = (at: number, size: number) => decoder.decode(bytes(at, size));
	const host = {
		cf_ask: new WebAssembly.Suspending(async (at, size) => {
			answer = encoder.encode(JSON.stringify(await carryOut(JSON.parse(text(at, size)))));
			return answer.length;
		}),
		cf_take: (at: number, size: number) => bytes(at, size).set(answer),
		cf_now_ms: () => Date.now(),
		cf_random: (at: number, size: number) => void crypto.getRandomValues(bytes(at, size)),
		cf_log: (at: number, size: number) => console.error(text(at, size)),
		cf_reply: (status: number, headersAt: number, headersSize: number, bodyAt: number, bodySize: number) => {
			const headers = new Headers();
			for (const line of text(headersAt, headersSize).split("\r\n")) {
				const colon = line.indexOf(":");
				if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
			}
			response = new Response(bodySize ? bytes(bodyAt, bodySize).slice() : null, { status, headers });
		},
	};
	const wasm = (await WebAssembly.instantiate(api, { env: host })).exports as Api;

	const put = (data: Uint8Array): [number, number] => {
		if (!data.length) return [0, 0];
		const at = wasm.blood_alloc(data.length, 16);
		if (!at) throw new Error("out of memory");
		bytes(at, data.length).set(data);
		return [at, data.length];
	};
	const url = new URL(request.url);
	const head = {
		method: request.method,
		target: url.pathname + url.search,
		// The only ones the API reads.
		headers: ["Host", "Origin", "Cookie", "Content-Type"]
			.map((name) => [name, request.headers.get(name)])
			.filter(([, value]) => value)
			.map(([name, value]) => `${name}: ${value}\r\n`)
			.join(""),
		origin: url.origin,
		googleId: env.GOOGLE_CLIENT_ID ?? "",
		googleSecret: env.GOOGLE_CLIENT_SECRET ?? "",
	};
	await WebAssembly.promising(wasm.cf_handle)(...put(encoder.encode(JSON.stringify(head))), ...put(body));
	return response ?? refuse(500, "Error Occured!");
}

async function carryOut(ask: Ask): Promise<object> {
	return "Sql" in ask ? runQueries(ask.Sql.queries) : askGoogle(ask.Google);
}

/** Values as Postgres writes them, so a document isn't parsed here only to be written out again. */
const asText = { getTypeParser: () => (value: string) => value };
const INTEGERS = [20, 21, 23];

/** Runs the queries as one transaction, in one round trip. */
async function runQueries(queries: { text: string; values: Cell[] }[]): Promise<object> {
	const sql = neon(env.DATABASE_URL, { arrayMode: true, fullResults: true });
	try {
		const found = await sql.transaction(
			queries.map(({ text, values }) => sql.query(text, values.map((v) => v.n ?? v.s ?? null), { types: asText })),
			{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
		);
		return { results: found.map(asResult) };
	} catch (error) {
		return { error: String(error), code: (error instanceof NeonDbError && error.code) || "" };
	}
}

function asResult({ fields, rows, rowCount }: FullQueryResults<true>): object {
	const integer = fields.map((field) => INTEGERS.includes(field.dataTypeID));
	return {
		changes: rowCount ?? 0,
		columns: fields.map((field) => field.name),
		rows: rows.map((row) => row.map((v, i): Cell => (integer[i] && v !== null ? { n: Number(v) } : { s: v }))),
	};
}

async function askGoogle({ url, form, token }: { url: string; form: string; token: string }): Promise<object> {
	const headers = new Headers();
	if (form) headers.set("Content-Type", "application/x-www-form-urlencoded");
	if (token) headers.set("Authorization", `Bearer ${token}`);
	try {
		const reply = await fetch(url, {
			method: form ? "POST" : "GET",
			headers,
			body: form || null,
			signal: AbortSignal.timeout(WAIT_MS),
		});
		return { body: reply.ok ? await reply.text() : null };
	} catch {
		return { body: null };
	}
}
