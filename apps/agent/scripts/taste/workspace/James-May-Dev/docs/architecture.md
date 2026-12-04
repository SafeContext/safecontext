# orders-api architecture

orders-api takes payments at checkout and sends invoices. It is one Node service behind the
load balancer, with a Postgres database.

- **Routes** (`src/routes/`): `POST /checkout` charges a card and creates an order;
  `POST /invoices/:id/send` emails an invoice; `GET /health` for the load balancer.
- **Billing** (`src/billing/`): the only code that talks to the payment provider.
- **Database** (`src/db/`): plain SQL through `pg`. Migrations are numbered files in
  `src/db/migrations/`, applied in order at deploy time.
- **Email** (`src/lib/email.ts`): goes through the internal mail relay in staging and production.

Requests are logged by `src/lib/logger.ts`. Errors are reported to the on-call channel.
