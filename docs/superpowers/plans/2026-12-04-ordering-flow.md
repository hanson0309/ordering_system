# Ordering Flow Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce location, date and customization mistakes throughout ordering.

**Architecture:** Extend existing add-on JSON with optional selection modes, share validation primitives, extract reusable order/context/customization UI, and maintain compatible order snapshots. No new external services.

**Tech Stack:** Existing React, TypeScript, Hono, Drizzle, Cloudflare D1, Vitest.

**Spec:** [Design](../specs/2026-12-04-ordering-flow-design.md)

## Global constraints

- Keep today's Malaysia-time ordering and cutoff policy; do not enforce a new whole-order drinks policy.
- Legacy missing selectionMode retains quantity behavior; no production catalog mutations or SQL migration.
- Prices come from the API; no public lookup API or deployment.
- Existing kitchen snapshot formats, themes and bilingual UI remain supported.

## Review focus

Zero-valued options and object ordering must merge consistently; editing one of multiple portions must preserve the rest; optional single choices must clear; storage denial cannot block orders; confirmation retries must use persisted item prices.

## Task 1: Add-on and contact contracts

Files: shared/addons.ts, shared/contact.ts; API services/addons.ts, routes/dashboard.ts, routes/public.ts, db/schema.ts; dashboard lib/api.ts and add-on editor; focused tests.

Interfaces: `AddonSelectionMode`, `effectiveSelectionMode(group)`, `normalizePhone(value): string | null`; optional `selectionMode` across group types.

- [ ] Write and run failing tests for single/multiple rejection and phone syntax/normalization.
- [ ] Implement shared rules, API validation and dashboard choice-mode control with compatible defaults.
- [ ] Run focused tests and API/dashboard typechecks; expected pass.

## Task 2: Cart and customization

Files: store/cart/cartLines.ts, CartContext.tsx; store/components/AddonPicker.tsx; store/pages/StorePage.tsx, CartPage.tsx; tests.

Interfaces: canonical `cartLineKey`, pure `addCartLine`, `editCartPortion`; context `editPortion`; picker returns validated per-portion selection.

- [ ] Add failing tests for canonical merge, different dates, split one portion, destination merge and count cap.
- [ ] Implement cart operations and reusable accessible modal; add identical/separately-configured/edit-one controls.
- [ ] Run pure frontend tests and typecheck; expected pass.

## Task 3: Context, checkout and confirmation

Files: API public route; store lib/api.ts, lib/orderStorage.ts, components/OrderContext.tsx, components/OrderSummary.tsx, pages/StoreLayout.tsx, CartPage.tsx, OrderConfirmationPage.tsx, lib/i18n.tsx; tests.

Interfaces: store context with location/date/period; POST response `summary` with saved item snapshots; tenant-scoped optional contact storage and path/order-scoped tab confirmation.

- [ ] Add failing tests for opted-out/denied storage and persisted snapshot response on idempotent retry.
- [ ] Implement location/date panels, separate base/add-on amounts, contact validation/opt-in, confirmation persistence and refresh display.
- [ ] Run API regression suite, frontend tests, all builds and editor diagnostics; expected pass.
- [ ] Browser-check mobile menu, modal, distinct portions, checkout and refreshed confirmation against local fixtures.

## Progress / decisions

- User accepted the proposed workflow and asked to continue; execute the first two batches without another process approval.
- Inline implementation; independent final review under executing-plans skill.
- Product controls are configured explicitly; no inference from arbitrary option names and no live catalog rewrite.
- Changes remain reviewable in the isolated worktree; no publishing or merging included.
