import { and, eq, inArray, isNull, like, or } from 'drizzle-orm'
import { branches, customers, orderItems, orders, notificationJobs, products } from '../db/schema'
import { scoped } from '../repositories/scoped'
import { newId } from '../lib/id'
import { validateAddonSelection, type AddonSelection, type ProductAddonConfig } from './addons'
import type { Db } from '../db/client'
import {
  isScheduledMeal,
  isScheduledMealOpen,
  isWeeklyMeal,
  getMalaysiaDate,
  expandWeeklyProduct,
  getBranchPricingRule,
  resolveEffectiveProductPrices,
} from './scheduled-meals'

export interface CreateOrderItemInput {
  productId: string
  quantity: number
  options?: AddonSelection
  serviceDate?: string
}

export interface CreateOrderInput {
  idempotencyKey: string
  customer: { name: string; phone: string }
  items: CreateOrderItemInput[]
  receipt?: { key: string; contentType: string }
}

export class OrderValidationError extends Error {
  constructor(message: string, public cutoffAt?: Date) { super(message) }
}

async function generateOrderNumber(db: Db, tenantId: string, now: Date): Promise<string> {
  const date = getMalaysiaDate(now).replaceAll('-', '')
  const prefix = `ORD-${date}-`
  const existing = await db
    .select({ orderNumber: orders.orderNumber })
    .from(orders)
    .where(scoped(orders, tenantId, like(orders.orderNumber, `${prefix}%`)))

  let highest = 0
  for (const row of existing) {
    const match = row.orderNumber.match(new RegExp(`^${prefix}(\\d+)$`))
    if (match) highest = Math.max(highest, Number(match[1]))
  }

  return `${prefix}${String(highest + 1).padStart(3, '0')}`
}

/**
 * Creates an order for `tenantId`, computing all prices from the current
 * product rows server-side (client-submitted prices are never read). Product
 * ids are required to belong to this tenant and be public+available — this
 * is the IDOR guard against a storefront request referencing another
 * tenant's product id.
 *
 * Idempotent: a repeat call with the same `idempotencyKey` returns the
 * existing order rather than creating a duplicate.
 *
 * Atomicity: drizzle-orm's `transaction()` on the D1 driver sends BEGIN/
 * COMMIT/ROLLBACK as separate round trips and does not actually roll back on
 * D1 (upstream limitation). `db.batch([...])` calls the native
 * `D1Database.batch()`, which Cloudflare guarantees executes atomically, so
 * batch is used here instead of transaction().
 */
export async function createOrder(
  db: Db,
  tenantId: string,
  input: CreateOrderInput,
  branchId: string | null = null,
  now = new Date(),
) {
  const [existing] = await db
    .select()
    .from(orders)
    .where(scoped(orders, tenantId, and(eq(orders.idempotencyKey, input.idempotencyKey), branchId ? eq(orders.branchId, branchId) : isNull(orders.branchId))))
    .limit(1)
  if (existing) {
    return existing
  }

  const productIds = [...new Set(input.items.map((item) => item.productId))]
  const [branch] = branchId ? await db.select({ deliveryPeriod: branches.deliveryPeriod, regionId: branches.regionId }).from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId))).limit(1) : []
  if (branchId && !branch) throw new OrderValidationError('invalid_branch')
  const productRows = await db
    .select()
    .from(products)
    .where(scoped(products, tenantId, and(inArray(products.id, productIds), branch
      ? or(eq(products.regionId, branch.regionId), and(isNull(products.regionId), eq(products.branchId, branchId!)))
      : isNull(products.branchId))))

  const productById = new Map(productRows.map((p) => [p.id, p]))
  for (const id of productIds) {
    const product = productById.get(id)
    if (!product || !product.isPublic || !product.isAvailable) {
      throw new OrderValidationError('invalid_product')
    }
  }
  const pricingRule = branchId ? await getBranchPricingRule(db, tenantId, branchId) : null

  const keyFor = (productId: string, serviceDate?: string) => `${productId}:${serviceDate ?? ''}`
  const keyForItem = (item: CreateOrderItemInput) => `${keyFor(item.productId, item.serviceDate)}:${JSON.stringify(item.options ?? {})}`
  const scheduleByItem = new Map<string, typeof productRows[number]>()
  const scheduledOccurrences: typeof productRows = []
  const malaysiaToday = getMalaysiaDate(now)
  for (const item of input.items) {
    const product = productById.get(item.productId)!
    if (!isScheduledMeal(product)) {
      if (item.serviceDate) throw new OrderValidationError('invalid_scheduled_product')
      continue
    }
    let occurrence = product
    if (isWeeklyMeal(product)) {
      const selected = expandWeeklyProduct(product, malaysiaToday).find(meal => meal.serviceDate === item.serviceDate)
      if (!selected) throw new OrderValidationError('invalid_scheduled_product')
      occurrence = selected
    } else {
      const serviceDate = product.serviceDate
      if (!serviceDate || serviceDate < malaysiaToday || (item.serviceDate && item.serviceDate !== serviceDate) || (serviceDate !== malaysiaToday && !item.serviceDate)) {
        throw new OrderValidationError('invalid_scheduled_product')
      }
    }
    const key = keyFor(item.productId, item.serviceDate)
    scheduleByItem.set(key, occurrence)
    scheduledOccurrences.push(occurrence)
  }
  const scheduledPrices = branchId ? await resolveEffectiveProductPrices(db, tenantId, branchId, scheduledOccurrences) : []
  const scheduledPriceByItem = new Map<string, typeof scheduledPrices[number]>()
  for (const [key, occurrence] of scheduleByItem) {
    const resolved = scheduledPrices.find((product) => product.id === occurrence.id && product.serviceDate === occurrence.serviceDate)
    if (resolved) scheduledPriceByItem.set(key, resolved)
  }
  for (const [key, product] of scheduleByItem) {
    if (product.orderCutoffAt && now >= product.orderCutoffAt) throw new OrderValidationError('order_cutoff_passed', product.orderCutoffAt)
    if (!isScheduledMealOpen(product, now) || !scheduledPriceByItem.has(key)) throw new OrderValidationError('invalid_scheduled_product')
  }

  type EffectiveOrderItem = {
    priceSen: number
    addonPriceSen: number
    addonSnapshot: ReturnType<typeof validateAddonSelection>['snapshot']
    serviceDate: string | null
    servicePeriod: 'lunch' | 'dinner' | null
    pricingRuleName: string | null
  }
  const effectivePriceByProductId = new Map<string, EffectiveOrderItem>(productRows.map((product) => [keyFor(product.id), {
    priceSen: product.priceSen,
    addonPriceSen: 0,
    addonSnapshot: [],
    serviceDate: null,
    servicePeriod: null,
    pricingRuleName: null,
  }]))
  for (const [key, product] of scheduledPriceByItem) {
    effectivePriceByProductId.set(key, {
      priceSen: product.effectivePriceSen,
      addonPriceSen: 0,
      addonSnapshot: [],
      serviceDate: product.serviceDate,
      servicePeriod: product.servicePeriod,
      pricingRuleName: product.pricingRuleName,
    })
  }

  for (const item of input.items) {
    const product = productById.get(item.productId)!
    let addon
    try {
      addon = validateAddonSelection(product.addonConfig as ProductAddonConfig | null, item.options)
    } catch {
      throw new OrderValidationError('invalid_addon_selection')
    }
    const key = keyForItem(item)
    const current = effectivePriceByProductId.get(key) ?? effectivePriceByProductId.get(keyFor(item.productId, item.serviceDate))
    if (!current) throw new OrderValidationError('invalid_product')
    effectivePriceByProductId.set(key, { ...current, addonPriceSen: addon.totalSen, addonSnapshot: addon.snapshot })
  }

  const [existingCustomer] = await db
    .select()
    .from(customers)
    .where(scoped(customers, tenantId, and(
      eq(customers.phone, input.customer.phone),
      eq(customers.name, input.customer.name),
    )))
    .limit(1)

  const customerId = existingCustomer?.id ?? newId('cust')
  const totalSen = input.items.reduce((sum, item) => {
    const resolved = effectivePriceByProductId.get(keyForItem(item))!
    return sum + (resolved.priceSen + resolved.addonPriceSen) * item.quantity
  }, pricingRule?.deliveryFeeSen ?? 0)

  const mealPeriods = new Set([...scheduleByItem.values()].map((item) => item.servicePeriod).filter(Boolean))
  const preparationPeriod = branch?.deliveryPeriod ?? (mealPeriods.size === 1 ? [...mealPeriods][0] : null)

  for (let attempt = 0; attempt < 10; attempt++) {
    const orderId = newId('order')
    const orderNumber = await generateOrderNumber(db, tenantId, now)

    const orderInsert = db.insert(orders).values({
      id: orderId,
      tenantId,
      branchId,
      orderNumber,
      customerId,
      deliveryFeeSenSnapshot: pricingRule?.deliveryFeeSen ?? 0,
      pricingRuleNameSnapshot: pricingRule?.name ?? null,
      totalSen,
      idempotencyKey: input.idempotencyKey,
      paymentReceiptKey: input.receipt?.key ?? null,
      paymentReceiptContentType: input.receipt?.contentType ?? null,
      paymentReceiptUploadedAt: input.receipt ? now : null,
    })
    const itemsInsert = db.insert(orderItems).values(
      input.items.map((item) => ({
        id: newId('item'),
        tenantId,
        orderId,
        productNameSnapshot: productById.get(item.productId)!.name,
        kitchenCategorySnapshot: productById.get(item.productId)!.kitchenCategory
          ?? (isScheduledMeal(productById.get(item.productId)!) ? 'meal' : null),
        preparationDateSnapshot: effectivePriceByProductId.get(keyForItem(item))!.serviceDate ?? malaysiaToday,
        preparationPeriodSnapshot: effectivePriceByProductId.get(keyForItem(item))!.servicePeriod ?? preparationPeriod,
        unitPriceSenSnapshot: effectivePriceByProductId.get(keyForItem(item))!.priceSen + effectivePriceByProductId.get(keyForItem(item))!.addonPriceSen,
        quantity: item.quantity,
        optionsSnapshot: effectivePriceByProductId.get(keyForItem(item))!.addonSnapshot,
        serviceDateSnapshot: effectivePriceByProductId.get(keyForItem(item))!.serviceDate,
        servicePeriodSnapshot: effectivePriceByProductId.get(keyForItem(item))!.servicePeriod,
        pricingRuleNameSnapshot: effectivePriceByProductId.get(keyForItem(item))!.pricingRuleName,
      })),
    )
    const jobInsert = db.insert(notificationJobs).values({
      id: newId('njob'),
      tenantId,
      orderId,
      status: 'pending',
      idempotencyKey: orderId,
    })

    try {
      if (existingCustomer) {
        await db.batch([orderInsert, itemsInsert, jobInsert])
      } else {
        const customerInsert = db.insert(customers).values({
          id: customerId,
          tenantId,
          name: input.customer.name,
          phone: input.customer.phone,
        })
        await db.batch([customerInsert, orderInsert, itemsInsert, jobInsert])
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('orders_tenant_idempotency_unique')) {
        const [race] = await db
          .select()
          .from(orders)
          .where(scoped(orders, tenantId, and(eq(orders.idempotencyKey, input.idempotencyKey), branchId ? eq(orders.branchId, branchId) : isNull(orders.branchId))))
          .limit(1)
        if (race) return race
      }
      if (message.includes('orders_tenant_order_number_unique')) {
        continue // regenerate orderNumber and retry
      }
      throw err
    }

    const [created] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1)
    return created
  }

  throw new Error('order_number_collision_retry_exhausted')
}
