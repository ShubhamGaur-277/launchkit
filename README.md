# LaunchKit: production-style SaaS starter

![launchkit overview](docs/cover.png)

> **Live demo:** https://launchkit-demo.onrender.com (free hosting: the first visit after a quiet spell can take about a minute to wake up). Runs in offline demo mode with simulated payments. Click **Try the demo** to sign in with a sample account.

A complete, multi-tenant B2B SaaS foundation: secure authentication, teams with roles, Stripe subscriptions with plan limits, a real CRUD feature, an admin dashboard with MRR, Docker and CI. It runs with **zero setup** (embedded Postgres + simulated Stripe) and switches to real Postgres and Stripe test mode with environment variables.

**Stack:** Node.js 22 · TypeScript · Fastify 5 · Drizzle ORM · PostgreSQL (or PGlite) · Stripe · React 19 · React Router · Vite · Vitest · Docker · GitHub Actions

> **Try it without signing up:** start the app and click **Try the demo** on the landing page. The demo is a shared, read-mostly workspace that resets on a schedule.

## Features

**Authentication and security**
- Email + password signup and login. Passwords hashed with **Argon2id**; login timing is equalised so it can't be used to discover which emails have accounts.
- **Server-side sessions** in `httpOnly`, `SameSite=Lax`, `Secure` (in production) cookies. Only a SHA-256 hash of the session token is stored, so a database leak does not leak live sessions. Sessions slide forward while in use, expire server-side, and get a new id on every login (no session fixation).
- **CSRF protection** on every state-changing request: an HMAC token bound to the session (or to a pre-session cookie for the login and signup forms), sent in an `X-CSRF-Token` header.
- **Rate limiting** on login, signup, password reset and password change.
- **Password reset** via single-use, hashed, 1-hour tokens. A reset burns all other outstanding links and signs out every device. In development, emails go to a **local outbox** viewable at `/dev/outbox`.
- **zod validation** on every request body and on the environment config. Security headers via Helmet (CSP, frame-ancestors, nosniff, HSTS in production). Structured JSON logs with request ids and redacted cookies.

**Teams**
- Every user gets a personal workspace; create team organizations and switch between them.
- Invite by email (hashed, 7-day tokens). An invite can only be accepted by the account it was sent to, so a forwarded link is useless to anyone else.
- Roles **owner / admin / member**, enforced on the server. Users outside an org get `404` (not `403`), so org ids can't be probed.

**Billing**
- Plans **Free / Pro / Team** with limits (Free: 2 members and 3 projects; Pro: 10 and 50; Team: 50 and unlimited). Seats count pending invites.
- Stripe Checkout → webhook → subscription. Webhooks are **signature-verified** and **idempotent**: the event id is stored in the same transaction as its effects, so Stripe retries (even out of order) are no-ops.
- **Mock mode** (the default) needs no keys or network: a simulated checkout page builds the event Stripe would send, signs it with a local secret and feeds it through the *same* verification and processing code as real webhooks.
- Limit checks lock the org row (`SELECT … FOR UPDATE`), so concurrent requests can't overshoot a limit.
- Customer portal link in real Stripe mode.

**Product and admin**
- **Projects with tasks** per organization: a small but real CRUD feature with plan limits.
- **Admin dashboard** (seeded platform admin only): MRR/ARR, active and canceled subscriptions, orgs by plan, users, organizations, demo reset.
- **Demo account** with seeded data. It can create projects and try billing, but can't change account settings, invite people or delete orgs. It is reset on an interval, by the admin, or by a scheduler calling `POST /api/demo/reset` with a bearer token.

**Web app:** landing page with pricing, auth pages, app shell with org switcher, projects, members, billing, simulated checkout, settings, account and admin. Responsive, dark-mode aware, labelled form fields with errors wired to `aria-describedby`.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React SPA<br/>React Router]
  end
  subgraph API[Node.js API · Fastify]
    MW[Helmet · rate limit<br/>session cookie · CSRF]
    AUTH[Auth & sessions]
    ORG[Orgs · members · invites]
    PRJ[Projects & tasks]
    BILL[Billing + webhooks]
    ADM[Admin]
  end
  UI -- "/api (same origin, cookies)" --> MW
  MW --> AUTH & ORG & PRJ & BILL & ADM
  AUTH & ORG & PRJ & BILL & ADM -- Drizzle ORM --> DB[(PostgreSQL<br/>or PGlite)]
  BILL -- Checkout / Portal --> STRIPE[Stripe]
  STRIPE -- signed webhook --> BILL
  AUTH -. reset / invite emails .-> OUTBOX[(Dev outbox<br/>swap for SES)]
```

**Request lifecycle:** Helmet sets security headers → the session cookie is hashed and looked up → route-level rate limits apply → the CSRF hook checks mutating requests → handlers validate input with zod, call `requireMembership(orgId, minRole)`, and query through Drizzle. Every query on org data is scoped by org id.

**Billing flow:**

```mermaid
sequenceDiagram
  participant U as Admin user
  participant W as Web app
  participant A as API
  participant S as Stripe (or mock)
  U->>W: Upgrade to Pro
  W->>A: POST /orgs/:id/billing/checkout
  A->>S: create Checkout Session (metadata: orgId, plan)
  S-->>W: redirect to checkout URL
  S->>A: POST /billing/webhook (Stripe-Signature)
  A->>A: verify signature · insert event id (dedupe) · upsert subscription
  W->>A: GET /orgs/:id/billing → Pro, limits raised
```

## Quick start (zero setup)

Requirements: Node.js 22+. No database server, Docker or Stripe account needed.

```bash
npm install
npm run dev            # API on http://localhost:3003, web on http://localhost:5175
```

Open http://localhost:5175 and click **Try the demo**, or sign up. On first start the API applies migrations to an embedded PGlite database in `apps/api/data/` and seeds:

| Account | Email | Password |
| --- | --- | --- |
| Demo user (also the "Try the demo" button) | `demo@launchkit.dev` | `launchkit-demo` |
| Platform admin (dev default) | `admin@launchkit.dev` | `admin-password-123` |

These are fake seed credentials. In production the admin is only created if you set `ADMIN_PASSWORD`.

Password reset and invite emails appear at http://localhost:5175/dev/outbox.

Other commands:

```bash
npm test               # 65 API tests (in-memory PGlite, mock Stripe)
npm run typecheck      # API + web
npm run build          # API (tsc) + web (vite)
npm run db:generate    # new migration after editing apps/api/src/db/schema.ts
npm run db:migrate     # apply migrations
npm run db:seed        # idempotent seed
npm run demo:reset     # restore the demo workspace
```

Configuration lives in `apps/api/.env` (copy `.env.example`); every value has a safe local default.

## Using real PostgreSQL

Set `DATABASE_URL` and the API uses node-postgres instead of PGlite. The same Drizzle migrations run on startup.

```bash
docker compose up -d db
echo 'DATABASE_URL=postgres://launchkit:launchkit@localhost:5432/launchkit' >> apps/api/.env
npm run dev
```

## Using Stripe test mode

1. In the Stripe dashboard (test mode), create two recurring prices for **Pro** and **Team**.
2. Forward webhooks locally: `stripe listen --forward-to localhost:3003/api/billing/webhook`. It prints a `whsec_…` secret.
3. Add to `apps/api/.env`:
   ```
   STRIPE_SECRET_KEY=sk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   STRIPE_PRICE_PRO=price_...
   STRIPE_PRICE_TEAM=price_...
   ```
4. Restart. Upgrades now go through Stripe Checkout (card `4242 4242 4242 4242`), and "Manage in Stripe portal" appears once an org has a customer. Handled events: `checkout.session.completed` and `customer.subscription.created/updated/deleted`.

Setting only one of the two Stripe keys is a startup error, so you can't half-configure billing by accident.

## Security notes

| Concern | How it's handled |
| --- | --- |
| Password storage | Argon2id (`@node-rs/argon2`); min. 10 characters; dummy verification for unknown emails |
| Session theft from a DB leak | Only SHA-256 hashes of session, reset and invite tokens are stored |
| XSS stealing sessions | `httpOnly` cookies, strict CSP (`script-src 'self'`), React escaping |
| CSRF | `SameSite=Lax` plus an HMAC token in a custom header, bound to the session |
| Session fixation | New session id on every login; logout and password reset delete sessions server-side |
| Brute force | Per-IP rate limits on auth routes (`AUTH_RATE_LIMIT_*`); set `TRUST_PROXY=true` behind a load balancer |
| Tenant isolation | Every org route calls `requireMembership`; resources are always queried with `org_id`; tests cover cross-org access |
| Webhook forgery and replay | Stripe signature verification (with timestamp tolerance) + event-id dedupe in the same transaction |
| Account enumeration | Login and forgot-password return the same response for unknown emails. Signup does say "email taken", a usual UX trade-off |
| Secrets | Validated at startup; production refuses to boot with the default `SESSION_SECRET` |

The dev outbox shows every reset link, so it is **off by default in production**. Don't turn it on for a public deployment. Wire an SES/Postmark implementation of the `Mailer` interface instead.

## Deploying (AWS outline)

The Dockerfile builds one image: the API serves the built SPA from the same origin, so cookies stay first-party and no CORS is needed.

```bash
docker compose up --build      # Postgres + app on http://localhost:3003
```

**AWS App Runner (simplest)**
1. Push the image to **ECR**.
2. Create an **RDS PostgreSQL** instance (or Aurora Serverless v2) in a VPC; give App Runner a VPC connector.
3. Store `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_PASSWORD`, Stripe keys and `DEMO_RESET_TOKEN` in **Secrets Manager** and reference them as env vars. Set `NODE_ENV=production`, `HOST=0.0.0.0`, `APP_URL=https://your-domain`, `TRUST_PROXY=true`.
4. Health check path: `/api/health`. Migrations run on boot (they are idempotent).
5. Point the Stripe webhook endpoint at `https://your-domain/api/billing/webhook`.

**ECS Fargate (more control)**: an ALB with an ACM certificate → Fargate service (2+ tasks across AZs) → RDS in private subnets. Same env and secrets. Run migrations as a one-off task (`npm run db:migrate`) before rolling the service, and use an **EventBridge Scheduler** rule to call `POST /api/demo/reset` nightly with the bearer token (set `DEMO_RESET_INTERVAL_HOURS=0`). Logs are JSON on stdout, ready for CloudWatch Logs Insights.

## Project layout

```
.
├── apps/
│   ├── api/                      Fastify + TypeScript API
│   │   ├── drizzle/              SQL migrations (generated by drizzle-kit)
│   │   ├── src/
│   │   │   ├── app.ts            buildApp(): plugins, hooks, error handler, routes, SPA serving
│   │   │   ├── index.ts          entry: config → DB → migrate → seed → listen; schedulers; graceful shutdown
│   │   │   ├── config.ts         zod-validated environment
│   │   │   ├── db/               schema.ts (Drizzle), client.ts (PGlite or node-postgres)
│   │   │   ├── plugins/auth.ts   session resolution, CSRF hook, requireUser/requireAdmin
│   │   │   ├── routes/           auth, account, orgs, invites, projects, billing, admin, dev
│   │   │   ├── services/         sessions, orgs (RBAC), mailer, seed/demo, billing/{plans,provider,service}
│   │   │   ├── lib/              crypto, password hashing, errors, validation
│   │   │   └── scripts/          migrate, seed, demo-reset CLIs
│   │   └── test/                 vitest suites + helpers (cookie-jar client)
│   └── web/                      React 19 + Vite SPA
│       └── src/
│           ├── lib/              api client (CSRF handling), auth context, hooks
│           ├── components/       AppShell (org switcher), UI primitives
│           └── pages/            landing, auth, invite, dev outbox, app/*
├── Dockerfile                    multi-stage, non-root, healthcheck
├── docker-compose.yml            Postgres + app
├── .github/workflows/ci.yml      typecheck · test · build · migrations on Postgres · docker build
└── .env.example
```

## Tests

65 tests across 6 suites run in about 4 seconds against an in-memory PGlite database per file:

- **auth**: signup, cookie flags, hashed storage, duplicate emails, validation, login and logout, session replay after logout, session fixation, expiry, sliding renewal, CSRF (missing, forged, cross-session, pre-session, rotation), rate limiting, Secure cookies in production, config guards, password change signing out other devices.
- **authorization**: org isolation (read and write), cross-org project access through your own org's URL, member/admin/owner permissions, last-owner protection, admin API access.
- **billing**: bad, missing and tampered signatures, idempotent and out-of-order retries, subscription status mapping, unknown events, the mock checkout flow, project limits, concurrent creates.
- **invites**: the full invite → signup → accept flow, wrong-account protection, seat limits (including after a downgrade), duplicates, resend, revoke, expiry.
- **password reset**: no enumeration, full flow, single use, older links invalidated, expiry, password policy.
- **projects and demo**: CRUD with counts, demo login, demo restrictions, demo reset, scheduler token, demo disabled.

## Roadmap

- Email verification and a transactional email provider (SES) behind the `Mailer` interface
- OAuth sign-in (Google, GitHub) and optional TOTP 2FA
- Audit log of security-relevant events, shown in the admin dashboard
- Account deletion and data export (GDPR)
- Seat-based (per-member) pricing and Stripe proration previews
- Playwright end-to-end tests for the web app
- Infrastructure as code (CDK/Terraform) for the App Runner/ECS setup above
