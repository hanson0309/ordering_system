# Kitchen preparation summary

## Use

In Dashboard → Orders, expand **Kitchen preparation / 备餐汇总**. Select the Malaysia service date, morning/lunch or afternoon/dinner (or all day), region and optional store. The initial region follows the dashboard selector. Owners/admins can send the report through their account's WhatsApp Cloud API configuration; staff and above can download the PDF; viewers can preview.

In the product catalog, assign each product a **Kitchen category** and classify each add-on option. Scheduled meals default to `meal`. Unknown ordinary products/options remain visibly unclassified; names are never guessed. Historical unclassified lines require manual review. Changing the catalog does not reclassify past orders.

## Counting contract

- Include every non-cancelled order, including pending, completed and already-notified orders. Notification status is not a kitchen reporting filter.
- Snapshot product classification, actual preparation date, service period and add-on classifications during checkout. Keep the existing scheduled-item snapshots unchanged.
- Count only `meal` products as meal boxes. Large/small rice are attributes of those meals. Extra meat/vegetables and whole side boxes are separate counts. Drinks/other/unclassified items are split by saved name.
- Actual add-on quantity = selected quantity per product × purchased product quantity. Large/small rice selections together cannot exceed one per meal.
- Ordinary items inherit the branch delivery period or the single unambiguous scheduled period in the order. A mixed-period order without a fixed branch period leaves ordinary items unassigned.
- Legacy scheduled meals use their stored service date and period. Legacy ordinary items use the Malaysia-local creation date; branch-period fallback is flagged for review. No destructive backfill and no catalog-name heuristics.
- Unknown periods appear in the all-day report's explicit unassigned section. They are excluded from separate lunch and dinner reports so one order cannot appear in both. Review the all-day report for historical orders with missing periods. Unclassified products do not increase the known meal count, so the report warns that it may be incomplete.
- Summaries and review details use the same snapshot data as PDF generation. Historical customer remarks are kept in stored orders but omitted from the dashboard and PDFs.

## PDF layout

The PDF follows a compact monochrome kitchen sheet: a weekday/period banner, generated time and **total meal packets** at the top; a category-count strip; three side-by-side tables for free add-ons, paid add-ons, and drinks/side boxes/other items; then three columns of store tables with **Name / Packet / Add-Ons**. Review warnings stay beside the relevant customer. Morning and afternoon start on separate pages; an unassigned period gets its own clearly marked sheet.

Free/paid grouping uses the saved per-option price, never today's catalog price. Equal names with different prices remain separate. Unknown prices are explicitly labelled in the third table. Independent product prices exclude separately listed add-ons. The total counts meal portions, not order records or add-on units. Continuation pages repeat the period totals with a warning not to add them again. Long option lists and names wrap and continue without truncation; store headers and customer identity repeat on continuations.

## API

- `GET /api/dashboard/kitchen-summary?date=YYYY-MM-DD&period=all|lunch|dinner&regionId=...&branchId=...`
- `GET /api/dashboard/kitchen-summary/pdf` with the same filters and optional `revision`.
- `POST /api/dashboard/kitchen-summary/send` with the same filters and JSON `{ "revision": "<preview revision>" }`.

Filters are checked against the authenticated tenant, including the region/store relationship. A SHA-256 revision covers report data and scope, excluding generation time. A changed preview returns `409 report_changed` before download/send. PDF and preview responses are not cached. Explicit repeated manual sends produce another complete report. None of these operations changes an order or its notification job.

The PDF uses the existing R2 font `system/fonts/Deng.ttf`. A missing font returns `503 pdf_font_not_configured` instead of corrupting Chinese names. WhatsApp credentials are encrypted and account-scoped.

## Automatic delivery

The platform administrator selects a dashboard account under **Organization settings → WhatsApp API settings** and chooses **Off**, **Separate lunch and dinner reports**, or **One all-day report**. Each enabled slot has its own Malaysia-time send time. The PDF language is selectable. A saved schedule takes effect on the next Malaysia calendar day; the default is Off. The five-minute Worker cron submits at most one PDF per account, date and slot.

An automatic PDF combines all active stores owned by the selected account. Empty reports are recorded as skipped without sending a message. Recent records show sending, accepted, skipped or failed. A failed record can be retried manually from the same settings panel after checking whether the recipient already received it. A process interruption can leave a record in sending; check Meta and Worker logs before taking further action. A successful API response means Meta accepted the message request, not that the handset received it. Manual kitchen reports remain available from **Orders → Kitchen preparation** for the currently selected store.

Automatic kitchen reports use the same account-specific WhatsApp recipient and approved document template as manual reports and order lists. Configure and test the WhatsApp integration before enabling a schedule.

The **Automatic daily order list / 每日订单汇总自动发送** section sits beside the kitchen schedule for the selected dashboard account. Set separate Malaysia-time lunch and dinner times; leaving either blank disables that slot, and leaving both blank disables automatic order lists. The schedule takes effect on the next Malaysia calendar day. Each PDF combines the account's active stores and contains only orders for its meal period. A scheduled slot with no pending orders sends no message. Recent deliveries and failures are shown in the settings panel; manual per-store order-list sending remains in **Orders**. Orders arriving after their meal's scheduled report need a manual review and send.

Existing store-level single-time schedules continue until the account schedule takes effect. Saving the new account schedule replaces those store-level sends for that account, including when both new times are blank. Orders without an identifiable lunch or dinner period are excluded from the two automatic meal reports and need separate review.

## Rollout

1. Run the API tests and API/store/dashboard builds.
2. Verify the target D1 environment and apply all pending migrations, including the account order-list schedule and delivery tables, before deploying the API (new queries reference those tables).
3. Deploy API, then Pages. Retain the existing Chinese font and configure the WhatsApp encryption key.
4. Classify existing products and add-on options in the catalog. Historical unknowns remain flagged; do not treat them as a complete kitchen count.
5. Check a small set of known orders against the preview and downloaded PDF before manually sending.

Production migration/deployment is a separate rollout action.
