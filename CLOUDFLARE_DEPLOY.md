# Deploy Delta Travel to Cloudflare Workers

The Worker serves the static site from `Frontend/` and handles `/api/v1/*`
using Cloudflare D1. Uploaded images use the `IMAGES` R2 binding. The runtime
does not require Express, `node:sqlite`, or `mssql`.

## Prerequisites

- Install Node.js and authenticate with `npx wrangler login`.
- Confirm the D1 database ID and Worker name in `wrangler.toml`.
- The Worker name is `3tgstudy`. Its workers.dev address includes the account's
  workers.dev subdomain, so confirm the final URL in the Cloudflare dashboard.
- Create the configured R2 bucket if it does not already exist:

  ```powershell
  npx wrangler r2 bucket create delta-travel-images
  ```

## Update production D1

The configured `delta-travel-db` already contains application records and an
older schema. Apply the versioned additive migration; do not run
`functions/_lib/schema.sql` against this populated database, because
`CREATE TABLE IF NOT EXISTS` does not add columns to existing tables.

```powershell
npx wrangler d1 migrations apply delta-travel-db --remote
```

The migration adds the Worker compatibility fields/tables and preserves the
existing users, tours, schedules, vouchers, and bookings. `seed_public.sql`
contains sample fixtures and must not be applied to production. For local
testing, use an isolated `--persist-to` directory.

## Configure secrets

Configure these values in Cloudflare's secret manager before enabling the
related features. Wrangler prompts for each value; do not put real values in
source files or commit `.dev.vars`.

```powershell
npx wrangler secret put SEPAY_API_KEY --name 3tgstudy
npx wrangler secret put SEPAY_ACCOUNT_NUMBER --name 3tgstudy
```

Enter each value only at Wrangler's prompt or in Cloudflare's secret manager;
do not place secrets in `.env`, source files, command arguments, or chat.
`GROQ_API_KEY` is optional and is needed only for AI features. For a fresh
database with no administrator, add a strong one-time bootstrap token, create
the first administrator, then remove the bootstrap secret:

```powershell
npx wrangler secret put ADMIN_BOOTSTRAP_TOKEN --name 3tgstudy
npx wrangler secret delete ADMIN_BOOTSTRAP_TOKEN --name 3tgstudy
```

Existing accounts use the legacy scrypt hash; after their first successful
Worker login, the password hash is upgraded to PBKDF2.

For local development, create an untracked `.dev.vars` with test-only values.
The repository ignores that file and Wrangler's local `.wrangler/` state.

## Test and deploy

Run local development against an isolated D1 state directory. Apply schema and
reviewed fixtures to that local database before starting `wrangler dev`.

```powershell
npx wrangler deploy --dry-run
npx wrangler dev --local
```

After confirming production D1, R2, and secrets are configured:

```powershell
npx wrangler deploy
```

Do not treat a successful dry run as a production deployment. Confirm the
deployed URL in the Cloudflare dashboard and smoke-test the public API:

- `/` and `/admin.html` load from Worker Assets.
- `/api/v1/health/ready` reports `status: "ok"` and `catalogMode: "d1"`.
- Exercise registration/login, booking, payment webhook, cancellation/refund,
  and scheduled expiry using test credentials and a payment-provider test
  environment before accepting real payments.

The 3D frame files live outside `Frontend/`; the hero may use its static-image
fallback unless those frames are included in the deployed assets.
