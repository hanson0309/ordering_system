# Payment Receipt Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically remove old customer payment receipt files while preserving order records, configurable per account.

**Architecture:** Add an account-level retention period and per-order cleanup metadata. A scheduled cleanup runs daily in Malaysia time, removes eligible R2 objects in batches, clears only the receipt pointer metadata, and writes an audit record. Admin payment QR objects are outside this workflow.

**Tech Stack:** Cloudflare Workers, D1, Drizzle ORM, R2, React dashboard, Vitest.

**Spec:** `docs/superpowers/plans/2026-12-14-payment-receipt-retention.md`

## Global Constraints

- Default customer receipt retention is 90 days; `0` means keep indefinitely.
- Only `completed` and `cancelled` orders are eligible.
- Pending, confirmed, and preparing orders are never cleaned automatically.
- Preserve orders, order items, prices, statuses, customer history, and uploaded timestamps.
- Never automatically delete branch or account payment QR images.
- Remove no more than 100 receipt objects per scheduled invocation.
- R2 deletion must be completed before the D1 receipt pointer is cleared.
- Every automatic deletion must create an audit-log entry.

---

### Task 1: Persist Retention Settings And Cleanup Metadata

**Files:**
- Create: `apps/api/src/db/migrations/0019_payment_receipt_retention.sql`
- Modify: `apps/api/src/db/migrations/meta/_journal.json`
- Modify: `apps/api/src/db/schema.ts`
- Test: `apps/api/tests/payment-receipts.test.ts`

**Interfaces:**
- Produces: `tenantSettings.receiptRetentionDays: number`
- Produces: `orders.paymentReceiptCleanupStatus: 'active' | 'deleted'`
- Produces: `orders.paymentReceiptDeletedAt: Date | null`

- [ ] **Step 1: Write a failing schema test** asserting new defaults: 90 retention days, `active` cleanup status, and null deletion time.
- [ ] **Step 2: Run `npm test --workspace apps/api -- --run tests/payment-receipts.test.ts`; confirm the new columns are absent.
- [ ] **Step 3: Add migration and Drizzle fields.**
- [ ] **Step 4: Re-run the focused test and confirm it passes.**
- [ ] **Step 5: Commit with `feat: persist receipt retention settings`.**

### Task 2: Expose Retention In Account Settings

**Files:**
- Modify: `apps/api/src/routes/dashboard.ts`
- Modify: `apps/api/tests/dashboard.test.ts`
- Modify: `apps/dashboard/src/lib/api.ts`
- Modify: `apps/dashboard/src/pages/DashboardPage.tsx`
- Modify: `apps/dashboard/src/lib/i18n.tsx`

**Interfaces:**
- `GET /api/dashboard/settings` returns `receiptRetentionDays`.
- `PATCH /api/dashboard/settings` accepts integer `receiptRetentionDays` from 0 to 3650.
- Produces dashboard choices: keep indefinitely, 30, 90, 180, and 365 days.

- [ ] **Step 1: Write a failing API test** confirming an admin can save and read a 180-day retention period.
- [ ] **Step 2: Run the focused test and confirm the property is rejected or omitted.
- [ ] **Step 3: Extend settings schemas, API types, and the settings form; default to 90 days.
- [ ] **Step 4: Re-run the focused test and the dashboard build.
- [ ] **Step 5: Commit with `feat: configure receipt retention per account`.**

### Task 3: Clean Eligible Receipts And Audit The Result

**Files:**
- Create: `apps/api/src/services/receipt-retention.ts`
- Modify: `apps/api/src/index.ts`
- Test: `apps/api/tests/payment-receipts.test.ts`

**Interfaces:**
- Produces: `cleanupReceipts(env: Env, now?: Date, limit?: number): Promise<{ deleted: number; failed: number }>`
- Scheduled handler runs notification processing and receipt cleanup without making notification success depend on cleanup.

- [ ] **Step 1: Write failing tests for these behaviors:**
  - A completed receipt older than 90 days is removed from R2.
  - Its order and receipt-upload timestamp remain, the receipt pointer is null, status becomes `deleted`, and an audit log is written.
  - A pending order is not removed.
  - A cancelled order within 90 days is not removed.
  - A null-key or already-deleted order is ignored.
  - A QR-key object is never touched.
- [ ] **Step 2: Run the focused test and confirm expected failures.
- [ ] **Step 3: Implement a D1 join over tenant settings and eligible orders, cap the query at the requested batch size, delete R2 first, then batch the order update and audit insert.
- [ ] **Step 4: Wire the service into the scheduled handler once per Malaysia calendar day after 03:00.
- [ ] **Step 5: Re-run the focused test and confirm it passes.
- [ ] **Step 6: Commit with `feat: clean expired payment receipts`.**

### Task 4: Show Cleanup State In Orders

**Files:**
- Modify: `apps/api/src/routes/dashboard.ts`
- Modify: `apps/api/tests/payment-receipts.test.ts`
- Modify: `apps/dashboard/src/lib/api.ts`
- Modify: `apps/dashboard/src/pages/DashboardPage.tsx`
- Modify: `apps/dashboard/src/lib/i18n.tsx`

**Interfaces:**
- Dashboard order rows return `paymentReceiptDeletedAt` and `paymentReceiptCleanupStatus`.
- Produces visible state `Receipt deleted after retention period`.

- [ ] **Step 1: Write a failing API test** that lists a cleaned order with `hasPaymentReceipt: false`, `paymentReceiptCleanupStatus: 'deleted'`, and a deletion timestamp.
- [ ] **Step 2: Run the focused test and confirm the new fields are absent.
- [ ] **Step 3: Extend the dashboard response and table copy without removing the order.
- [ ] **Step 4: Re-run the focused test and all builds.
- [ ] **Step 5: Commit with `feat: show retained receipt cleanup state`.**

### Task 5: Verify And Roll Out

**Files:**
- Modify: `docs/runbook.md`

- [ ] **Step 1: Document default retention, the `0` keep-forever option, and the guarantee that QR files are excluded.
- [ ] **Step 2: Run all API tests and builds for API, dashboard, and storefront.
- [ ] **Step 3: Apply migration `0019_payment_receipt_retention.sql` to production D1.
- [ ] **Step 4: Deploy the API Worker and Pages bundle.
- [ ] **Step 5: Verify schema defaults and one read-only post-deploy settings response.
- [ ] **Step 6: Commit and push with `docs: document receipt retention policy`.**
