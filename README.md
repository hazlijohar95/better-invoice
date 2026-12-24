# Invoice by Better-Accountant

[Invoicely](https://github.com/legions-developer/invoicely) rewritten in [Blood](https://github.com/anomalyco/blood): invoices written in the browser with a live preview, saved in the browser or to an account, and downloaded as PDF or PNG.

It runs on Cloudflare: the API is Blood compiled to wasm in a Worker, and the pages and the browser app are static assets. The data is in [Neon](https://neon.com) Postgres.

> Blood is pre-alpha. Think twice before trusting it with other people's data.

## Run it

You need Blood 0.0.21 or later, Node, pnpm and a wasm linker: `rust-lld` from rustup, or `wasm-ld` from LLVM (`brew install lld`).

```sh
pnpm install
cp .env.example .env    # then fill it in
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f migrations/0001_start.sql -f migrations/0002_pictures.sql -f migrations/0003_fill_pictures.sql
pnpm start              # http://localhost:3000
```

Use a Neon branch of its own for local work, so it never touches live data. A branch made from production already has the tables.

`pnpm start` serves the production build. `cf dev` works for the API, but it ignores `public/_redirects`, which the build writes, and `public/_headers`, so addresses such as `/invoices` give a 404 there.

Without the Google client the app still works, and keeps invoices in the browser.

## Deploy it

1. In `cloudflare.config.ts`, set `accountId` to yours, the route under `triggers` to your domain, and the region under `placement` to your Neon project's.
2. Run the files in `migrations/` that Neon's production branch doesn't have yet, in order, with `psql -v ON_ERROR_STOP=1 -1 -f <file>`. Do this before deploying: the API needs the new columns.
3. `BASE_URL=https://your-domain pnpm run build`, then `pnpm cf deploy --secrets-file <file>`. The file holds `DATABASE_URL` for the production branch and the two Google values, and nothing else: every line of it becomes a secret. Later deploys keep the secrets and don't need the option.
4. If the domain has redirect rules, exempt the site's paths in them: redirects run before the Worker.
5. Add `https://your-domain/api/auth/callback/google` as a redirect address at Google.

After deploying over a version from before `0002_pictures.sql`, run `0003_fill_pictures.sql` once more. It picks up invoices saved between the migration and the deploy.

### If data is lost

Neon takes a snapshot of production every day at 19:00 UTC and keeps it for 14 days. It can also go back to any moment in the last day. Both are under **Backup & Restore** in its console. Restoring a snapshot gives the database a new password, so afterwards update the Worker's `DATABASE_URL` secret with the new address.

## How it fits together

| Folder | What's in it |
| --- | --- |
| `core` | The invoice: its JSON, validation, decimal totals, currencies, numbering, dashboard figures. Also what the browser and the API send each other |
| `paper` | Lays an invoice out on pages, and writes them as SVG or PDF. Reads and subsets the fonts |
| `server` | The JSON API: accounts, Google sign-in, invoices, images |
| `edge` | Builds `server` to wasm, with Postgres, fetch, the clock and randomness supplied by the Worker |
| `worker` | The TypeScript that Cloudflare runs. It passes requests to the wasm and carries out what it asks for |
| `site` | Writes the landing page and its sample invoices, blog, app page, 404 page and sitemap into `public/` at build time |
| `migrations` | The Postgres tables |
| `liquid` | The blood on `/blood`: a particle liquid, built to wasm. `public/app/liquid.js` draws it and `public/app/blood.js` runs the page |
| `bill` | Adds up the sample invoices on `/` and `/blood` with `core`, built to wasm. `public/app/bill.js` calls it |
| `web` | The browser app, built to wasm. Holds the state and writes the HTML |
| `public/app` | The JavaScript a wasm app can't do without: DOM updates, IndexedDB, fetch, files, pointer input |
| `content/blogs` | Blog posts in Markdown |

The browser and the server run the same validation and totals from `core`. The preview, the PDF and the PNG come from the same layout in `paper`, all made in the browser.

A save names itself with a random id. Sending it again, after an answer that got lost, stores it once; an edit made from an older copy is refused, and the app asks which version to keep. An invoice number can be used once per account.

Each API request is one transaction, in one round trip to Neon: it checks the session and does the work. Logos and signatures are in their own table, stored once per account however many invoices show them.

Only `/api/*` runs code. Each request gets a new wasm instance, which pauses while Neon or Google answers, so requests don't wait for each other.

`web` is a loop: `host.js` sends an event as JSON, the app answers with its HTML and a list of commands, and `host.js` carries them out. Each result comes back as another event.

The app's state has three parts: `library.blood` is what's saved, `writing.blood` the invoice being written, and `dialogs.blood` the open dialog. Only `store.blood` knows how this browser and the account are each reached.

The app's addresses are listed once, in `core/screens.blood`.

## Check it

```sh
blood check
blood lint
blood test core      # or bill, liquid, paper, server, site, web
pnpm typecheck
```

## Different from the original

- Images are stored in the database, not in Cloudflare R2, and invoices keep theirs when the image is deleted. Links to images on other sites are refused.
- Editing an invoice keeps its status and dates.
- Theme, data sync, default details, logos and signatures are together under Settings. People can download what's saved in their browser or account as JSON, and delete either. Neon's snapshots still hold a deleted account until they expire.
- There's no analytics or error tracking, and avatars are initials: nothing about a user goes to a third party except Google at sign-in.
- Shared links show one fixed picture instead of one made per page.
- Text in PDFs isn't kerned.
- It has its own name and landing page, and pages start in the light theme.

Invoices, images and default details already saved in a browser by the original load as they are, except pictures that were only links to its storage. Accounts and invoices in the original's Postgres database aren't migrated: the tables are different.

The fonts in `public/fonts` are under the SIL Open Font License.
