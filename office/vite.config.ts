import { defineConfig } from "vite";

/** Bundles the viewers for Office files into `public/app/office/`, for `viewer.js` to import. */
export default defineConfig({
	root: import.meta.dirname,
	base: "/app/office/",
	publicDir: false,
	worker: { format: "es" },
	build: {
		outDir: "../public/app/office",
		emptyOutDir: true,
		target: "es2024",
		// The parsers' wasm alone is larger than the limit that Vite warns about.
		chunkSizeWarningLimit: 20_000,
		rolldownOptions: {
			input: "office/office.js",
			preserveEntrySignatures: "strict",
			output: { entryFileNames: "[name].js" },
		},
	},
});
