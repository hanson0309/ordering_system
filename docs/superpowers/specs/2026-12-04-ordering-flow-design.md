# Clear ordering and per-portion customization

## Intent and scope

Implement the first two priority batches accepted in the conversation: make date/location clear, give add-on choices meaningful controls, allow separately customized portions, improve checkout/confirmation, and optionally remember contact details. Keep today's Malaysia-time ordering/cutoffs and existing drink rules. No deployment, production configuration edits, refund policy changes, or advance ordering in this change.

## Approach

Extend the existing product/cart/order model. Keep the existing menu, cart, payment QR and kitchen reports. A multi-page Google Forms clone would add unnecessary navigation; a new ordering engine would duplicate working pricing and reporting. The user selected the incremental flow proposed in the conversation.

## Customer flow

Menu: prominently show location, Malaysia service date and lunch/dinner, then products. Cart: location/date, portion-specific details and editable choices, contact information, explicit price breakdown, submit. Confirmation: server-priced item details, location/date, total, payment QR/receipt upload.

```text
Delivery: K10    Friday, 4 December 2026 · Lunch
Meal × 1 — small rice, no cabbage
  Edit this portion | Same choices, one more | Different choices
Meal × 1 — regular rice, extra meat
Base meals + add-ons + delivery = total
Name / phone    [ ] Remember on this device
Submit order
```

Retain existing color themes and fonts. Use existing slate text (#0f172a), white surfaces (#ffffff), muted surface (#f6f7f4), amber contextual accents (#fef3c7/#92400e), red errors (#b91c1c). Left-align transactional information, use at least 44px main touch controls, stack actions on narrow screens. No decorative redesign. Modal must support keyboard dismissal, focus containment/restoration and visible labels.

## Add-on contract

- Add optional group `selectionMode`: `single`, `multiple`, `quantity`. Persist in existing JSON; no SQL migration. Existing absent mode retains quantity semantics (UI may display single-choice when maxSelections is one, as equivalent).
- Single: zero or one option at quantity one, required/min/max still enforced. Optional single group has a clear no-change option.
- Multiple: each selected option quantity is one; count bounds still enforced.
- Quantity: existing repeatable quantities and limits. Both frontend and API reject invalid choices. Existing rice-large/small exclusivity remains enforced, including across groups.
- Dashboard exposes the mode and explains its use; avoid name guessing, price changes, or destructive conversion of live menus. Existing groups can be configured by the seller. Kitchen snapshots retain the existing shape.

## Portions and cart

Canonicalize selections by sorted group/option IDs and omit zero quantities. Same product/date/period/configuration merges; different configurations remain separate. Quantity is 1–100 per line. Editing one portion of a quantity-N line splits one portion off, preserving N-1; if the destination configuration exists, merge without exceeding the limit. The modal clearly says editing one portion. Add identical and add separately configured portions. Display each line's per-portion choices and line total without confusing total add-ons with per-portion add-ons.

## Context and confirmation

Store metadata includes region/location display names, delivery period and Malaysia date. Menu shows today/current serving periods; cart derives dates from actual lines, uses metadata for ordinary products, and never labels an old cart as today. Checkout requires loaded location context. Successful POST returns a summary based on stored order-item snapshots and prices, including date/period and options. No new public order lookup endpoint. Keep a scoped confirmation copy in sessionStorage for reload within the tab; validate order ID and store path, tolerate denied/malformed storage. Without a local copy, show that details are unavailable instead of asserting an order exists. Upload remains the existing flow.

## Contacts

Remember contact information only after explicit checkbox consent, scoped to tenant. Unchecking removes the stored entry. Storage failure must not block checkout. Trim name; validate phone characters and length consistently on client/server, permit spaces, parentheses and hyphens, normalize separators, preserve international plus and local leading zero. Do not invent a country code or change customer deduplication semantics.

## Verification

Test single/multiple bypass attempts, legacy quantity behavior, canonical merging, splitting one of two portions, maximum counts, different dates/locations, phone normalization and opt-in/denied storage, persisted server-priced confirmation on retry, and current date restrictions. Run API suite, frontend pure tests, TypeScript/builds and mobile browser checks with deterministic local fixtures. Do not create real orders in production.
