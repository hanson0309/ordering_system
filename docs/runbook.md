# Operations Runbook

## Local development

From the repository root:

```powershell
npm install
npm run build:api
npm run build:store
npm run build:dashboard
npm test
```

Run the API, customer store, and seller dashboard in separate terminals:

```powershell
npm run dev:api
npm run dev:store
npm run dev:dashboard
```

The local API uses Wrangler's D1 and R2 emulators. Both frontends proxy `/api` to `http://127.0.0.1:8787`.

The platform administrator's **Cloudflare storage** tab reads account-wide R2 storage analytics and D1 database sizes. Set `CLOUDFLARE_ACCOUNT_ID` and the `CLOUDFLARE_USAGE_API_TOKEN` Worker secret to enable it. The token needs **Account Analytics: Read** and **D1 Metadata: Read** on the same Cloudflare account. The production account ID is in `apps/api/wrangler.toml`; add a development value separately when testing locally. Never put the token in a vars block or commit it. R2 shows the latest available bucket metrics and a one-month Standard storage estimate for an existing subscription ($0.015/GB-month until 2027-03-15, then $0.0185/GB-month); D1 Free plan storage stops accepting writes at its limit rather than billing overage. Operations and other services are outside this storage estimate.

To use the WhatsApp settings page locally, add `WHATSAPP_SETTINGS_ENCRYPTION_KEY` to `apps/api/.dev.vars` (this file is git-ignored). Use a random value of at least 32 bytes. In Dashboard → Organization settings, the platform administrator selects a dashboard account and saves its Cloud API configuration. Credentials are encrypted before being saved in D1; every tenant/store owned by the same dashboard account uses that account's configuration.

The customer ordering link is `http://127.0.0.1:5175/upm`.
The seller dashboard link is `http://127.0.0.1:5174/dashboard`.

Store owners can create additional stores from the Dashboard's `店铺管理` tab. Each store receives its own slug, public ordering link, product catalog, orders, and storefront design. A slug uses lowercase letters, numbers, and hyphens.

## Database

Apply local migrations with:

```powershell
npm run db:migrate:local
```

Apply production migrations only after verifying the target database ID and environment:

```powershell
npm --workspace apps/api run db:migrate:remote
```

Never use a client-supplied `tenant_id` for authorization. The active tenant comes from the server-side session and membership check.

## Secrets

Set production secrets with Wrangler. Never commit them, `.dev.vars`, WhatsApp access tokens, or R2 credentials:

```powershell
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 32
$rng.GetBytes($bytes)
$key = [Convert]::ToBase64String($bytes)
$key | npx wrangler secret put WHATSAPP_SETTINGS_ENCRYPTION_KEY --env production
$rng.Dispose()
Remove-Variable key, bytes, rng
```

After setting this secret and applying database migrations, the platform administrator configures each dashboard account in Dashboard → Organization settings:

1. In Meta Business, set up a WhatsApp Business account and Cloud API sending number. Copy its **Phone number ID**.
2. Create a system user access token with the permissions needed to send WhatsApp messages and manage media. Save it in the **Access token** field. Use a durable token for production.
3. Create and get approval for a message template with a **document header** and no body/button variables. The header receives the uploaded PDF. Enter the exact template name and language code, such as `en` for a generic English template. Use a template category approved for the report's purpose.
4. Enter the recipient number with country code and digits only, such as `60123456789`. Ensure the recipient has opted in to these reports. In a test/development Meta account, add the recipient as an allowed test number.
5. Save, then send the sample PDF test from the dashboard. Repeat for each account that needs delivery.

The access token is encrypted with AES-GCM before storage. Keep the encryption key stable. Existing Telegram credentials are not migrated or used, and old Telegram Worker secrets are ignored.

## Notifications

Orders are written together with a `pending` notification job. A scheduled Worker checks due jobs every five minutes. The job renders the private PDF using its own `tenant_id`, uploads it to the account's WhatsApp Cloud API number, and sends the approved document template to that account's configured recipient. Multiple stores under one dashboard account share that account's configuration; different accounts remain isolated. Manual order-list and kitchen-report sends use the same delivery path.

For automatic kitchen reports, a platform administrator selects an account in **Organization settings → WhatsApp API settings** and saves **Separate lunch and dinner reports** with independent send times, **One all-day report** with one send time, or **Off**. Times use Malaysia time; a saved plan takes effect the next Malaysia calendar day. The report combines all active stores belonging to the selected account. The five-minute cron creates one delivery record per date and selected period. If there are no matching orders, it records `skipped` and sends nothing. Orders without a known period appear only in an all-day report, so review historical ambiguous orders separately when using two period reports. The individual store's manual kitchen send remains available.

The adjacent **Automatic daily order list** setting has independent lunch and dinner times for the same account and recipient. A blank time disables that meal; both blank disable automatic order lists. Each scheduled PDF covers that meal's pending orders across the account's active stores. The plan begins the next Malaysia calendar day, and existing single-time store schedules continue until then. Once effective, the account plan replaces those store schedules. The cron records one delivery per account, date and meal, including skipped and failed attempts. Orders with no known meal period or arriving after that meal's report require separate review. Manual order-list sending remains available for an individual store.

The settings panel shows recent kitchen and order-list delivery records. For a failed send, first check whether Meta or the recipient already received the PDF, then use **Retry** if needed. A record left in `sending` after an interruption is not automatically retried because Meta may have received the request. Investigate it in Worker and Meta logs before any manual send.

WhatsApp failures are classified as missing configuration, unreachable API, or rejected request. Pending scheduled jobs remain pending when delivery fails. Staff can request a retry from the dashboard after a failed job. A sent job is not automatically sent again. A successful Cloud API response means Meta accepted the message request; final delivery to the handset is not verified by this application.

To trigger the scheduled handler locally:

```powershell
curl http://127.0.0.1:8787/cdn-cgi/local/scheduled
```

## Payment receipt retention

Customer payment receipt files are stored in R2 and are independent from the administrator's payment QR images. Each account defaults to retaining receipt files for 90 days. Dashboard administrators can change the value under Organization settings or set it to `0` to keep files indefinitely.

The Worker checks for expired receipts after 03:00 Malaysia time and removes eligible R2 objects in batches of at most 100. An order is eligible only when its status is `completed` or `cancelled` and its receipt was uploaded before the selected retention period. Cleanup preserves the order, items, totals, customer history, and original upload timestamp, clears the receipt pointer, records `payment_receipt_deleted_at`, and writes a `payment_receipt.retention_deleted` audit entry.

Pending, confirmed, and preparing orders are never cleaned automatically. Branch and account payment QR images are excluded from this workflow.

## Incident handling

1. If the storefront is down, check `/api/health` and the Wrangler deployment logs.
2. If orders work but notifications fail, inspect the dashboard notification status before touching orders.
3. Verify the WhatsApp access token, phone number ID, recipient, and approved document template.
4. Do not delete a pending or failed job to clear an incident; preserve the audit trail.
5. If WhatsApp reports missing configuration, save settings for the tenant's owning dashboard account. If Meta rejects a request, check the Meta WhatsApp Manager diagnostic details, correct the account's settings or template, and retry only the intended jobs.
6. If a tenant isolation test fails, stop deployment and inspect the scoped query before changing frontend filters.

## Backups and recovery

- Export D1 according to the current Cloudflare-supported procedure before destructive migrations.
- R2 PDFs are private and can be regenerated from orders, but preserve the bucket during recovery when possible.
- Test restoration in a non-production environment before changing production bindings.
