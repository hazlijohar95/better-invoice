# Invoice by Better-Accountant

Write an invoice in the browser, see it as you type, and download it as PDF or PNG. Add what you spend, and see which bills are due and where the money goes. Read your profit, balance sheet and cash flow, and check your books against your bank. It's saved in the browser, or in your account if you sign in. A vault keeps the receipts and contracts that go with it.

It's [Invoicely](https://github.com/legions-developer/invoicely) rewritten in [Blood](https://github.com/anomalyco/blood), which compiles to wasm for both the browser and the server. It runs on a Cloudflare Worker, with [Neon](https://neon.com) Postgres and R2.

> Blood is pre-alpha. Think twice before trusting it with other people's data.

## Start

You need [Blood](https://github.com/anomalyco/blood), Node, pnpm, `psql`, and a wasm linker: rustup's `rust-lld`, or `brew install lld`. `workspace.blood` names the version of Blood, which `blood` fetches by itself.

```sh
pnpm install
cp .env.example .env    # set DATABASE_URL to an empty Neon branch, never production
pnpm tables             # makes the tables
pnpm start              # builds, then serves http://localhost:3000
```

Skip `pnpm tables` on a branch made from production: it has them already. Without the Google keys nobody can sign in, and everything else works, saved in the browser.

After a change, stop `pnpm start` and run it again. `cf dev` is only good for the API: it ignores `_redirects` and `_headers`, so pages such as `/invoices` give a 404.

## Check

```sh
pnpm check              # everything below, in order

blood check             # types, in a few seconds
blood test core         # one package; without a name, all of them
pnpm typecheck          # the Worker's TypeScript
pnpm run build
pnpm test               # the built Worker, against a real Postgres
```

## Where things are

| Folder | What's in it |
| --- | --- |
| `core` | The invoice itself: its JSON, validation, totals, currencies, numbering. Shared by the browser and the server |
| `paper` | Lays an invoice out on pages, as SVG or PDF |
| `web` | The browser app: its state, and the HTML it writes |
| `public/app` | The JavaScript and CSS around it: DOM updates, IndexedDB, files |
| `server` | The API: accounts, invoices, documents, keys, webhooks, MCP |
| `edge`, `worker` | `edge` builds `server` to wasm. `worker` is the TypeScript that runs it on Cloudflare |
| `migrations` | The Postgres tables |
| `site`, `content` | The landing page and API guide, written into `public/` by the build |
| `bill`, `liquid` | Two small wasm modules: the landing page's sums, and the liquid on `/blood` |
| `office` | Bundles the viewers for Word, Excel and PowerPoint files |
| `tests` | Tests of the Worker, and of the browser's storage |

Some places to start:

- **A screen:** its address is in `core/screens.blood`, its view in `web/`, made of the pieces in `web/kit.blood`.
- **An API route:** `ROUTES` in `server/api.blood`.
- **How an invoice looks:** `paper/standard.blood`.
- **Colours and spacing:** the top of `public/app/style.css`.

## Read more

- [How it works](docs/architecture.md), and the rules to keep when changing it
- [Deploying, and getting lost data back](docs/deploy.md)
- [Using the API, webhooks and MCP](content/developers.md), also at `/developers`
- [How agents get into an account](content/auth.md), also at `/auth.md`
- [What's different from Invoicely](docs/differences.md)

## Licenses of what's included

The fonts in `public/fonts` are under the SIL Open Font License. OpenMono is cut down to Latin, Greek, Cyrillic and common symbols; Noto Sans KR to Korean letters, converted to TrueType outlines. pdf.js is under Apache 2.0 and [Extend's viewers](https://www.extend.ai/ui) are under MIT: the build puts their licenses in `public/app/pdf` and `public/app/office/licenses`.
