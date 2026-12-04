# SQL Server

- `npm run db:migrate` applies `schema.sql`, `queries.sql`, and
  `programmability.sql` in dependency order. The runner serializes concurrent
  deployments and rolls back the migration transaction if a batch fails.
- `npm start` runs the same migrations and validates the required tables,
  views, triggers, and procedures before opening the HTTP port. The service
  does not start in a partially connected state.
- Configure SQL Server connection variables and a stable, random
  `DELTA_SESSION_SECRET` in the deployment environment. Never commit their
  values. Render declares these as secrets; set them in the Render dashboard.
- Migrations preserve existing bookings and do not reconcile historical seat
  counters automatically. Inspect legacy inventory conflicts before changing
  them because the existing counters may include manual allocations.
- Duplicate legacy phone numbers are preserved. Login by phone is accepted only
  when it identifies one account; use email if the number is shared.
- Unpaid bookings are automatically cancelled after their SQL Server expiry
  time. The server worker runs every 15 seconds, cancellation releases the
  held seats, and payment confirmation rejects expired bookings.
