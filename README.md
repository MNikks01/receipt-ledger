# Receipt Ledger

Employees send a photo of a receipt on WhatsApp. You get a balanced ledger entry with the right French account and the VAT that can really be deducted. If a receipt would lose its VAT because the company's name is not on it, the employee is told at once, while it can still be fixed. An accountant approves every entry, then downloads a file with the columns of the French FEC.

![receipt-ledger demo](docs/demo.gif)

**Not tax advice.** The VAT rules cover common expenses in mainland France, as read on 20 December 2026. Your accountant has the last word.

## Features

- **WhatsApp intake:** a photo or PDF becomes a receipt. A text becomes a note on it, such as who was at lunch. A photo sent as a reply takes the place of the earlier one. Only registered employees are heard; anyone else gets no answer.
- **Reading:** with `ANTHROPIC_API_KEY`, Claude reads the photo. Without it, or when Claude fails, OCR (Tesseract) and rules on your own server do, and no photo is sent to a model.
- **Checks on both:** each VAT line must match its rate, and the lines must add up to the total. What does not agree goes to a person and is never guessed.
- **Duplicates:** the same file, or the same shop, day and total, is held until a person says it is a separate purchase.
- **Entries:** expense, VAT (445660) and the amount owed to the employee, numbered without gaps. What you see before approving is what is booked.
- **Export:** each approved entry goes into one file, once, with the 18 columns of [article A47 A-1 of the LPF](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000027804775).

| Expense                       | Account        | VAT deducted                                                                                    |
| ----------------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| Meal, meal with guests        | 625600, 625700 | All, if the bill names the company. Up to €150 before tax, the customer may [write it on][bill] |
| Motorway toll, parking ticket | 625100         | All, if the receipt names the company. The customer may [write it on][bill]                     |
| Hotel for staff               | 625600         | [None][hotel]                                                                                   |
| Train, plane, taxi            | 625100         | [None][transport]                                                                               |
| Fuel                          | 606100         | [80% for a passenger car][fuel], all for a utility vehicle, with an invoice that names you      |
| Supplies, post                | 606400, 626000 | All, with an invoice that names the company                                                     |
| Any of them, card slip only   | as above       | None: the slip shows no VAT                                                                     |

[bill]: https://bofip.impots.gouv.fr/doctrine/BOI-TVA-DECLA-30-20-20-20
[hotel]: https://bofip.impots.gouv.fr/doctrine/BOI-TVA-DED-30-30-10
[transport]: https://bofip.impots.gouv.fr/doctrine/BOI-TVA-DED-30-30-30
[fuel]: https://bofip.impots.gouv.fr/doctrine/BOI-TVA-DED-30-30-40

| Endpoint                               | Auth             | Purpose                                                                 |
| -------------------------------------- | ---------------- | ----------------------------------------------------------------------- |
| `GET`, `POST /webhooks/whatsapp`       | Meta's signature | Handshake, and messages. Safe against redelivery                        |
| `GET`, `PUT /v1/company`               | API key          | Name, SIREN, WhatsApp number ID, account for money owed to employees    |
| `GET`, `POST /v1/employees`            | API key          | `{name, phone, code, vehicle}`. The same phone number again updates it  |
| `DELETE /v1/employees/:id`             | API key          | Stop taking messages from them                                          |
| `POST /v1/receipts`                    | API key          | Upload `{employeeId, file, note}` (base64, up to 5 MB). Safe to retry   |
| `GET /v1/receipts?status&limit&offset` | API key          | Receipts, newest first                                                  |
| `GET /v1/receipts/:id`, `/:id/file`    | API key          | What was read, the entry it would make and why; the photo               |
| `PUT /v1/receipts/:id`                 | API key          | Correct it                                                              |
| `POST /v1/receipts/:id/approve`        | API key          | Book it. `{allowDuplicate}` for a separate purchase that looks the same |
| `POST /v1/receipts/:id/reject`         | API key          | `{reason}`, which the employee gets on WhatsApp                         |
| `GET`, `POST /v1/exports`              | API key          | What waits and past exports; put everything that waits into a new one   |
| `GET /v1/exports/:id/file`             | API key          | The ledger file                                                         |
| `GET /v1/categories`                   | API key          | Kinds of expense and their accounts                                     |
| `GET /healthz`, `/readyz`, `/metrics`  | no               | Liveness, readiness (Postgres; fails while draining), Prometheus        |

Each API key is one company and sees only its own data. Another company's receipts return 404.

**Frontend:** built, because an accountant has to see the photo next to the entry before approving it. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own: deploy it behind SSO or a VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

For WhatsApp, create a Meta app with the Cloud API, set the three `WHATSAPP_` values in `.env`, and point its webhook (field `messages`) at `https://<your api>/webhooks/whatsapp`. Enter the phone number ID under Settings.

To try it without a Meta account, a script plays Meta and the employee's phone:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --wait
# in Settings: any company with SIREN 900000001 and WhatsApp ID 100200300, and an employee with +33 6 12 34 56 78
pnpm install && node apps/api/demo/whatsapp.ts apps/api/demo/receipts/meal.jpg "Déjeuner avec Mme Petit, cliente"
```

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
scripts/smoke.sh http://localhost:3000 rcpt_...                              # against the stack, with a key made for it
cd apps/web && pnpm e2e                                                      # Playwright, against the demo stack
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK, tesseract.js, unpdf
  src/modules/whatsapp/     webhook and intake, Meta client, replies (outbox)
  src/modules/receipts/     reading.ts (accounts and checks), parse.ts (text to fields), ocr.ts, pdf.ts, run.ts (one receipt, start to end)
  src/modules/ledger/       vat.ts (what can be deducted), entry.ts (lines and the file), exports
  src/modules/company/, llm/, auth/, health/
  src/worker.ts             reads receipts and sends replies
  demo/                     sample receipts and the stand-in for Meta
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, webhooks, the answers of Meta and Claude, and every API response the web app reads. Money is kept in whole cents. An entry stores its total and its VAT, and the lines are derived from them, so it can't be out of balance.

**Operations:**

- **Queue:** Postgres rows claimed with `SKIP LOCKED` and a lease, so workers can be added and a dead worker's receipt is picked up again. A result is stored once.
- **Failures:** downloads, Claude calls, OCR and PDFs all have a time limit. A busy or unreachable service is tried again with backoff, up to 3 times. Then OCR takes over from Claude, or a person from both.
- **No double booking:** messages are stored by WhatsApp id, so a redelivery changes nothing. Approvals and exports lock the company's row: five clicks make one entry, and an entry is in one export.
- **Database pool:** `DB_POOL_MAX` is 10 per process. Keep (API + worker replicas) × 10 below Postgres `max_connections` (100 by default, so up to 9 processes).
- **Shutdown:** SIGTERM fails readiness, drains requests, hands unfinished receipts back to the queue, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every service.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, receipts piling up, many receipts that need a person, refused replies and failing Claude calls. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts. Photos are in the database, so a backup holds them too.

**Security:** webhooks need Meta's HMAC signature over the raw body, compared in constant time. The WhatsApp token is only sent to Meta's own hosts, without following redirects. A file's type comes from its bytes, not from what the sender claims. API keys are random, stored as SHA-256 hashes and shown once. Rate limits apply per IP, and per key for uploads. Receipts and notes are treated as data, never as instructions, and shown as text. Tabs, line breaks and leading formula signs are removed from the ledger file. CORS allows only `CORS_ORIGINS` (none by default). Credential headers and query strings stay out of the logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. With an Anthropic key, the whole photo goes to Claude, including any name on it. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API and worker on the host, Postgres in Docker, MacBook, k6 for 45 s, OCR without a model): 100,000 receipts in the database, 2,000 of them for the company under test. 20 accountants list, open and approve receipts while 20 WhatsApp messages and 2 new photos arrive per second. That is 4,815 requests at 105 req/s with 0 failures. p95 was 28 ms for the list, 13 ms for one receipt, 25 ms for an approval, 17 ms for a message and 23 ms for an upload. A photo was read within 1.5 s at p95, part of it waiting for the next poll.

## Tradeoffs

- **Not run live:** Meta and Claude were each tested against a stand-in, so no real message was sent, and Claude's prompt and quality are unproven.
- **Not tested on real receipts:** OCR reads the eight sample pictures in `apps/api/demo/receipts`, which are drawn, flat and sharp. Crumpled or faded paper will send more to a person. **The planned pilot was not done.**
- **A file, not Pennylane's API:** its API can take entries, but it needs the ids of each company's journals and accounts and does not stop duplicates. The export file is the safe first step.
- **Not a full FEC:** the file uses the FEC's columns but holds the expense journal only.
- **The company's address is not checked:** the tax rule wants name and address on the receipt. The app looks for the name.
- **One kind of expense for each receipt:** a hotel bill with breakfast, whose VAT can partly be deducted, has to be split by hand.
- **Euros and mainland France only.** A receipt in another currency goes to a person. Money the employee paid is assumed; company cards are not covered.
- **Late replies can fail:** WhatsApp allows free text only for 24 hours after the employee's last message. A later rejection needs an approved template; until then the receipt shows that the reply was not sent.
- **An approved entry can't be undone here.** Correct it in the accounting software, like any booked entry.
- **No pgvector and no Redis:** nothing is searched by meaning, and one Postgres table is enough as a queue.
