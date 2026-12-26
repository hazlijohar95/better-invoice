import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
	accountId: "9c006d850453ab5c068f5688d138521b",
	worker: {
		name: "invoicely",
		compatibilityDate: "2026-11-17",
		entrypoint,
		// A route, not a custom domain: the domain's redirect rules and DNS records stay as they are.
		triggers: [
			triggers.fetch({ pattern: "better-accountant.com/*", zone: "better-accountant.com" }),
			// Tells webhooks what changed. A run that broke off is tried again after its lease is over.
			triggers.queue({ name: "invoicely-webhooks", maxBatchSize: 5, maxBatchTimeout: 1, maxRetries: 10, retryDelay: 300 }),
			// Sweeps up the vault's files that no document has, and webhooks that were missed, once a day.
			triggers.scheduled({ schedule: "0 20 * * *" }),
		],
		// One address only: sign-in returns to the address it started from, and Google has to know it.
		workersDev: false,
		previewUrls: false,
		// Beside the database: a request may make several trips to it, and the visitor makes one to us.
		placement: { region: "aws:ap-southeast-1" },
		env: {
			DATABASE_URL: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// How often one API key or connected app may be used: 600 times a minute, counted in each of Cloudflare's
			// locations, as the others are.
			KEY_LIMIT: bindings.rateLimit({ namespace: "1001", simple: { limit: 600, period: 60 } }),
			// How often agents may register from one address in a minute.
			AGENT_LIMIT: bindings.rateLimit({ namespace: "1002", simple: { limit: 10, period: 60 } }),
			// How often one connected app may ask for new tokens in a minute. An agent that waits to be let in asks 12 times.
			TOKEN_LIMIT: bindings.rateLimit({ namespace: "1003", simple: { limit: 20, period: 60 } }),
			// How often one address may have us ask Google who signs in, or an app's page who it is, in a minute.
			ASK_LIMIT: bindings.rateLimit({ namespace: "1004", simple: { limit: 30, period: 60 } }),
			// The ids of webhooks that have something to be told.
			WEBHOOKS: bindings.queue<string>({ name: "invoicely-webhooks" }),
			// The vault's files. Nothing but this Worker reaches the bucket.
			DOCUMENTS: bindings.r2({ name: "invoicely-documents" }),
		},
		assets: {
			notFoundHandling: "404-page",
			// Without this a sign-in, which is a page load, would get the 404 page. The others are where
			// apps look for how to connect.
			runWorkerFirst: ["/api/*", "/.well-known/oauth-*"],
		},
		observability: { enabled: true },
	},
});
