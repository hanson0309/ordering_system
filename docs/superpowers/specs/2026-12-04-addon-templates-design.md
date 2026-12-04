# Reusable add-on group templates

Status: approved and implemented.

## Intent

Allow operators to prepare common add-on groups before creating dishes and choose whether to reuse them on similar dishes. Avoid repeatedly entering selection styles, limits, options and prices.

## Approaches

- **Copy on apply (recommended):** applying a template copies one group into the product draft. Operators can adjust that dish independently. Later template edits or deletion affect future applications only.
- **Live reference:** products reference a shared group and later template changes update every linked product. This requires explicit rules for local overrides, price changes and deleting referenced templates.

The implemented design uses copy on apply, as accepted during the implementation flow.

## User flow

1. Product catalog has an independent **Add-on templates** entry, available before a product is created.
2. Operators can create, view, edit and delete named templates. Each template contains one complete add-on group: group name, selection style, required flag, minimum and maximum selections, options, prices, availability and kitchen categories. A separate template name identifies reusable variants, such as Standard toppings or Premium toppings.
3. In a new or existing dish's Menu add-ons section, **Apply template** lets the operator select a saved template and append a copy to the current draft. The same dish can combine rice, preferences and paid-extras templates. Existing groups are preserved.
4. Each group also provides **Save as template**, so operators can reuse a configuration they already entered without saving the dish first. Saving requires valid group values and a nonempty template name. It does not save or publish the product draft.
5. A copied group uses the existing editor. It can be changed or removed for that dish. Product changes are persisted only through Add product or Save changes. Cancelling a product draft discards applied groups.
6. Editing or deleting a template does not alter any product or historical order. Applying it again is an explicit additional group; existing groups are never silently overwritten.

```text
Product catalog
  [Products] [Add-on templates]

Add-on templates
  Rice size       Single choice    [Edit] [Delete]
  Preferences     Checkboxes       [Edit] [Delete]
  Extra toppings  Quantities       [Edit] [Delete]
  [Create template]

Dish / Menu add-ons
  [Choose template v] [Apply template] [Add group]
  Rice size ... [Save as template] [Delete group]
```

## Scope and constraints

- Templates belong to the current organization and are reusable across its regions and stores, matching the dashboard's organization-level catalog management. They are stored in the server database and available after refresh or on another device.
- Owners and admins manage templates, consistent with product permissions. Read access remains tenant scoped. Organization switches must discard old organization template data and drafts.
- Add a tenant-scoped add-on templates table and migration. Store a template name and one group as JSON with creation/update timestamps. Expose authenticated list, create, update and delete operations with server-side tenant and role checks.
- Reuse the product add-on validator for template group values. Applying a template regenerates group and option IDs and deep copies values, preventing identifier collisions and shared mutable state. Reject invalid prices, limits, blank names and duplicate IDs in saved data.
- Preserve the existing maximum of 30 groups per product and 100 options per group. The apply action must explain when another group would exceed the product limit.
- Use explicit save controls, loading/error states and Chinese/English labels. Deleting a template requires a normal UI confirmation.
- Reuse the existing visual style and group editor; extract it from the large dashboard page into a shared dashboard component for both template and product editing.

## Out of scope

Live synchronization, bulk application to existing dishes, automatic conversion of existing groups into templates, cross-organization sharing and production deployment are not part of this change. Existing dishes and orders retain their current configuration.

## Acceptance checks

- Create a template before creating any product; it survives refresh.
- Apply it to two dishes and change one dish's price/options without changing the template or other dish.
- Edit/delete a template without changing already configured dishes or order snapshots.
- Apply several templates without overwriting existing groups or reusing group/option IDs.
- Save an existing dish group as a template without saving unrelated draft edits.
- Prevent cross-organization reads/writes and staff/viewer mutations.
- Handle validation errors, failed saves, product group limits and organization changes visibly and safely.
- Verify the local browser flow, API permissions and persistence, and both frontend/API builds.
