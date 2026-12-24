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
			// Sweeps up the vault's files that no document has, once a day.
			triggers.scheduled({ schedule: "0 20 * * *" }),
		],
		// One address only: sign-in returns to the address it started from, and Google has to know it.
		workersDev: false,
		previewUrls: false,
		// Beside the database: a request makes one trip to it, and the visitor makes one to us.
		placement: { region: "aws:ap-southeast-1" },
		env: {
			DATABASE_URL: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// The vault's files. Nothing but this Worker reaches the bucket.
			DOCUMENTS: bindings.r2({ name: "invoicely-documents" }),
		},
		assets: {
			notFoundHandling: "404-page",
			// Without this a sign-in, which is a page load, would get the 404 page.
			runWorkerFirst: ["/api/*"],
		},
		observability: { enabled: true },
	},
});
