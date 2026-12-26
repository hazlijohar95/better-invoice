// The API's connection to Cloudflare and Neon. The API itself is Blood, in `server/`; `edge/` builds it to
// `api.wasm`, which calls the functions in `host` below. It also runs for `/.well-known/`, the
// webhooks' queue and once a day. Everything else is a file in `public/`, served without running this.
import { env } from "cloudflare:workers";
import { neon, NeonDbError, type FullQueryResults } from "@neondatabase/serverless";
import api from "./api.wasm";
import { catchUp, deliver, ring } from "./webhooks.ts";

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
	| { Google: { url: string; form: string; token: string } }
	| { Page: { url: string } }
	| { Store: { name: string; size: number; head: number } }
	| { Drop: { names: string[] } }
	| { Deliver: { webhooks: string[] } };

/** Room for an invoice with the largest logo and signature the app takes. */
const MAX_BODY = 2 * 1024 * 1024;
/** What programs without a key send is small. */
const MAX_OPEN_BODY = 16 * 1024;
/**
 * The most commas in a body. The API needs memory for each value between them, a hundred times what `{},`
 * takes, and it reads the body before it knows who sent it. A picture has none.
 */
const MAX_COMMAS = 200_000;
/** How long Postgres or Google may take to answer. */
const WAIT_MS = 10_000;

/** The largest page an app may have to say who it is, and how long that may take. */
const MAX_PAGE = 64 * 1024;
const PAGE_MS = 5_000;
/** How long a file may take to arrive. */
const UPLOAD_MS = 600_000;
/** How the API says which kept file to answer with. */
const FILE_HEADER = "X-File";
/** The most files R2 deletes in one go. */
const DROP_SIZE = 1000;
/** How old a file without a document has to be before it's swept up. Its row may still be coming. */
const STRAY_MS = 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export default {
	async fetch(request) {
		if (await isCrowding(request)) return Response.json({ error: "rate_limited", message: "Too many registrations from here. Wait a minute." }, { status: 429, headers: { "Retry-After": "60" } });
		if (await isTooMuch(request)) return refuse(429, "This API key or app is used too often. Wait a minute.", { "Retry-After": "60" });
		// A file goes to R2 without passing through the API, which only says where to.
		if (isFile(request)) return handle(request, new Uint8Array());
		const body = await read(request, /^\/api\/(oauth|agent)\//.test(new URL(request.url).pathname) ? MAX_OPEN_BODY : MAX_BODY);
		if (body && (await isTrading(request, body))) return Response.json({ error: "rate_limited", error_description: "New tokens are asked for too often. Wait a minute." }, { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
		if (!body || hasTooMany(body)) return refuse(413, "This is too large. Try a smaller logo or signature, or fewer lines.");
		return handle(request, body);
	},
	async queue({ messages }) {
		await deliver(messages.map((m) => m.body));
	},
	async scheduled({ scheduledTime }) {
		await catchUp(scheduledTime);
		await sweep(scheduledTime - STRAY_MS);
	},
} satisfies ExportedHandler<unknown, string>;

function refuse(status: number, message: string, headers?: Record<string, string>): Response {
	return Response.json({ code: String(status), message }, { status, headers });
}

/** A token of a connected app, and in it the id of the connection, which all of its tokens have. */
const APP_TOKEN = /^(?:bat_(?:read|write)|bar|bas)_([0-9a-f]{32})[0-9a-f]{32}$/;

/** What each way of asking for new tokens shows. A code isn't among them: it works once. */
const SHOWN: Record<string, string> = {
	refresh_token: "refresh_token",
	"urn:ietf:params:oauth:grant-type:jwt-bearer": "assertion",
	"urn:workos:agent-auth:grant-type:claim": "claim_token",
};

/** What a key or token is counted by: a hash, so that it's handed to nothing else, or the app's connection. */
async function counted(token: string): Promise<string> {
	const connection = APP_TOKEN.exec(token)?.[1];
	return connection ?? hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
}

/** Whether a program goes over the number of requests its key, or its connection, may make. People in a browser aren't counted. */
async function isTooMuch(request: Request): Promise<boolean> {
	const shown = request.headers.get("Authorization");
	if (!shown) return false;
	// The API takes `bearer` in any case and with more spaces or tabs, and each way of writing it mustn't have a count of its own.
	const key = shown.replace(/^bearer\s+/i, "");
	return !(await env.KEY_LIMIT.limit({ key: await counted(key) })).success;
}

/** Whether an app asks for new tokens too often. Each is a row in the database until it ends. */
async function isTrading(request: Request, body: Uint8Array): Promise<boolean> {
	if (new URL(request.url).pathname !== "/api/oauth/token") return false;
	const form = new URLSearchParams(decoder.decode(body));
	const token = form.get(SHOWN[form.get("grant_type") ?? ""] ?? "");
	return token !== null && !(await env.TOKEN_LIMIT.limit({ key: await counted(token) })).success;
}

/** Whether someone has us ask other servers too often. */
async function isAsking(request: Request): Promise<boolean> {
	const from = request.headers.get("CF-Connecting-IP");
	return from !== null && !(await env.ASK_LIMIT.limit({ key: network(from) })).success;
}

/** Whether someone registers agents too often. It takes no key and no session, so it's counted by where it comes from. */
async function isCrowding(request: Request): Promise<boolean> {
	const from = request.headers.get("CF-Connecting-IP");
	if (!from || !new URL(request.url).pathname.startsWith("/api/agent/")) return false;
	return !(await env.AGENT_LIMIT.limit({ key: network(from) })).success;
}

/** An IPv4 address, or the first half of an IPv6 one: whoever has one of those has all that start the same. */
function network(address: string): string {
	if (!address.includes(":")) return address;
	const [start = "", end] = address.split("::");
	const groups = start ? start.split(":") : [];
	if (end !== undefined) {
		const last = end ? end.split(":") : [];
		while (groups.length + last.length < 8) groups.push("0");
		groups.push(...last);
	}
	return groups.slice(0, 4).join(":");
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function isFile(request: Request): boolean {
	return request.body !== null && request.headers.get("Content-Type") === "application/octet-stream";
}

function hasTooMany(body: Uint8Array): boolean {
	let commas = 0;
	for (const byte of body) if (byte === 0x2c) commas++;
	return commas > MAX_COMMAS;
}

/** The body, or nothing as soon as it turns out to be larger than `most`. */
async function read(from: Request | Response, most = MAX_BODY): Promise<Uint8Array | undefined> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of from.body ?? []) {
		size += part.length;
		if (size > most) return undefined;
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
			answer = encoder.encode(JSON.stringify(await carryOut(JSON.parse(text(at, size)), request)));
			return answer.length;
		}),
		cf_take: (at: number, size: number) => {
			bytes(at, size).set(answer);
			// It can be many megabytes, and the API needs more now to read it.
			answer = new Uint8Array();
		},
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
		headers: ["Origin", "Cookie", "Authorization", "Content-Type", "MCP-Protocol-Version", "Mcp-Method", "Mcp-Name"]
			.map((name) => [name, request.headers.get(name)])
			.filter(([, value]) => value)
			.map(([name, value]) => `${name}: ${value}\r\n`)
			.concat(isFile(request) ? `X-File-Size: ${Number(request.headers.get("Content-Length")) || 0}\r\n` : "")
			.join(""),
		origin: url.origin,
		googleId: env.GOOGLE_CLIENT_ID ?? "",
		googleSecret: env.GOOGLE_CLIENT_SECRET ?? "",
	};
	await WebAssembly.promising(wasm.cf_handle)(...put(encoder.encode(JSON.stringify(head))), ...put(body));
	if (!response) return refuse(500, "Error Occurred!");
	const file = response.headers.get(FILE_HEADER);
	return file === null ? response : withFile(request, response, file);
}

async function carryOut(ask: Ask, request: Request): Promise<object> {
	if ("Sql" in ask) return runQueries(ask.Sql.queries);
	// A sign-in asks Google twice, and the form is the first.
	if ("Google" in ask) return ask.Google.form && (await isAsking(request)) ? { body: null } : askGoogle(ask.Google);
	if ("Page" in ask) return (await isAsking(request)) ? { body: null } : readPage(ask.Page.url);
	if ("Store" in ask) return storeFile(ask.Store, request);
	if ("Drop" in ask) await dropFiles(ask.Drop.names);
	else ring(ask.Deliver.webhooks);
	return {};
}

/** Streams the request's body to R2, and gives its first bytes in base64 and its SHA-256 in hex. */
async function storeFile({ name, size, head }: { name: string; size: number; head: number }, request: Request): Promise<{ head?: string; hash?: string }> {
	if (!request.body) return {};
	const start = new Uint8Array(Math.min(head, size));
	let seen = 0;
	const hash = new crypto.DigestStream("SHA-256");
	const hashing = hash.getWriter();
	// It fails along with the upload, which is dealt with below.
	hash.digest.catch(() => {});
	const watch = new TransformStream<Uint8Array, Uint8Array>({
		async transform(part, out) {
			await hashing.write(part);
			if (seen < start.length) start.set(part.subarray(0, start.length - seen), seen);
			seen += part.length;
			out.enqueue(part);
		},
	});
	// It fails when the body isn't exactly this long, and then R2 keeps nothing.
	const exact = new FixedLengthStream(size);
	try {
		await Promise.all([
			request.body.pipeThrough(watch).pipeTo(exact.writable, { signal: AbortSignal.timeout(UPLOAD_MS) }),
			env.DOCUMENTS.put(name, exact.readable),
		]);
		await hashing.close();
		const sum = new Uint8Array(await hash.digest);
		return { head: btoa(String.fromCharCode(...start)), hash: hex(sum) };
	} catch (error) {
		console.error(`storing a file: ${error}`);
		hashing.abort(error).catch(() => {});
		return {};
	}
}

/** Nothing points at these files any more, so one that stays behind is only logged, and swept up later. */
async function dropFiles(names: string[]): Promise<void> {
	try {
		for (let i = 0; i < names.length; i += DROP_SIZE) await env.DOCUMENTS.delete(names.slice(i, i + DROP_SIZE));
	} catch (error) {
		console.error(`deleting files: ${error}`);
	}
}

/**
 * Deletes the files from before `before` that belong to no document. One is left behind when the
 * Worker stops, or R2 or Postgres doesn't answer, between a file and its row.
 */
async function sweep(before: number): Promise<void> {
	const sql = neon(env.DATABASE_URL);
	const strays: string[] = [];
	/** For each account, how many more of its files have a document than don't. */
	const balance = new Map<string, number>();
	let kept = 0;
	let cursor: string | undefined;
	do {
		const page = await env.DOCUMENTS.list({ cursor });
		cursor = page.truncated ? page.cursor : undefined;
		const names = page.objects.filter((file) => file.uploaded.getTime() < before).map((file) => file.key);
		if (!names.length) continue;
		// A name is `documents/` or `thumbs/`, then the owner's id and the document's.
		const known = await sql.query(
			`SELECT name FROM jsonb_array_elements_text($1::jsonb) AS name
			JOIN documents ON user_id = split_part(name, '/', 2) AND id = split_part(name, '/', 3)`,
			[JSON.stringify(names)],
			{ fetchOptions: { signal: AbortSignal.timeout(WAIT_MS) } },
		);
		const owned = new Set(known.map((row) => row.name));
		kept += owned.size;
		for (const name of names) {
			const owner = name.split("/")[1] ?? "";
			balance.set(owner, (balance.get(owner) ?? 0) + (owned.has(name) ? 1 : -1));
		}
		strays.push(...names.filter((name) => !owned.has(name)));
	} while (cursor);
	// Strays are rare. When most accounts have mostly those, it's the wrong database, or one that lost its rows.
	// Accounts are counted and not files, or one with many strays could stop this for everyone.
	const odd = [...balance.values()].filter((more) => more < 0).length;
	if (odd * 2 > balance.size) throw new Error(`${strays.length} files have no document and only ${kept} do, so none were deleted`);
	console.log(`sweeping up ${strays.length} files, keeping ${kept}`);
	await dropFiles(strays);
}

/** The API's answer with a file from R2 as its body, unless the browser has that file already. */
async function withFile(request: Request, answer: Response, name: string): Promise<Response> {
	const file = await env.DOCUMENTS.get(name, { onlyIf: request.headers });
	if (!file) {
		console.error(`a file is missing: ${name}`);
		return refuse(404, "This file can't be found.");
	}
	const headers = new Headers(answer.headers);
	headers.delete(FILE_HEADER);
	headers.set("ETag", file.httpEtag);
	if (!("body" in file)) return new Response(null, { status: 304, headers });
	headers.set("Content-Length", String(file.size));
	return new Response(file.body, { headers });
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

/** The page of an app, whose address came from outside: nothing goes along with it, and it leads nowhere else. */
async function readPage(url: string): Promise<object> {
	try {
		const reply = await fetch(url, { headers: { Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(PAGE_MS) });
		const body = reply.ok ? await read(reply, MAX_PAGE) : undefined;
		return { body: body ? decoder.decode(body) : null };
	} catch {
		return { body: null };
	}
}
