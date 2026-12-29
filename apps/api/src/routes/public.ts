import { Hono } from 'hono'
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { createDb } from '../db/client'
import { branches, categories, orderItems, orders, products, pricingRules, regions, tenants, tenantSettings } from '../db/schema'
import { scoped } from '../repositories/scoped'
import { resolvePublicTenant } from '../auth/middleware'
import { createOrder, OrderValidationError } from '../services/orders'
import { expandWeeklyProduct, filterOpenScheduledMeals, filterScheduledMealsForDate, getBranchPricingRule, getMalaysiaDate, isScheduledMeal, isValidServiceDate, isWeeklyMeal, resolveEffectiveProductPrices } from '../services/scheduled-meals'
import type { Env, AppVariables } from '../types'
import { isUploadFile, uploadErrorResponse, validateUpload } from '../services/uploads'
import { newId } from '../lib/id'

export const publicRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>()
export const publicRegionRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>()

publicRegionRoutes.get('/', async (c) => {
  const tenantSlug = c.req.param('tenantSlug')
  const regionSlug = c.req.param('regionSlug')
  if (!tenantSlug || !regionSlug) return c.json({ error: 'not_found' }, 404)
  const db = createDb(c.env)
  const [region] = await db.select({ id: regions.id, tenantId: regions.tenantId, name: regions.name, tenantName: tenants.name })
    .from(regions).innerJoin(tenants, and(eq(tenants.id, regions.tenantId), eq(tenants.status, 'active')))
    .where(and(eq(tenants.slug, tenantSlug), eq(regions.slug, regionSlug))).limit(1)
  if (!region) return c.json({ error: 'not_found' }, 404)
  const now = new Date()
  const today = getMalaysiaDate(now)
  const timeParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now)
  const currentMinutes = Number(timeParts.find((part) => part.type === 'hour')?.value ?? 0) * 60 + Number(timeParts.find((part) => part.type === 'minute')?.value ?? 0)
  const requestedDate = c.req.query('date')
  if (requestedDate && !isValidServiceDate(requestedDate)) return c.json({ error: 'invalid_service_date' }, 400)
  const stores = await db.select({ id: branches.id, name: branches.name, slug: branches.slug, availableMealPeriods: branches.availableMealPeriods })
    .from(branches).where(eq(branches.regionId, region.id)).orderBy(asc(branches.name))
  if (!requestedDate) {
    return c.json({
      name: region.name,
      tenantName: region.tenantName,
      today,
      availableDates: [today],
      stores: stores.filter((store) => Boolean(store.slug)).map((store) => ({ ...store, availableMealPeriods: parseBranchPeriods(store.availableMealPeriods) })).filter((store) => store.availableMealPeriods.length > 0),
    })
  }
  const serviceDate = requestedDate ?? today
  if (serviceDate < today) {
    return c.json({ name: region.name, tenantName: region.tenantName, today, availableDates: [today], stores: [] })
  }
  const branchIds = stores.map((store) => store.id)
  const catalog = branchIds.length ? await db.select({
    id: products.id,
    branchId: products.branchId,
    regionId: products.regionId,
    serviceDate: products.serviceDate,
    servicePeriod: products.servicePeriod,
    orderCutoffAt: products.orderCutoffAt,
    weeklyDay: products.weeklyDay,
    weeklyCutoffTime: products.weeklyCutoffTime,
    isPublic: products.isPublic,
    isAvailable: products.isAvailable,
  }).from(products).where(and(
    eq(products.tenantId, region.tenantId),
    eq(products.isPublic, true),
    eq(products.isAvailable, true),
    or(eq(products.regionId, region.id), inArray(products.branchId, branchIds)),
  )) : []

  const availableDates = new Set<string>()
  for (let offset = 0; offset < 15; offset += 1) {
    const date = new Date(`${today}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() + offset)
    const candidate = date.toISOString().slice(0, 10)
    const hasMeal = catalog.some((product) => {
      if (!isScheduledMeal(product)) return false
      if (isWeeklyMeal(product)) return expandWeeklyProduct(product, candidate).some((meal) => meal.serviceDate === candidate)
      return product.serviceDate === candidate
    })
    if (hasMeal) availableDates.add(candidate)
  }
  if (serviceDate === today) availableDates.add(today)

  const visibleStores = stores.filter((store) => Boolean(store.slug)).map((store) => {
    const configuredPeriods = parseBranchPeriods(store.availableMealPeriods)
    const storeCatalog = catalog.filter((product) => product.regionId === region.id || product.branchId === store.id)
    const scheduled = storeCatalog.filter(isScheduledMeal)
    const dated = scheduled.filter((product) => !isWeeklyMeal(product) && product.serviceDate === serviceDate)
    const weekly = scheduled.filter(isWeeklyMeal).flatMap((product) => expandWeeklyProduct(product, serviceDate).filter((meal) => meal.serviceDate === serviceDate))
    const candidates = [...dated, ...weekly]
    const open = filterScheduledMealsForDate(candidates, serviceDate, now)
    const candidatePeriods = new Set(candidates.map((product) => product.servicePeriod).filter((period): period is 'lunch' | 'dinner' => period === 'lunch' || period === 'dinner'))
    const openPeriods = new Set(open.map((product) => product.servicePeriod).filter((period): period is 'lunch' | 'dinner' => period === 'lunch' || period === 'dinner'))
    const availableMealPeriods = configuredPeriods.filter((period) => {
      if (serviceDate > today) return true
      const cutoffMinutes = period === 'lunch' ? 8 * 60 : 14 * 60
      if (currentMinutes >= cutoffMinutes) return false
      return candidatePeriods.size === 0 ? true : openPeriods.has(period)
    })
    return { name: store.name, slug: store.slug, availableMealPeriods }
  }).filter((store) => store.availableMealPeriods.length > 0)

  return c.json({ name: region.name, tenantName: region.tenantName, today, availableDates: [...availableDates].sort(), stores: visibleStores })
})

function parseBranchPeriods(value: string): ('lunch' | 'dinner')[] {
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.filter((item): item is 'lunch' | 'dinner' => item === 'lunch' || item === 'dinner') : [] } catch { return [] }
}

publicRoutes.use('*', resolvePublicTenant)

publicRoutes.get('/', async (c) => {
  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const db = createDb(c.env)

  const [settings] = await db
    .select({ businessInfo: tenantSettings.businessInfo })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenant.id))
    .limit(1)
  const [qrRegion] = branch ? await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, branch.regionId), eq(regions.tenantId, tenant.id))).limit(1) : []
  const [branchPricingRule] = branch ? await db.select({ name: pricingRules.name, deliveryFeeSen: pricingRules.deliveryFeeSen }).from(branches)
    .innerJoin(pricingRules, and(eq(pricingRules.id, branches.pricingRuleId), eq(pricingRules.tenantId, tenant.id), eq(pricingRules.isActive, true)))
    .where(and(eq(branches.id, branch.id), eq(branches.tenantId, tenant.id))).limit(1) : []
  const paymentQrKey = qrRegion?.paymentQrKey ?? null

  return c.json({
    name: branch?.name ?? tenant.name,
    slug: tenant.slug,
    location: branch ? { slug: branch.slug, name: branch.name } : null,
    pricingRuleName: branchPricingRule?.name ?? null,
    deliveryFeeSen: branchPricingRule?.deliveryFeeSen ?? 0,
    businessInfo: settings?.businessInfo ?? null,
    paymentQrUrl: branch && paymentQrKey
      ? `/api/public/${tenant.slug}/${branch.regionSlug}/${branch.slug}/payment-qr?v=${encodeURIComponent(paymentQrKey)}`
      : null,
  })
})

publicRoutes.get('/payment-qr', async (c) => {
  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const db = createDb(c.env)
  const [region] = branch ? await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, branch.regionId), eq(regions.tenantId, tenant.id))).limit(1) : []
  const key = region?.paymentQrKey
  if (!key) return c.json({ error: 'not_found' }, 404)
  const object = await c.env.DOCS_BUCKET.get(key)
  if (!object) return c.json({ error: 'not_found' }, 404)
  return new Response(object.body, { headers: { 'content-type': object.httpMetadata?.contentType ?? 'image/png', 'cache-control': 'public, max-age=300' } })
})

publicRoutes.get('/categories', async (c) => {
  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const db = createDb(c.env)

  const rows = await db
    .select({ id: categories.id, name: categories.name, sortOrder: categories.sortOrder })
    .from(categories)
    .where(scoped(categories, tenant.id, branch
      ? or(eq(categories.regionId, branch.regionId), and(isNull(categories.regionId), eq(categories.branchId, branch.id)))
      : isNull(categories.branchId)))
    .orderBy(asc(categories.sortOrder))

  return c.json({ categories: rows })
})

publicRoutes.get('/products', async (c) => {
  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const db = createDb(c.env)
  const branchPricing = branch ? await getBranchPricingRule(db, tenant.id, branch.id) : null

  const rows = await db
    .select({
      id: products.id,
      categoryId: products.categoryId,
      name: products.name,
      imageUrl: products.imageUrl,
      priceSen: products.priceSen,
      serviceDate: products.serviceDate,
      servicePeriod: products.servicePeriod,
      orderCutoffAt: products.orderCutoffAt,
      weeklyDay: products.weeklyDay,
      weeklyCutoffTime: products.weeklyCutoffTime,
      isPublic: products.isPublic,
      isAvailable: products.isAvailable,
      addonConfig: products.addonConfig,
    })
    .from(products)
    .where(
      scoped(products, tenant.id, and(eq(products.isPublic, true), eq(products.isAvailable, true), branch
        ? or(eq(products.regionId, branch.regionId), and(isNull(products.regionId), eq(products.branchId, branch.id)))
        : isNull(products.branchId))),
    )

  const ordinaryProducts = rows.filter((product) => !isScheduledMeal(product))
  const scheduledRows = rows.filter(isScheduledMeal)
  const weeklyRows = scheduledRows.filter(isWeeklyMeal)
  const now = new Date()
  const malaysiaToday = getMalaysiaDate(now)
  const requestedDate = c.req.query('date')
  if (requestedDate && !isValidServiceDate(requestedDate)) return c.json({ error: 'invalid_service_date' }, 400)
  const serviceDate = requestedDate ?? malaysiaToday
  const datedRows = scheduledRows.filter((product) => !isWeeklyMeal(product) && product.serviceDate === serviceDate)
  const expandedWeeklyRows = branch
    ? requestedDate
      ? weeklyRows.flatMap((product) => expandWeeklyProduct(product, serviceDate).filter((meal) => meal.serviceDate === serviceDate))
      : weeklyRows.flatMap((product) => expandWeeklyProduct(product, malaysiaToday))
    : []
  const scheduledProducts = branch
    ? await resolveEffectiveProductPrices(db, tenant.id, branch.id, requestedDate
      ? filterScheduledMealsForDate([...datedRows, ...expandedWeeklyRows], serviceDate, now)
      : filterOpenScheduledMeals([...datedRows, ...expandedWeeklyRows], now))
    : []
  return c.json({
    products: [
      ...ordinaryProducts.map(({ isPublic, isAvailable, weeklyDay, weeklyCutoffTime, ...product }) => ({
        ...product,
        deliveryFeeSen: branchPricing?.deliveryFeeSen ?? 0,
        pricingRuleName: branchPricing?.name ?? null,
      })),
      ...scheduledProducts.map(({ effectivePriceSen, pricingRuleName, deliveryFeeSen, isPublic, isAvailable, weeklyDay, weeklyCutoffTime, ...product }) => ({
        ...product,
        priceSen: effectivePriceSen,
        deliveryFeeSen,
        orderCutoffAt: product.orderCutoffAt?.toISOString() ?? null,
      })),
    ],
  })
})

const createOrderSchema = z.object({
  idempotencyKey: z.string().min(1).max(100),
  customer: z.object({
    name: z.string().regex(/^[A-Za-z]{1,3}$/),
    // Malaysian mobile numbers accepted by the storefront must begin with
    // 011–019 and contain exactly 10 or 11 digits in total.
    phone: z.string().regex(/^01[1-9]\d{7,8}$/),
  }),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().min(1).max(100),
        serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        options: z.record(z.string(), z.record(z.string(), z.number().int().min(0).max(100))).optional(),
      }),
    )
    .min(1)
    .max(50),
})

publicRoutes.post('/orders', async (c) => {
  if (!c.req.header('content-type')?.includes('multipart/form-data')) return c.json({ error: 'payment_receipt_required' }, 400)
  const body = await c.req.parseBody().catch(() => null)
  const file = body?.file
  if (!isUploadFile(file)) return c.json({ error: 'payment_receipt_required' }, 400)
  const validated = await validateUpload(file, 'receipt')
  const uploadError = uploadErrorResponse(validated)
  if (uploadError) return c.json({ error: uploadError.error }, uploadError.status as 400 | 413)
  if (!validated || validated === 'too_large' || validated.bytes.byteLength === 0) return c.json({ error: 'invalid_file' }, 400)
  let payload: unknown
  try { payload = JSON.parse(String(body?.order ?? '')) } catch { return c.json({ error: 'invalid_input' }, 400) }
  const parsed = createOrderSchema.safeParse(payload)
  if (!parsed.success) {
    return c.json({ error: 'invalid_input' }, 400)
  }

  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const db = createDb(c.env)
  const key = `private/${tenant.id}/order-receipts/${newId('receipt')}.${validated.extension}`
  let persisted = false

  try {
    await c.env.DOCS_BUCKET.put(key, validated.bytes, { httpMetadata: { contentType: validated.contentType } })
    const order = await createOrder(db, tenant.id, { ...parsed.data, receipt: { key, contentType: validated.contentType } }, branch?.id ?? null)
    persisted = Boolean(order)
    if (order?.paymentReceiptKey !== key) await c.env.DOCS_BUCKET.delete(key)
    if (!order) {
      return c.json({ error: 'order_failed' }, 500)
    }
    const items = await db.select({
      name: orderItems.productNameSnapshot, quantity: orderItems.quantity,
      date: orderItems.preparationDateSnapshot, period: orderItems.preparationPeriodSnapshot,
    }).from(orderItems).where(and(eq(orderItems.tenantId, tenant.id), eq(orderItems.orderId, order.id)))
    return c.json(
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        totalSen: order.totalSen,
        deliveryFeeSen: order.deliveryFeeSenSnapshot,
        pricingRuleName: order.pricingRuleNameSnapshot,
        status: order.status,
        storeName: branch?.name ?? null,
        items,
      },
      201,
    )
  } catch (err) {
    if (!persisted) await c.env.DOCS_BUCKET.delete(key)
    if (err instanceof OrderValidationError) {
      return c.json({ error: err.message === 'order_cutoff_passed' ? 'order_cutoff_passed' : 'invalid_order', cutoffAt: err.cutoffAt?.toISOString() }, 400)
    }
    throw err
  }
})

publicRoutes.post('/orders/:orderId/payment-receipt', async (c) => {
  const tenant = c.get('publicTenant')
  const branch = c.get('publicBranch')
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const [order] = await db.select({ id: orders.id, paymentReceiptKey: orders.paymentReceiptKey }).from(orders).where(scoped(orders, tenant.id, and(eq(orders.id, orderId), branch ? eq(orders.branchId, branch.id) : isNull(orders.branchId)))).limit(1)
  if (!order) return c.json({ error: 'not_found' }, 404)
  const body = await c.req.parseBody()
  const file = body.file
  if (!isUploadFile(file)) return c.json({ error: 'invalid_file' }, 400)
  const validated = await validateUpload(file, 'receipt')
  const uploadError = uploadErrorResponse(validated)
  if (uploadError) return c.json({ error: uploadError.error }, uploadError.status as 400 | 413)
  if (!validated || validated === 'too_large') return c.json({ error: 'invalid_file' }, 400)
  const key = `private/${tenant.id}/orders/${orderId}/payment-receipt.${validated.extension}`
  await c.env.DOCS_BUCKET.put(key, validated.bytes, { httpMetadata: { contentType: validated.contentType } })
  if (order.paymentReceiptKey && order.paymentReceiptKey !== key) await c.env.DOCS_BUCKET.delete(order.paymentReceiptKey)
  await db.update(orders).set({
    paymentReceiptKey: key,
    paymentReceiptContentType: validated.contentType,
    paymentReceiptUploadedAt: new Date(),
    paymentReceiptCleanupStatus: 'active',
    paymentReceiptDeletedAt: null,
  }).where(scoped(orders, tenant.id, eq(orders.id, orderId)))
  return c.json({ orderId, uploaded: true })
})

publicRoutes.delete('/orders/:orderId/payment-receipt', async (c) => {
  return c.json({ error: 'receipt_required_for_order' }, 403)
})
