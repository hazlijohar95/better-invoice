# Deploying

## The first time

1. In `cloudflare.config.ts`, set `accountId` to yours, the route under `triggers` to your domain, and the region under `placement` to your Neon project's.
2. Make the bucket and the queue: `pnpm cf r2 buckets create` for `invoicely-documents`, and `pnpm cf queues create` for `invoicely-webhooks`.
3. Add `https://your-domain/api/auth/callback/google` as a redirect address at Google.
4. If the domain has redirect rules, exempt the site's paths in them: redirects run before the Worker.

## Every time

1. Run the files in `migrations/` that the production branch doesn't have yet, in order, just before deploying:

   ```sh
   psql "<production address>" -v ON_ERROR_STOP=1 -1 -f migrations/<file>
   ```

2. Build with the site's address, which search engines and social networks read, and deploy:

   ```sh
   BASE_URL=https://your-domain pnpm run build
   pnpm cf deploy --secrets-file <file>
   ```

   The file holds `DATABASE_URL` for production, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and nothing else: every line of it becomes a secret. Later deploys keep the secrets and don't need the option.

Three migrations need care:

- `0003_fill_pictures.sql`: when the version you replace is from before `0002`, run it once more after deploying. It picks up invoices saved in between.
- `0007_fill_events.sql` drops two columns that the version before it still used, so deploy right after it.
- `0013_account_ids.sql` changes the keys that the version before it adds invoices and events by. That version can't add any once this has run, so deploy right after it.

## If data is lost

Neon takes a snapshot of production every day at 19:00 UTC and keeps it for 14 days. It can also go back to any moment in the last day. Both are under **Backup & Restore** in its console.

Going back also brings back what was deleted since: API keys, sessions, connected apps and webhooks that someone removed work again. So after either one:

1. Run the files in `migrations/` that are newer than the data.
2. Log everyone out, and take away all access given to programs:

   ```sql
   BEGIN;
   DELETE FROM sessions;
   DELETE FROM api_keys;
   DELETE FROM connections;
   DELETE FROM claims;
   DELETE FROM webhooks;
   COMMIT;
   ```

3. After a snapshot, update the Worker's `DATABASE_URL` secret, since the database has a new password. The site doesn't work until then, so do this last.
4. Tell people to log in again, make new API keys, connect their apps and add their webhooks again.

Accounts, invoices and shared links that were deleted since are back too. The database can't tell which, so ask people to check theirs. Taking away every link would also break the ones that customers still use.
