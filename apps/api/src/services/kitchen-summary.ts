import { and, asc, eq, ne, sql } from 'drizzle-orm'
import { branches, customers, orderItems, orders, regions, tenants } from '../db/schema'
import type { Db } from '../db/client'
import {
  addonKitchenCategories, productKitchenCategories,
  type AddonKitchenCategory, type KitchenCategory, type KitchenFilters, type KitchenLine, type KitchenReport, type KitchenSummaryRow,
} from '../../../../shared/kitchen'

export class KitchenScopeError extends Error {}

export function isKitchenDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

const legacyAddonCategories: Record<string, AddonKitchenCategory> = {
  '+ meat': 'extra_meat',
  '+ local vegetable': 'extra_vegetable',
  '+ rice': 'rice_small',
  '+ rice (extra)': 'rice_large',
  '- rice': 'other',
  '+ kuah': 'other',
  'x capsicum': 'other',
  'x purple cabbage': 'other',
  'orange juice': 'drink',
  'apple juice': 'drink',
  '100 plus': 'drink',
  'coca-cola': 'drink',
}

export function resolveAddonKitchenCategory(
  name: string,
  groupName: string,
  savedCategory: AddonKitchenCategory | null | undefined,
): AddonKitchenCategory | null {
  if (savedCategory && addonKitchenCategories.includes(savedCategory)) return savedCategory
  if (groupName.trim().toLowerCase().startsWith('drinks')) return 'drink'
  return legacyAddonCategories[name.trim().toLowerCase()] ?? null
}

/** All counts come from immutable order snapshots, never from today's catalog or notification jobs. */
export function summarizeKitchenLines(lines: KitchenLine[]): KitchenSummaryRow[] {
  const rows = new Map<string, KitchenSummaryRow>()
  const fixed: KitchenCategory[] = ['meal', 'rice_large', 'rice_small', 'extra_meat', 'extra_vegetable', 'meat_box', 'vegetable_box', 'tofu_box']
  for (const category of fixed) rows.set(category, { key: category, category, name: null, lunch: 0, dinner: 0, unassigned: 0, total: 0 })
  const count = (category: KitchenCategory | null, name: string, quantity: number, period: KitchenLine['period']) => {
    const kind = category ?? 'unclassified'
    const separate = kind === 'drink' || kind === 'other' || kind === 'unclassified'
    const key = separate ? `${kind}:${name}` : kind
    const row = rows.get(key) ?? { key, category: kind, name: separate ? name : null, lunch: 0, dinner: 0, unassigned: 0, total: 0 }
    row[period ?? 'unassigned'] += quantity
    row.total += quantity
    rows.set(key, row)
  }
  for (const line of lines) {
    count(line.category, line.productName, line.quantity, line.period)
    for (const addon of line.addons) count(addon.category, addon.name, addon.quantity, line.period)
  }
  return [...rows.values()].sort((a, b) => {
    const rank = (row: KitchenSummaryRow) => fixed.includes(row.category as KitchenCategory) ? fixed.indexOf(row.category as KitchenCategory) : row.category === 'drink' ? 8 : row.category === 'other' ? 9 : 10
    return rank(a) - rank(b) || (a.name ?? '').localeCompare(b.name ?? '')
  })
}

export async function getKitchenReport(
  db: Db,
  tenantId: string,
  filters: KitchenFilters,
  now = new Date(),
  options: { computeRevision?: boolean } = {},
): Promise<KitchenReport> {
  const [tenant] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
  if (!tenant) throw new KitchenScopeError()
  const [region] = filters.regionId ? await db.select().from(regions)
    .where(and(eq(regions.tenantId, tenantId), eq(regions.id, filters.regionId))).limit(1) : []
  const [branch] = filters.branchId ? await db.select().from(branches)
    .where(and(eq(branches.tenantId, tenantId), eq(branches.id, filters.branchId))).limit(1) : []
  if ((filters.regionId && !region) || (filters.branchId && !branch) || (branch && region && branch.regionId !== region.id)) throw new KitchenScopeError()

  const rows = await db.select({
    item: orderItems,
    orderId: orders.id, orderNumber: orders.orderNumber, createdAt: orders.createdAt,
    customerName: customers.name, customerPhone: customers.phone,
    regionId: regions.id, branchId: branches.id,
    regionName: regions.name, branchName: branches.name, deliveryPeriod: branches.deliveryPeriod,
  }).from(orderItems)
    .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, tenantId)))
    .innerJoin(customers, and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)))
    .leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, tenantId)))
    .leftJoin(regions, and(eq(regions.id, branches.regionId), eq(regions.tenantId, tenantId)))
    .where(and(
      eq(orderItems.tenantId, tenantId), ne(orders.status, 'cancelled'),
      filters.regionId ? eq(branches.regionId, filters.regionId) : undefined,
      filters.branchId ? eq(orders.branchId, filters.branchId) : undefined,
      sql`coalesce(${orderItems.preparationDateSnapshot}, ${orderItems.serviceDateSnapshot}, date(${orders.createdAt}, 'unixepoch', '+8 hours')) = ${filters.date}`,
    ))
    .orderBy(asc(orders.createdAt), asc(orders.id), asc(orderItems.id))

  const lines: KitchenLine[] = []
  for (const row of rows) {
    const item = row.item
    // A null period on a NEW snapshot deliberately means ambiguous; don't reinterpret it using mutable branches.
    const period = item.preparationDateSnapshot
      ? item.preparationPeriodSnapshot
      : item.servicePeriodSnapshot ?? row.deliveryPeriod
    // Keep ambiguous legacy lines only in the all-day report. Including them in
    // both period reports would tell the kitchen to prepare the same item twice.
    if (filters.period !== 'all' && period !== filters.period) continue
    const category = item.kitchenCategorySnapshot && productKitchenCategories.includes(item.kitchenCategorySnapshot)
      ? item.kitchenCategorySnapshot : item.serviceDateSnapshot && item.servicePeriodSnapshot ? 'meal' : null
    const addons = (item.optionsSnapshot ?? []).flatMap((group) => group.options.map((option) => ({
      name: option.optionName, groupName: group.groupName,
      category: resolveAddonKitchenCategory(option.optionName, group.groupName, option.kitchenCategory),
      quantity: option.quantity * item.quantity,
      unitPriceSen: Number.isInteger(option.unitPriceSen) && option.unitPriceSen >= 0 ? option.unitPriceSen : null,
    }))).filter((addon) => addon.quantity > 0)
    const issues: string[] = []
    if (!category) issues.push('unclassified_product')
    if (addons.some((addon) => !addon.category)) issues.push('unclassified_addon')
    if (!period) issues.push('unknown_period')
    if (!item.preparationDateSnapshot && !item.serviceDateSnapshot) issues.push('legacy_date')
    if (!item.preparationDateSnapshot && !item.servicePeriodSnapshot && row.deliveryPeriod) issues.push('legacy_period')
    const savedOptions = (item.optionsSnapshot ?? []).flatMap((group) => group.options)
    const basePrice = item.unitPriceSenSnapshot - savedOptions.reduce((sum, option) => sum + (option.unitPriceSen ?? 0) * option.quantity, 0)
    const knownBasePrice = savedOptions.every((option) => Number.isInteger(option.unitPriceSen) && option.unitPriceSen >= 0) && basePrice >= 0
    lines.push({ id: item.id, orderId: row.orderId, orderNumber: row.orderNumber, createdAt: row.createdAt.toISOString(),
      customerName: row.customerName, customerPhone: row.customerPhone, regionId: row.regionId, branchId: row.branchId,
      regionName: row.regionName, branchName: row.branchName,
      unitPriceSen: knownBasePrice ? basePrice : null,
      productName: item.productNameSnapshot, quantity: item.quantity, category, period, addons, issues,
    })
  }
  const report = {
    organizationName: tenant.name, regionName: region?.name ?? null, branchName: branch?.name ?? null,
    filters, generatedAt: now.toISOString(), orderCount: new Set(lines.map((line) => line.orderId)).size,
    issueCount: lines.filter((line) => line.issues.length > 0).length,
    rows: summarizeKitchenLines(lines), lines,
  }
  if (options.computeRevision === false) return { ...report, revision: '' }
  const { generatedAt: _generatedAt, ...stable } = report
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stable)))
  return { ...report, revision: [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, '0')).join('') }
}
