import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { requireAuth, requirePlatformAdmin, requireRole, requireTenant } from '../auth/middleware'
import { normalizeUsername } from '../auth/username'
import { hashPassword } from '../auth/password'
import { createDb } from '../db/client'
import { chunkRowsForParameterLimit } from '../db/batching'
import {
  accountWhatsappSettings,
  accountKitchenSchedules,
  accountKitchenDeliveries,
  accountOrderListSchedules,
  accountOrderListDeliveries,
  accountOrderListDeliveryOrders,
  auditLogs,
  branchAliases,
  branches,
  categories,
  customers,
  memberships,
  notificationJobs,
  notificationAttempts,
  orderItems,
  orders,
  productImages,
  products,
  pricingRules,
  regions,
  scheduledMealPrices,
  sessions,
  tenantSettings,
  tenants,
  users,
} from '../db/schema'
import { newId } from '../lib/id'
import { scoped } from '../repositories/scoped'
import { loadOrderPdfFont, renderOrderPdf } from '../services/order-pdf'
import { renderPendingOrderList, sendOrderListNow, sendWhatsappTestMessage, WhatsappError } from '../services/notifications'
import { malaysiaKitchenClock, retryKitchenAutoDelivery } from '../services/kitchen-auto-send'
import { retryOrderListAutoDelivery } from '../services/order-list-auto-send'
import { decryptSecret, encryptSecret } from '../services/secret-crypto'
import { isUploadFile, uploadErrorResponse, validateUpload } from '../services/uploads'
import { parseMalaysiaCutoff } from '../services/scheduled-meals'
import { getCloudflareStorageUsage } from '../services/cloudflare-storage'
import type { AppVariables, Env } from '../types'
import { productKitchenCategories, addonKitchenCategories } from '../../../../shared/kitchen'

export const dashboardRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>()
type DashboardContext = Context<{ Bindings: Env; Variables: AppVariables }>

dashboardRoutes.use('*', requireAuth, requireTenant)

const orderStatuses = ['pending', 'confirmed', 'preparing', 'completed', 'cancelled'] as const
const statusSchema = z.object({ status: z.enum(orderStatuses) })

const allowedTransitions: Record<(typeof orderStatuses)[number], readonly string[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
}

const createDashboardUserSchema = z.object({
  username: z.string().trim().min(1).max(32),
  password: z.string().min(8).max(200),
  role: z.enum(['admin', 'staff', 'viewer']),
})

const updateDashboardUserSchema = z.object({
  username: z.string().trim().min(3).max(32).optional(),
  role: z.enum(['admin', 'staff', 'viewer']).optional(),
  password: z.string().min(8).max(200).optional(),
}).refine((value) => value.username !== undefined || value.role !== undefined || value.password !== undefined)

const pricingRuleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  deliveryFeeSen: z.number().int().min(0).max(100000000).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
})
const branchPricingRuleSchema = z.object({ pricingRuleId: z.string().min(1).nullable() })

dashboardRoutes.get('/cloudflare-storage', requirePlatformAdmin, async (c) => {
  const usage = await getCloudflareStorageUsage(c.env)
  if (!usage) return c.json({ error: 'cloudflare_usage_not_configured' }, 503)
  return c.json(usage, 200, { 'Cache-Control': 'private, no-store' })
})

dashboardRoutes.get('/users', requirePlatformAdmin, async (c) => {
  const rows = await createDb(c.env)
    .select({
      id: users.id,
      username: users.username,
      role: memberships.role,
      tenantId: tenants.id,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(eq(users.isPlatformAdmin, false))
    .orderBy(asc(tenants.name), asc(users.username))
  const currentUserId = c.get('auth').userId
  return c.json({ users: rows.map((row) => ({ ...row, isCurrentUser: row.id === currentUserId })) })
})

dashboardRoutes.post('/users', requirePlatformAdmin, async (c) => {
  const parsed = createDashboardUserSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)

  const username = normalizeUsername(parsed.data.username)
  if (!username) return c.json({ error: 'invalid_input' }, 400)
  const email = `${username}@internal.invalid`
  const db = createDb(c.env)
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1)
  if (existing) return c.json({ error: 'username_taken' }, 409)

  const userId = newId('user')
  const membershipId = newId('mem')
  const tenantId = newId('tenant')
  const tenantSlug = `account-${userId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`
  const tenantName = username
  const passwordHash = await hashPassword(parsed.data.password)
  try {
    await db.batch([
      db.insert(users).values({ id: userId, username, email, passwordHash }),
      db.insert(tenants).values({ id: tenantId, accountUserId: userId, name: tenantName, slug: tenantSlug, status: 'active' }),
      db.insert(memberships).values({ id: membershipId, userId, tenantId, role: parsed.data.role }),
      db.insert(tenantSettings).values({ tenantId, businessInfo: { design: 'clean' } }),
    ])
  } catch (err) {
    if (String(err).includes('users_username_unique')) return c.json({ error: 'username_taken' }, 409)
    if (String(err).includes('tenants_slug_unique')) return c.json({ error: 'slug_taken' }, 409)
    throw err
  }

  return c.json({
    user: { id: userId, username, role: parsed.data.role },
    membership: { id: membershipId, tenantId, role: parsed.data.role },
    organization: { tenantId, name: tenantName, slug: tenantSlug },
  }, 201)
})

dashboardRoutes.patch('/users/:userId', requirePlatformAdmin, async (c) => {
  const parsed = updateDashboardUserSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)

  const auth = c.get('auth')
  const userId = c.req.param('userId')
  if (userId === auth.userId) return c.json({ error: 'cannot_edit_self' }, 403)

  const db = createDb(c.env)
  const [target] = await db
    .select({ userId: memberships.userId, tenantId: memberships.tenantId, username: users.username, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.userId, userId), eq(users.isPlatformAdmin, false)))
    .limit(1)
  if (!target) return c.json({ error: 'not_found' }, 404)

  let username: string | undefined
  if (parsed.data.username !== undefined) {
    const normalizedUsername = normalizeUsername(parsed.data.username)
    if (!normalizedUsername) return c.json({ error: 'invalid_input' }, 400)
    username = normalizedUsername
  }
  if (username !== undefined && username !== target.username) {
    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1)
    if (existing) return c.json({ error: 'username_taken' }, 409)
  }

  const statements: any[] = []
  if (username !== undefined && username !== target.username) {
    statements.push(db.update(users).set({ username }).where(eq(users.id, userId)))
    statements.push(db.delete(sessions).where(eq(sessions.userId, userId)))
  }
  if (parsed.data.role !== undefined) {
    statements.push(db.update(memberships).set({ role: parsed.data.role }).where(and(eq(memberships.tenantId, target.tenantId), eq(memberships.userId, userId))))
  }
  if (parsed.data.password !== undefined) {
    statements.push(db.update(users).set({ passwordHash: await hashPassword(parsed.data.password) }).where(eq(users.id, userId)))
    statements.push(db.delete(sessions).where(eq(sessions.userId, userId)))
  }
  if (statements.length > 0) {
    try {
      await db.batch(statements as [any, ...any[]])
    } catch (err) {
      if (String(err).includes('users_username_unique')) return c.json({ error: 'username_taken' }, 409)
      throw err
    }
  }

  return c.json({
    user: { id: userId, username: username ?? target.username, role: parsed.data.role ?? target.role },
    updated: {
      username: username !== undefined && username !== target.username,
      role: parsed.data.role !== undefined,
      password: parsed.data.password !== undefined,
    },
  })
})

const branchSchema = z.object({
  regionId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  address: z.string().trim().max(240).nullable().optional(),
  deliveryPeriod: z.enum(['lunch', 'dinner']).nullable().optional(),
  syncDefault: z.boolean().default(false),
  makeDefault: z.boolean().default(false),
})

const regionSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
})

const nameUpdateSchema = z.object({ name: z.string().trim().min(1).max(120) })
const branchMealPeriodsSchema = z.object({ availableMealPeriods: z.array(z.enum(['lunch', 'dinner'])).max(2) })

dashboardRoutes.get('/regions', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const rows = await createDb(c.env)
    .select({ id: regions.id, tenantId: regions.tenantId, name: regions.name, slug: regions.slug, isDefault: regions.isDefault, paymentQrKey: regions.paymentQrKey })
    .from(regions)
    .where(eq(regions.tenantId, tenantId))
    .orderBy(desc(regions.isDefault), asc(regions.name))
  return c.json({ regions: rows.map(({ paymentQrKey, ...region }) => ({ ...region, hasPaymentQr: Boolean(paymentQrKey) })) })
})

dashboardRoutes.post('/regions', requireRole('admin'), async (c) => {
  const parsed = regionSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const db = createDb(c.env)
  const [existing] = await db.select({ id: regions.id }).from(regions)
    .where(and(eq(regions.tenantId, tenantId), eq(regions.slug, parsed.data.slug))).limit(1)
  if (existing) return c.json({ error: 'slug_taken' }, 409)
  const region = { id: newId('region'), tenantId, name: parsed.data.name, slug: parsed.data.slug, isDefault: false }
  await db.insert(regions).values(region)
  return c.json({ region }, 201)
})

dashboardRoutes.patch('/regions/:regionId', requireRole('admin'), async (c) => {
  const parsed = nameUpdateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const regionId = c.req.param('regionId')
  const result = await createDb(c.env).update(regions).set({ name: parsed.data.name })
    .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ regionId, name: parsed.data.name })
})

dashboardRoutes.delete('/regions/:regionId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const regionId = c.req.param('regionId')
  const db = createDb(c.env)
  const [region] = await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId))).limit(1)
  if (!region) return c.json({ error: 'not_found' }, 404)
  const [branch, product, category, alias] = await Promise.all([
    db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, regionId))).limit(1),
    db.select({ id: products.id }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.regionId, regionId))).limit(1),
    db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, tenantId), eq(categories.regionId, regionId))).limit(1),
    db.select({ slug: branchAliases.slug }).from(branchAliases).where(eq(branchAliases.regionId, regionId)).limit(1),
  ])
  if (branch.length || product.length || category.length || alias.length) return c.json({ error: 'region_in_use' }, 409)
  const result = await db.delete(regions).where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  if (region.paymentQrKey) await c.env.DOCS_BUCKET.delete(region.paymentQrKey)
  return c.json({ deleted: true, regionId })
})

dashboardRoutes.post('/regions/:regionId/payment-qr', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const regionId = c.req.param('regionId')
  const db = createDb(c.env)
  const [region] = await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId))).limit(1)
  if (!region) return c.json({ error: 'not_found' }, 404)
  const body = await c.req.parseBody()
  const file = body.file
  if (!isUploadFile(file)) return c.json({ error: 'invalid_file' }, 400)
  const validated = await validateUpload(file, 'qr')
  const uploadError = uploadErrorResponse(validated)
  if (uploadError) return c.json({ error: uploadError.error }, uploadError.status as 400 | 413)
  if (!validated || validated === 'too_large') return c.json({ error: 'invalid_file' }, 400)
  const key = `private/${tenantId}/regions/${regionId}/payment-qr-${newId('qr')}.${validated.extension}`
  await c.env.DOCS_BUCKET.put(key, validated.bytes, { httpMetadata: { contentType: validated.contentType } })
  try {
    await db.update(regions).set({ paymentQrKey: key })
      .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId)))
  } catch (error) {
    await c.env.DOCS_BUCKET.delete(key)
    throw error
  }
  if (region.paymentQrKey && region.paymentQrKey !== key) {
    const [legacy] = await db.select({ id: branches.id }).from(branches)
      .where(and(eq(branches.tenantId, tenantId), eq(branches.paymentQrKey, region.paymentQrKey))).limit(1)
    if (!legacy) await c.env.DOCS_BUCKET.delete(region.paymentQrKey)
  }
  return c.json({ regionId, paymentQrUrl: `/api/dashboard/regions/${regionId}/payment-qr` })
})

dashboardRoutes.delete('/regions/:regionId/payment-qr', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const regionId = c.req.param('regionId')
  const db = createDb(c.env)
  const [region] = await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId))).limit(1)
  if (!region) return c.json({ error: 'not_found' }, 404)
  await db.update(regions).set({ paymentQrKey: null }).where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId)))
  if (region.paymentQrKey) {
    const [legacy] = await db.select({ id: branches.id }).from(branches)
      .where(and(eq(branches.tenantId, tenantId), eq(branches.paymentQrKey, region.paymentQrKey))).limit(1)
    if (!legacy) await c.env.DOCS_BUCKET.delete(region.paymentQrKey)
  }
  return c.json({ regionId, paymentQrUrl: null })
})

dashboardRoutes.get('/regions/:regionId/payment-qr', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const [region] = await createDb(c.env).select({ paymentQrKey: regions.paymentQrKey }).from(regions)
    .where(and(eq(regions.id, c.req.param('regionId')), eq(regions.tenantId, tenantId))).limit(1)
  if (!region?.paymentQrKey) return c.json({ error: 'not_found' }, 404)
  const object = await c.env.DOCS_BUCKET.get(region.paymentQrKey)
  if (!object) return c.json({ error: 'not_found' }, 404)
  return new Response(object.body, { headers: { 'content-type': object.httpMetadata?.contentType ?? 'image/png', 'cache-control': 'private, no-store' } })
})

dashboardRoutes.get('/branches', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const regionId = c.req.query('regionId')
  if (regionId) {
    const [region] = await createDb(c.env).select({ id: regions.id }).from(regions)
      .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId))).limit(1)
    if (!region) return c.json({ error: 'not_found' }, 404)
  }
  const rows = await createDb(c.env)
    .select({ id: branches.id, tenantId: branches.tenantId, regionId: branches.regionId, name: branches.name, slug: branches.slug, address: branches.address, isDefault: branches.isDefault, pricingRuleId: branches.pricingRuleId, deliveryPeriod: branches.deliveryPeriod, availableMealPeriods: branches.availableMealPeriods, paymentQrKey: branches.paymentQrKey })
    .from(branches)
    .where(and(eq(branches.tenantId, tenantId), regionId ? eq(branches.regionId, regionId) : undefined))
    .orderBy(desc(branches.isDefault), asc(branches.name))
  return c.json({ branches: rows.map(({ paymentQrKey, ...row }) => ({ ...row, hasPaymentQr: Boolean(paymentQrKey) })) })
})

dashboardRoutes.get('/pricing-rules', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const rows = await createDb(c.env)
    .select()
    .from(pricingRules)
    .where(eq(pricingRules.tenantId, tenantId))
    .orderBy(asc(pricingRules.sortOrder), asc(pricingRules.name))
  return c.json({ pricingRules: rows })
})

dashboardRoutes.post('/pricing-rules', requireRole('admin'), async (c) => {
  const parsed = pricingRuleSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const rule = {
    id: newId('price-rule'),
    tenantId,
    name: parsed.data.name,
    deliveryFeeSen: parsed.data.deliveryFeeSen ?? 0,
    isActive: parsed.data.isActive ?? true,
    sortOrder: parsed.data.sortOrder ?? 0,
  }
  try {
    await createDb(c.env).insert(pricingRules).values(rule)
  } catch {
    return c.json({ error: 'name_taken' }, 409)
  }
  return c.json({ pricingRule: rule }, 201)
})

dashboardRoutes.patch('/pricing-rules/:pricingRuleId', requireRole('admin'), async (c) => {
  const parsed = pricingRuleSchema.partial().safeParse(await c.req.json().catch(() => null))
  if (!parsed.success || Object.keys(parsed.data).length === 0) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const result = await createDb(c.env)
    .update(pricingRules)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(and(eq(pricingRules.id, c.req.param('pricingRuleId')), eq(pricingRules.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ pricingRuleId: c.req.param('pricingRuleId'), ...parsed.data })
})

dashboardRoutes.delete('/pricing-rules/:pricingRuleId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const pricingRuleId = c.req.param('pricingRuleId')
  const db = createDb(c.env)
  const [branchReference, priceReference] = await Promise.all([
    db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.pricingRuleId, pricingRuleId))).limit(1),
    db.select({ id: scheduledMealPrices.id }).from(scheduledMealPrices).where(and(eq(scheduledMealPrices.tenantId, tenantId), eq(scheduledMealPrices.pricingRuleId, pricingRuleId))).limit(1),
  ])
  if (branchReference.length > 0 || priceReference.length > 0) return c.json({ error: 'pricing_rule_in_use' }, 409)
  const result = await db.delete(pricingRules).where(and(eq(pricingRules.id, pricingRuleId), eq(pricingRules.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ deleted: true })
})

dashboardRoutes.patch('/branches/:branchId/pricing-rule', requireRole('admin'), async (c) => {
  const parsed = branchPricingRuleSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const db = createDb(c.env)
  if (parsed.data.pricingRuleId) {
    const [rule] = await db.select({ id: pricingRules.id }).from(pricingRules)
      .where(and(eq(pricingRules.id, parsed.data.pricingRuleId), eq(pricingRules.tenantId, tenantId))).limit(1)
    if (!rule) return c.json({ error: 'invalid_pricing_rule' }, 400)
  }
  const result = await db.update(branches).set({ pricingRuleId: parsed.data.pricingRuleId })
    .where(and(eq(branches.id, c.req.param('branchId')), eq(branches.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ branchId: c.req.param('branchId'), pricingRuleId: parsed.data.pricingRuleId })
})

dashboardRoutes.post('/branches', requireRole('admin'), async (c) => {
  const parsed = branchSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const db = createDb(c.env)
  const [region] = await db.select({ id: regions.id }).from(regions).where(and(eq(regions.id, parsed.data.regionId), eq(regions.tenantId, tenantId))).limit(1)
  if (!region) return c.json({ error: 'not_found' }, 404)
  const branchId = newId('branch')
  const slug = parsed.data.slug ?? `store-${branchId.slice('branch_'.length)}`
  const [existingSlug] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.regionId, parsed.data.regionId), eq(branches.slug, slug))).limit(1)
  if (existingSlug) return c.json({ error: 'slug_taken' }, 409)
  const [existingDefault] = await db.select({ id: branches.id, pricingRuleId: branches.pricingRuleId }).from(branches).where(and(eq(branches.regionId, parsed.data.regionId), eq(branches.isDefault, true))).limit(1)
  const [defaultRule] = existingDefault?.pricingRuleId ? await db.select({ id: pricingRules.id }).from(pricingRules)
    .where(and(eq(pricingRules.id, existingDefault.pricingRuleId), eq(pricingRules.tenantId, tenantId), eq(pricingRules.isActive, true))).limit(1) : []
  const makeDefault = parsed.data.makeDefault || !existingDefault
  const statements: any[] = []
  if (makeDefault && existingDefault) statements.push(db.update(branches).set({ isDefault: false }).where(eq(branches.id, existingDefault.id)))
  statements.push(db.insert(branches).values({ id: branchId, tenantId, regionId: parsed.data.regionId, name: parsed.data.name, slug, address: parsed.data.address ?? null, deliveryPeriod: parsed.data.deliveryPeriod ?? null, pricingRuleId: defaultRule?.id ?? null, isDefault: makeDefault }))

  if (parsed.data.syncDefault) {
    const sourceBranchId = existingDefault?.id ?? null
    const sourceCategories = await db.select().from(categories).where(and(eq(categories.tenantId, tenantId), isNull(categories.regionId), branchPredicate(categories, sourceBranchId)))
    const categoryMap = new Map<string, string>()
    for (const category of sourceCategories) categoryMap.set(category.id, newId('cat'))
    for (const categoryRows of chunkRowsForParameterLimit(sourceCategories, 5)) {
      statements.push(db.insert(categories).values(categoryRows.map((category) => ({ id: categoryMap.get(category.id)!, tenantId, branchId, name: category.name, sortOrder: category.sortOrder }))))
    }
    const sourceProducts = await db.select().from(products).where(and(eq(products.tenantId, tenantId), isNull(products.regionId), branchPredicate(products, sourceBranchId)))
    for (const productRows of chunkRowsForParameterLimit(sourceProducts, 16)) {
      statements.push(db.insert(products).values(productRows.map((product) => ({ id: newId('prod'), tenantId, branchId, categoryId: product.categoryId ? categoryMap.get(product.categoryId) ?? null : null, name: product.name, imageUrl: product.imageUrl, priceSen: product.priceSen, addonConfig: product.addonConfig, kitchenCategory: product.kitchenCategory, isPublic: product.isPublic, isAvailable: product.isAvailable, serviceDate: product.serviceDate, servicePeriod: product.servicePeriod, orderCutoffAt: product.orderCutoffAt, weeklyDay: product.weeklyDay, weeklyCutoffTime: product.weeklyCutoffTime }))))
    }
  }
  await db.batch(statements as [any, ...any[]])
  return c.json({ branch: { id: branchId, tenantId, regionId: parsed.data.regionId, name: parsed.data.name, slug, address: parsed.data.address ?? null, deliveryPeriod: parsed.data.deliveryPeriod ?? null, pricingRuleId: defaultRule?.id ?? null, isDefault: makeDefault }, syncedDefault: parsed.data.syncDefault }, 201)
})

dashboardRoutes.patch('/branches/:branchId', requireRole('admin'), async (c) => {
  const parsed = nameUpdateSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const branchId = c.req.param('branchId')
  const result = await createDb(c.env).update(branches).set({ name: parsed.data.name })
    .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ branchId, name: parsed.data.name })
})

dashboardRoutes.patch('/branches/:branchId/meal-periods', requireRole('admin'), async (c) => {
  const parsed = branchMealPeriodsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const branchId = c.req.param('branchId')
  const periods = [...new Set(parsed.data.availableMealPeriods)]
  const result = await createDb(c.env).update(branches).set({ availableMealPeriods: JSON.stringify(periods) })
    .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId)))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ branchId, availableMealPeriods: periods })
})

dashboardRoutes.delete('/branches/:branchId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branchId = c.req.param('branchId')
  const db = createDb(c.env)
  const [branch] = await db.select({ id: branches.id, regionId: branches.regionId, isDefault: branches.isDefault, paymentQrKey: branches.paymentQrKey })
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId)))
    .limit(1)
  if (!branch) return c.json({ error: 'not_found' }, 404)

  const [orderReference] = await db.select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.branchId, branchId)))
    .limit(1)
  if (orderReference) return c.json({ error: 'branch_in_use' }, 409)

  const branchCategories = await db.select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.tenantId, tenantId), eq(categories.branchId, branchId), isNull(categories.regionId)))
  const branchProducts = await db.select({ id: products.id, categoryId: products.categoryId })
    .from(products)
    .where(and(eq(products.tenantId, tenantId), eq(products.branchId, branchId), isNull(products.regionId)))
  const productIds = branchProducts.map((product) => product.id)
  const categoryIds = branchCategories.map((category) => category.id)
  const imageKeys = productIds.length > 0
    ? await db.select({ r2Key: productImages.r2Key })
      .from(productImages)
      .where(and(eq(productImages.tenantId, tenantId), inArray(productImages.productId, productIds)))
    : []

  const statements: any[] = []
  statements.push(db.update(products).set({ branchId: null })
    .where(and(eq(products.tenantId, tenantId), eq(products.branchId, branchId), eq(products.regionId, branch.regionId))))
  statements.push(db.update(categories).set({ branchId: null })
    .where(and(eq(categories.tenantId, tenantId), eq(categories.branchId, branchId), eq(categories.regionId, branch.regionId))))
  if (productIds.length > 0) {
    statements.push(db.delete(productImages).where(and(eq(productImages.tenantId, tenantId), inArray(productImages.productId, productIds))))
    statements.push(db.delete(scheduledMealPrices).where(and(eq(scheduledMealPrices.tenantId, tenantId), inArray(scheduledMealPrices.productId, productIds))))
    statements.push(db.delete(products).where(and(eq(products.tenantId, tenantId), inArray(products.id, productIds))))
  }
  if (categoryIds.length > 0) {
    statements.push(db.delete(categories).where(and(eq(categories.tenantId, tenantId), inArray(categories.id, categoryIds))))
  }
  statements.push(db.delete(branches).where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId))))
  await db.batch(statements as [any, ...any[]])

  if (branch.paymentQrKey) {
    const [region] = await db.select({ paymentQrKey: regions.paymentQrKey }).from(regions)
      .where(and(eq(regions.id, branch.regionId), eq(regions.tenantId, tenantId))).limit(1)
    if (branch.paymentQrKey !== region?.paymentQrKey) await c.env.DOCS_BUCKET.delete(branch.paymentQrKey)
  }
  await Promise.all(imageKeys.map((image) => c.env.DOCS_BUCKET.delete(image.r2Key)))
  if (branch.isDefault) {
    const [replacement] = await db.select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, branch.regionId)))
      .orderBy(asc(branches.name))
      .limit(1)
    if (replacement) await db.update(branches).set({ isDefault: true }).where(eq(branches.id, replacement.id))
  }
  return c.json({ deleted: true, branchId })
})

dashboardRoutes.post('/branches/:branchId/default', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branchId = c.req.param('branchId')
  const [branch] = await createDb(c.env).select({ id: branches.id, regionId: branches.regionId }).from(branches).where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId))).limit(1)
  if (!branch) return c.json({ error: 'not_found' }, 404)
  const db = createDb(c.env)
  await db.batch([
    db.update(branches).set({ isDefault: false }).where(eq(branches.regionId, branch.regionId)),
    db.update(branches).set({ isDefault: true }).where(eq(branches.id, branchId)),
  ])
  return c.json({ branchId, isDefault: true })
})

function parsePagination(c: DashboardContext) {
  const rawLimit = Number(c.req.query('limit') ?? '25')
  const rawOffset = Number(c.req.query('offset') ?? '0')
  return {
    limit: Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 25,
    offset: Number.isInteger(rawOffset) ? Math.max(rawOffset, 0) : 0,
  }
}

function parseOptionalStatus(value: string | undefined) {
  if (!value) return undefined
  return orderStatuses.includes(value as (typeof orderStatuses)[number])
    ? (value as (typeof orderStatuses)[number])
    : null
}

const dashboardDatePattern = /^\d{4}-\d{2}-\d{2}$/

function validDashboardDate(value: string | undefined): value is string {
  if (!value || !dashboardDatePattern.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function malaysiaDateString(now = new Date()) {
  return new Date(now.getTime() + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10)
}

type DashboardOrderDateBasis = 'service' | 'order'
type DashboardOrderDateFilter = { basis: DashboardOrderDateBasis; mode: 'all' } | { basis: DashboardOrderDateBasis; mode: 'range'; fromDate: string; toDate: string }

function parseDashboardOrderDateFilter(c: DashboardContext): DashboardOrderDateFilter | null {
  const basis = c.req.query('dateBasis') ?? 'service'
  if (basis !== 'service' && basis !== 'order') return null
  const scope = c.req.query('dateScope') ?? 'today'
  if (scope === 'all') return { basis, mode: 'all' }
  if (scope !== 'today' && scope !== 'range') return null
  const fromDate = scope === 'today' ? malaysiaDateString() : c.req.query('fromDate')
  const toDate = scope === 'today' ? fromDate : c.req.query('toDate')
  if (!validDashboardDate(fromDate) || !validDashboardDate(toDate) || fromDate > toDate) return null
  return { basis, mode: 'range', fromDate, toDate }
}

async function resolveBranch(c: DashboardContext): Promise<{ id: string; tenantId: string; name: string; slug: string | null; address: string | null; isDefault: boolean } | null | false> {
  const branchId = c.req.query('branchId')
  if (!branchId) return null
  const tenantId = c.get('tenant').tenantId
  const [branch] = await createDb(c.env)
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.tenantId, tenantId)))
    .limit(1)
  return branch ?? false
}

async function resolveRegion(c: DashboardContext): Promise<{ id: string } | null | false> {
  const regionId = c.req.query('regionId')
  if (!regionId) return null
  const tenantId = c.get('tenant').tenantId
  const [region] = await createDb(c.env)
    .select({ id: regions.id })
    .from(regions)
    .where(and(eq(regions.id, regionId), eq(regions.tenantId, tenantId)))
    .limit(1)
  return region ?? false
}

function branchPredicate<T extends { branchId: any }>(table: T, branchId: string | null) {
  return branchId ? eq(table.branchId, branchId) : isNull(table.branchId)
}

async function resolveCatalogScope(c: DashboardContext) {
  if (c.req.query('regionId')) {
    const region = await resolveRegion(c)
    return region === false ? false : { regionId: region?.id ?? null, branchId: null }
  }
  const branch = await resolveBranch(c)
  return branch === false ? false : { regionId: null, branchId: branch?.id ?? null }
}

function catalogPredicate<T extends { branchId: any; regionId: any }>(table: T, scope: { regionId: string | null; branchId: string | null }) {
  return scope.regionId ? eq(table.regionId, scope.regionId) : and(isNull(table.regionId), branchPredicate(table, scope.branchId))
}

function optionalOrderBranchPredicate<T extends { branchId: any }>(table: T, branchId: string | null) {
  return branchId ? eq(table.branchId, branchId) : undefined
}

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000
export type AnalyticsPeriod = 'today' | 'week' | 'month'

export function getMalaysiaDayStart(now = new Date()) {
  const malaysiaNow = new Date(now.getTime() + MALAYSIA_OFFSET_MS)
  malaysiaNow.setUTCHours(0, 0, 0, 0)
  return new Date(malaysiaNow.getTime() - MALAYSIA_OFFSET_MS)
}

export function getAnalyticsRange(period: AnalyticsPeriod, now = new Date()) {
  const malaysiaNow = new Date(now.getTime() + MALAYSIA_OFFSET_MS)
  const start = new Date(malaysiaNow)
  start.setUTCHours(0, 0, 0, 0)

  if (period === 'week') {
    const daysSinceMonday = (start.getUTCDay() + 6) % 7
    start.setUTCDate(start.getUTCDate() - daysSinceMonday)
  } else if (period === 'month') {
    start.setUTCDate(1)
  }

  return {
    start: new Date(start.getTime() - MALAYSIA_OFFSET_MS),
    end: now,
    granularity: period === 'today' ? 'hour' as const : 'day' as const,
  }
}

dashboardRoutes.get('/summary', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  const region = await resolveRegion(c)
  if (branch === false || region === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const periodParam = c.req.query('period') ?? 'today'
  if (periodParam !== 'today' && periodParam !== 'week' && periodParam !== 'month') return c.json({ error: 'invalid_period' }, 400)
  const period = periodParam as AnalyticsPeriod
  const range = getAnalyticsRange(period)
  const db = createDb(c.env)
  const regionPredicate = region
    ? inArray(orders.branchId, db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, region.id))))
    : undefined
  const rangePredicate = and(optionalOrderBranchPredicate(orders, branchId), regionPredicate, gte(orders.createdAt, range.start), lt(orders.createdAt, range.end))
  // Aggregate in D1 instead of loading every order and item into the Worker.
  // This keeps the response shape the same while avoiding a CPU spike as the
  // selected month or week grows.
  const trendLabel = sql<string>`strftime(${range.granularity === 'hour' ? '%H:00' : '%Y-%m-%d'}, ${orders.createdAt}, 'unixepoch', '+8 hours')`
  const [trendRows, topProductRows] = await Promise.all([
    db.select({
      label: trendLabel,
      orderCount: sql<number>`count(*)`,
      totalSen: sql<number>`coalesce(sum(${orders.totalSen}), 0)`,
    })
      .from(orders)
      .where(scoped(orders, tenantId, rangePredicate))
      .groupBy(trendLabel)
      .orderBy(asc(trendLabel)),
    db.select({
      name: orderItems.productNameSnapshot,
      quantity: sql<number>`coalesce(sum(${orderItems.quantity}), 0)`,
      totalSen: sql<number>`coalesce(sum(${orderItems.quantity} * ${orderItems.unitPriceSenSnapshot}), 0)`,
    })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orderItems.tenantId, tenantId), eq(orders.tenantId, tenantId), rangePredicate))
      .groupBy(orderItems.productNameSnapshot)
      .orderBy(
        desc(sql`sum(${orderItems.quantity})`),
        desc(sql`sum(${orderItems.quantity} * ${orderItems.unitPriceSenSnapshot})`),
      )
      .limit(5),
  ])

  const orderCount = trendRows.reduce((sum, row) => sum + Number(row.orderCount), 0)
  const totalSen = trendRows.reduce((sum, row) => sum + Number(row.totalSen), 0)
  return c.json({
    period,
    orderCount,
    totalSen,
    averageOrderValueSen: orderCount > 0 ? Math.round(totalSen / orderCount) : 0,
    trend: trendRows.map((row) => ({ label: row.label, orderCount: Number(row.orderCount), totalSen: Number(row.totalSen) })),
    topProducts: topProductRows.map((row) => ({ name: row.name, quantity: Number(row.quantity), totalSen: Number(row.totalSen) })),
  })
})

dashboardRoutes.get('/orders', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  const region = await resolveRegion(c)
  if (branch === false || region === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const status = parseOptionalStatus(c.req.query('status'))
  if (status === null) return c.json({ error: 'invalid_status' }, 400)
  const dateFilter = parseDashboardOrderDateFilter(c)
  if (!dateFilter) return c.json({ error: 'invalid_date_range' }, 400)
  const { limit, offset } = parsePagination(c)
  const db = createDb(c.env)
  const regionPredicate = region
    ? inArray(orders.branchId, db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, region.id))))
    : undefined
  const orderDatePredicate = dateFilter.mode === 'all' ? undefined : and(
    gte(orders.createdAt, new Date(`${dateFilter.fromDate}T00:00:00+08:00`)),
    lt(orders.createdAt, new Date(new Date(`${dateFilter.toDate}T00:00:00+08:00`).getTime() + 24 * 60 * 60 * 1000)),
  )
  const serviceDatePredicate = dateFilter.mode === 'all' ? undefined : or(
    sql`exists (
      select 1 from order_items service_filter_items
      where service_filter_items.tenant_id = ${tenantId}
        and service_filter_items.order_id = ${orders.id}
        and coalesce(service_filter_items.preparation_date_snapshot, service_filter_items.service_date_snapshot) >= ${dateFilter.fromDate}
        and coalesce(service_filter_items.preparation_date_snapshot, service_filter_items.service_date_snapshot) <= ${dateFilter.toDate}
    )`,
    sql`not exists (
      select 1 from order_items legacy_filter_items
      where legacy_filter_items.tenant_id = ${tenantId}
        and legacy_filter_items.order_id = ${orders.id}
        and coalesce(legacy_filter_items.preparation_date_snapshot, legacy_filter_items.service_date_snapshot) is not null
    ) and (${orderDatePredicate})`,
  )
  const datePredicate = dateFilter.basis === 'service' ? serviceDatePredicate : orderDatePredicate
  const predicate = scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), regionPredicate, status ? eq(orders.status, status) : undefined, datePredicate))
  const serviceDateSort = sql<string | null>`(
    select min(coalesce(sort_items.preparation_date_snapshot, sort_items.service_date_snapshot))
    from order_items sort_items
    where sort_items.tenant_id = ${tenantId} and sort_items.order_id = ${orders.id}
  )`

  const rows = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      totalSen: orders.totalSen,
      deliveryFeeSenSnapshot: orders.deliveryFeeSenSnapshot,
      pricingRuleNameSnapshot: orders.pricingRuleNameSnapshot,
      createdAt: orders.createdAt,
      customerName: customers.name,
      customerPhone: customers.phone,
      hasPaymentReceipt: orders.paymentReceiptKey,
      paymentReceiptContentType: orders.paymentReceiptContentType,
      paymentReceiptCleanupStatus: orders.paymentReceiptCleanupStatus,
      paymentReceiptDeletedAt: orders.paymentReceiptDeletedAt,
      notificationStatus: notificationJobs.status,
      notificationError: notificationJobs.errorCategory,
      regionName: regions.name,
      branchName: branches.name,
      serviceDateSort,
    })
    .from(orders)
    .innerJoin(
      customers,
      and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)),
    )
    .leftJoin(
      notificationJobs,
      and(eq(notificationJobs.orderId, orders.id), eq(notificationJobs.tenantId, tenantId)),
    )
    .leftJoin(
      branches,
      and(eq(branches.id, orders.branchId), eq(branches.tenantId, tenantId)),
    )
    .leftJoin(
      regions,
      and(eq(regions.id, branches.regionId), eq(regions.tenantId, tenantId)),
    )
    .where(predicate)
    .orderBy(dateFilter.basis === 'service' ? desc(serviceDateSort) : desc(orders.createdAt), desc(orders.createdAt), desc(orders.id))
    .limit(limit)
    .offset(offset)

  const itemDates = rows.length ? await db.select({
    orderId: orderItems.orderId,
    date: sql<string | null>`coalesce(${orderItems.preparationDateSnapshot}, ${orderItems.serviceDateSnapshot})`,
    period: sql<'lunch' | 'dinner' | null>`coalesce(${orderItems.preparationPeriodSnapshot}, ${orderItems.servicePeriodSnapshot})`,
  }).from(orderItems).where(and(eq(orderItems.tenantId, tenantId), inArray(orderItems.orderId, rows.map((row) => row.id)))) : []
  const slotsByOrder = new Map<string, Map<string, { date: string; period: 'lunch' | 'dinner' | null }>>()
  for (const item of itemDates) {
    if (!item.date) continue
    if (!slotsByOrder.has(item.orderId)) slotsByOrder.set(item.orderId, new Map())
    slotsByOrder.get(item.orderId)!.set(`${item.date}:${item.period ?? ''}`, { date: item.date, period: item.period })
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)` })
    .from(orders)
    .where(predicate)

  return c.json({
    orders: rows.map(({ serviceDateSort: _serviceDateSort, ...row }) => ({
      ...row,
      hasPaymentReceipt: Boolean(row.hasPaymentReceipt),
      serviceSlots: [...(slotsByOrder.get(row.id)?.values() ?? [])].sort((a, b) =>
        a.date.localeCompare(b.date) || (a.period === b.period ? 0 : a.period === 'lunch' ? -1 : 1)),
    })),
    pagination: { limit, offset, total: Number(count ?? 0) },
  })
})

dashboardRoutes.post('/orders/order-list/send-now', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const region = await resolveRegion(c)
  if (region === false) return c.json({ error: 'not_found' }, 404)
  try {
    const orderCount = await sendOrderListNow(c.env, tenantId, region?.id)
    if (orderCount === null) return c.json({ error: 'not_found' }, 404)
    if (orderCount === 0) return c.json({ error: 'no_pending_orders' }, 409)
    return c.json({ sent: true, orderCount })
  } catch (error) {
    if (error instanceof WhatsappError) {
      const status = error.code === 'whatsapp_not_configured' ? 503 : 502
      return c.json({ error: error.code }, status)
    }
    console.error('Manual order list send failed', error)
    return c.json({ error: 'order_list_send_failed' }, 500)
  }
})

dashboardRoutes.get('/orders/order-list/pdf', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const region = await resolveRegion(c)
  if (region === false) return c.json({ error: 'not_found' }, 404)
  const requestedPeriod = c.req.query('period')
  if (requestedPeriod && requestedPeriod !== 'lunch' && requestedPeriod !== 'dinner') return c.json({ error: 'invalid_period' }, 400)
  const period = requestedPeriod === 'lunch' || requestedPeriod === 'dinner' ? requestedPeriod : undefined
  const result = await renderPendingOrderList(c.env, tenantId, region?.id, new Date(), period)
  if (!result) return c.json({ error: 'not_found' }, 404)
  if (!result.pdf) return c.json({ error: 'no_pending_orders' }, 409)
  return new Response(result.pdf, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${result.filename}"`,
      'cache-control': 'private, no-store',
    },
  })
})

dashboardRoutes.get('/orders/:orderId', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  if (branch === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const [order] = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      totalSen: orders.totalSen,
      deliveryFeeSenSnapshot: orders.deliveryFeeSenSnapshot,
      pricingRuleNameSnapshot: orders.pricingRuleNameSnapshot,
      createdAt: orders.createdAt,
      hasPaymentReceipt: orders.paymentReceiptKey,
      customer: {
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
      },
    })
    .from(orders)
    .innerJoin(
      customers,
      and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)),
    )
    .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), eq(orders.id, orderId))))
    .limit(1)

  if (!order) return c.json({ error: 'not_found' }, 404)

  const [items, [notification]] = await Promise.all([
    db
      .select()
      .from(orderItems)
      .where(scoped(orderItems, tenantId, eq(orderItems.orderId, orderId)))
      .orderBy(asc(orderItems.id)),
    db
      .select({
        status: notificationJobs.status,
        attemptCount: notificationJobs.attemptCount,
        lastAttemptAt: notificationJobs.lastAttemptAt,
        nextRetryAt: notificationJobs.nextRetryAt,
        errorCategory: notificationJobs.errorCategory,
      })
      .from(notificationJobs)
      .where(scoped(notificationJobs, tenantId, eq(notificationJobs.orderId, orderId)))
      .limit(1),
  ])

  return c.json({ order: { ...order, hasPaymentReceipt: Boolean(order.hasPaymentReceipt), items, notification: notification ?? null } })
})

dashboardRoutes.get('/orders/:orderId/payment-receipt', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  if (branch === false) return c.json({ error: 'not_found' }, 404)
  const orderId = c.req.param('orderId')
  const [order] = await createDb(c.env)
    .select({ orderNumber: orders.orderNumber, paymentReceiptKey: orders.paymentReceiptKey, paymentReceiptContentType: orders.paymentReceiptContentType })
    .from(orders)
    .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branch?.id ?? null), eq(orders.id, orderId))))
    .limit(1)
  if (!order?.paymentReceiptKey) return c.json({ error: 'not_found' }, 404)
  const object = await c.env.DOCS_BUCKET.get(order.paymentReceiptKey)
  if (!object) return c.json({ error: 'not_found' }, 404)
  const extension = order.paymentReceiptContentType === 'application/pdf' ? 'pdf' : 'jpg'
  const disposition = c.req.query('download') === '1'
    ? `attachment; filename="payment-receipt-${order.orderNumber}.${extension}"`
    : 'inline'
  return new Response(object.body, { headers: { 'content-type': order.paymentReceiptContentType ?? object.httpMetadata?.contentType ?? 'application/octet-stream', 'content-disposition': disposition, 'cache-control': 'private, no-store' } })
})

dashboardRoutes.delete('/orders/:orderId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  const region = await resolveRegion(c)
  if (branch === false || region === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const regionPredicate = region
    ? inArray(orders.branchId, db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, region.id))))
    : undefined
  const predicate = scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), regionPredicate, eq(orders.id, orderId)))
  const [order] = await db.select({ id: orders.id, customerId: orders.customerId, paymentReceiptKey: orders.paymentReceiptKey }).from(orders).where(predicate).limit(1)
  if (!order) return c.json({ error: 'not_found' }, 404)

  const [items, [tenantAccount]] = await Promise.all([
    db.select({ serviceDate: orderItems.serviceDateSnapshot, period: orderItems.servicePeriodSnapshot })
      .from(orderItems).where(and(eq(orderItems.tenantId, tenantId), eq(orderItems.orderId, orderId))),
    db.select({ accountUserId: tenants.accountUserId }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
  ])
  const jobs = await db.select({ id: notificationJobs.id }).from(notificationJobs)
    .where(and(eq(notificationJobs.tenantId, tenantId), eq(notificationJobs.orderId, orderId)))
  const orderListDeliveries = await db.select({ deliveryId: accountOrderListDeliveryOrders.deliveryId })
    .from(accountOrderListDeliveryOrders).where(eq(accountOrderListDeliveryOrders.orderId, orderId))
  const [otherCustomerOrder] = await db.select({ id: orders.id }).from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.customerId, order.customerId), sql`${orders.id} <> ${orderId}`)).limit(1)

  // Delete stored order documents before removing the DB references. PDF cache
  // versions are discovered by order ID so older cached versions are removed too.
  if (order.paymentReceiptKey) await c.env.DOCS_BUCKET.delete(order.paymentReceiptKey)
  const pdfPrefix = `private/${tenantId}/orders/${orderId}-`
  let cursor: string | undefined
  do {
    const page = await c.env.DOCS_BUCKET.list({ prefix: pdfPrefix, cursor })
    const pdfKeys = page.objects.filter((object) => object.key.endsWith('.pdf')).map((object) => object.key)
    if (pdfKeys.length) await c.env.DOCS_BUCKET.delete(pdfKeys)
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)

  const deliverySlots = new Map<string, { date: string; period: 'lunch' | 'dinner' }>()
  for (const item of items) {
    if (item.serviceDate && item.period) deliverySlots.set(`${item.serviceDate}:${item.period}`, { date: item.serviceDate, period: item.period })
  }
  const statements: any[] = [
    ...(jobs.length ? [db.delete(notificationAttempts).where(and(eq(notificationAttempts.tenantId, tenantId), inArray(notificationAttempts.jobId, jobs.map((job) => job.id))))] : []),
    db.delete(notificationJobs).where(and(eq(notificationJobs.tenantId, tenantId), eq(notificationJobs.orderId, orderId))),
    db.delete(accountOrderListDeliveryOrders).where(eq(accountOrderListDeliveryOrders.orderId, orderId)),
    db.delete(orderItems).where(and(eq(orderItems.tenantId, tenantId), eq(orderItems.orderId, orderId))),
    db.delete(auditLogs).where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.targetType, 'order'), eq(auditLogs.targetId, orderId))),
    db.delete(orders).where(predicate),
    ...(!otherCustomerOrder ? [db.delete(customers).where(and(eq(customers.id, order.customerId), eq(customers.tenantId, tenantId)))] : []),
  ]
  if (tenantAccount?.accountUserId) {
    for (const delivery of orderListDeliveries) {
      statements.push(db.update(accountOrderListDeliveries)
        .set({ orderCount: sql`max(0, ${accountOrderListDeliveries.orderCount} - 1)`, updatedAt: new Date() })
        .where(and(eq(accountOrderListDeliveries.id, delivery.deliveryId), eq(accountOrderListDeliveries.accountUserId, tenantAccount.accountUserId), eq(accountOrderListDeliveries.status, 'sent'))))
    }
    for (const slot of deliverySlots.values()) {
      statements.push(db.update(accountKitchenDeliveries)
        .set({ orderCount: sql`max(0, ${accountKitchenDeliveries.orderCount} - 1)`, updatedAt: new Date() })
        .where(and(eq(accountKitchenDeliveries.accountUserId, tenantAccount.accountUserId), eq(accountKitchenDeliveries.reportDate, slot.date), eq(accountKitchenDeliveries.period, slot.period), eq(accountKitchenDeliveries.status, 'sent'))))
    }
  }
  await db.batch(statements as [any, ...any[]])
  return c.json({ orderId, deleted: true })
})

dashboardRoutes.get('/orders/:orderId/pdf', requireRole('staff'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  if (branch === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const [row] = await db
    .select({
      orderNumber: orders.orderNumber,
      status: orders.status,
      totalSen: orders.totalSen,
      deliveryFeeSenSnapshot: orders.deliveryFeeSenSnapshot,
      pricingRuleNameSnapshot: orders.pricingRuleNameSnapshot,
      createdAt: orders.createdAt,
      customerName: customers.name,
      customerPhone: customers.phone,
      organizationName: tenants.name,
    })
    .from(orders)
    .innerJoin(
      customers,
      and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)),
    )
    .innerJoin(tenants, eq(tenants.id, tenantId))
    .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), eq(orders.id, orderId))))
    .limit(1)

  if (!row) return c.json({ error: 'not_found' }, 404)
  const items = await db
    .select({
      productNameSnapshot: orderItems.productNameSnapshot,
      unitPriceSenSnapshot: orderItems.unitPriceSenSnapshot,
      quantity: orderItems.quantity,
      optionsSnapshot: orderItems.optionsSnapshot,
    })
    .from(orderItems)
    .where(scoped(orderItems, tenantId, eq(orderItems.orderId, orderId)))
    .orderBy(asc(orderItems.id))

  const key = `private/${tenantId}/orders/${orderId}-v4.pdf`
  const cached = await c.env.DOCS_BUCKET.get(key)
  if (cached) {
    return new Response(cached.body, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="order-${row.orderNumber}.pdf"`,
        'cache-control': 'private, no-store',
      },
    })
  }

  const fontBytes = await loadOrderPdfFont(c.env.DOCS_BUCKET)
  const pdf = await renderOrderPdf({ ...row, items }, { fontBytes })
  await c.env.DOCS_BUCKET.put(key, pdf, {
    httpMetadata: { contentType: 'application/pdf' },
  })
  return new Response(pdf, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="order-${row.orderNumber}.pdf"`,
      'cache-control': 'private, no-store',
    },
  })
})

dashboardRoutes.patch('/orders/:orderId/status', requireRole('staff'), async (c) => {
  const parsed = statusSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)

  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  if (branch === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const userId = c.get('auth').userId
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const [order] = await db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), eq(orders.id, orderId))))
    .limit(1)

  if (!order) return c.json({ error: 'not_found' }, 404)
  if (!allowedTransitions[order.status].includes(parsed.data.status)) {
    return c.json({ error: 'invalid_status_transition' }, 400)
  }

  await db.batch([
    db
      .update(orders)
      .set({ status: parsed.data.status })
      .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), eq(orders.id, orderId)))),
    db.insert(auditLogs).values({
      id: newId('audit'),
      tenantId,
      userId,
      action: 'order.status_changed',
      targetType: 'order',
      targetId: orderId,
    }),
  ])

  return c.json({ orderId, status: parsed.data.status })
})

dashboardRoutes.post('/orders/:orderId/notification/retry', requireRole('staff'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const branch = await resolveBranch(c)
  if (branch === false) return c.json({ error: 'not_found' }, 404)
  const branchId = branch?.id ?? null
  const userId = c.get('auth').userId
  const orderId = c.req.param('orderId')
  const db = createDb(c.env)
  const [order] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(scoped(orders, tenantId, and(optionalOrderBranchPredicate(orders, branchId), eq(orders.id, orderId))))
    .limit(1)
  if (!order) return c.json({ error: 'not_found' }, 404)
  const [job] = await db
    .select()
    .from(notificationJobs)
    .where(scoped(notificationJobs, tenantId, eq(notificationJobs.orderId, orderId)))
    .limit(1)
  if (!job) return c.json({ error: 'not_found' }, 404)
  if (job.status === 'sent' || job.status === 'processing') return c.json({ error: 'notification_not_retryable' }, 409)
  await db.batch([
    db.update(notificationJobs).set({ status: 'pending', nextRetryAt: null, errorCategory: null }).where(eq(notificationJobs.id, job.id)),
    db.insert(auditLogs).values({ id: newId('audit'), tenantId, userId, action: 'notification.retry_requested', targetType: 'notification_job', targetId: job.id }),
  ])
  return c.json({ orderId, status: 'pending' })
})

dashboardRoutes.get('/categories', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const db = createDb(c.env)
  const rows = await db
    .select({ id: categories.id, name: categories.name, sortOrder: categories.sortOrder })
    .from(categories)
    .where(scoped(categories, tenantId, catalogPredicate(categories, scope)))
    .orderBy(asc(categories.sortOrder), asc(categories.name))
  return c.json({ categories: rows })
})

const categorySchema = z.object({ name: z.string().trim().min(1).max(100), sortOrder: z.number().int().min(-10000).max(10000).default(0) })

dashboardRoutes.post('/categories', requireRole('admin'), async (c) => {
  const parsed = categorySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const id = newId('cat')
  await createDb(c.env).insert(categories).values({ id, tenantId, ...scope, ...parsed.data })
  return c.json({ category: { id, tenantId, ...scope, ...parsed.data } }, 201)
})

dashboardRoutes.patch('/categories/:categoryId', requireRole('admin'), async (c) => {
  const parsed = categorySchema.partial().safeParse(await c.req.json().catch(() => null))
  if (!parsed.success || Object.keys(parsed.data).length === 0) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const categoryId = c.req.param('categoryId')
  const result = await createDb(c.env)
    .update(categories)
    .set(parsed.data)
    .where(scoped(categories, tenantId, and(catalogPredicate(categories, scope), eq(categories.id, categoryId))))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ categoryId, ...parsed.data })
})

dashboardRoutes.delete('/categories/:categoryId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const categoryId = c.req.param('categoryId')
  const db = createDb(c.env)
  const categoryScope = scoped(categories, tenantId, and(catalogPredicate(categories, scope), eq(categories.id, categoryId)))
  const [category] = await db.select({ id: categories.id }).from(categories).where(categoryScope).limit(1)
  if (!category) return c.json({ error: 'not_found' }, 404)

  const productScope = scoped(products, tenantId, and(catalogPredicate(products, scope), eq(products.categoryId, categoryId)))
  const [, deletedCategory] = await db.batch([
    db.update(products).set({ categoryId: null }).where(productScope),
    db.delete(categories).where(categoryScope),
  ])
  if (deletedCategory.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ deleted: true })
})

dashboardRoutes.get('/products', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const db = createDb(c.env)
  const rows = await db
    .select({
      id: products.id,
      categoryId: products.categoryId,
      categoryName: categories.name,
      name: products.name,
      imageUrl: products.imageUrl,
      priceSen: products.priceSen,
      isPublic: products.isPublic,
      isAvailable: products.isAvailable,
      serviceDate: products.serviceDate,
      servicePeriod: products.servicePeriod,
      orderCutoffAt: products.orderCutoffAt,
      weeklyDay: products.weeklyDay,
      weeklyCutoffTime: products.weeklyCutoffTime,
      addonConfig: products.addonConfig,
      kitchenCategory: products.kitchenCategory,
    })
    .from(products)
    .leftJoin(
      categories,
      and(eq(categories.id, products.categoryId), eq(categories.tenantId, tenantId), catalogPredicate(categories, scope)),
    )
    .where(scoped(products, tenantId, catalogPredicate(products, scope)))
    .orderBy(asc(products.name))
  const prices = rows.length
    ? await db.select({ productId: scheduledMealPrices.productId, pricingRuleId: scheduledMealPrices.pricingRuleId, priceSen: scheduledMealPrices.priceSen })
      .from(scheduledMealPrices)
      .where(and(eq(scheduledMealPrices.tenantId, tenantId), inArray(scheduledMealPrices.productId, rows.map((row) => row.id))))
    : []
  const pricesByProductId = new Map<string, { pricingRuleId: string; priceSen: number }[]>()
  for (const price of prices) pricesByProductId.set(price.productId, [...(pricesByProductId.get(price.productId) ?? []), price])
  return c.json({ products: rows.map((row) => ({ ...row, rulePrices: pricesByProductId.get(row.id) ?? [] })) })
})

const productSchema = z.object({
  name: z.string().trim().min(1).max(160),
  imageUrl: z.string().regex(/^data:image\/(jpeg|png|webp);base64,/, 'invalid_image').max(2800000).nullable().optional(),
  priceSen: z.number().int().min(0).max(100000000),
  kitchenCategory: z.enum(productKitchenCategories).nullable().optional(),
  categoryId: z.string().min(1).nullable().optional(),
  isPublic: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  kind: z.enum(['add_on', 'scheduled_meal', 'recurring_meal']).optional(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  servicePeriod: z.enum(['lunch', 'dinner']).optional(),
  cutoffMalaysiaTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  weeklyDay: z.number().int().min(1).max(5).optional(),
  weeklyCutoffTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  rulePrices: z.array(z.object({ pricingRuleId: z.string().min(1), priceSen: z.number().int().min(0).max(100000000) })).optional(),
  addonConfig: z.object({
    groups: z.array(z.object({
      id: z.string().trim().min(1).max(80),
      name: z.string().trim().min(1).max(120),
      required: z.boolean(),
      minSelections: z.number().int().min(0).max(100),
      maxSelections: z.number().int().min(0).max(100),
      options: z.array(z.object({
        id: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(120),
        priceSen: z.number().int().min(0).max(100000000),
        isAvailable: z.boolean(),
        maxQuantity: z.number().int().min(0).max(100).optional(),
        kitchenCategory: z.enum(addonKitchenCategories).nullable().optional(),
      })).max(100),
    }).refine((group) => group.minSelections <= group.maxSelections)).max(30),
  }).nullable().optional(),
})

function normalizeEmptyScheduleFields(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const normalized = { ...(body as Record<string, unknown>) }
  for (const field of ['serviceDate', 'servicePeriod', 'cutoffMalaysiaTime', 'weeklyDay', 'weeklyCutoffTime']) {
    if (normalized[field] === '') delete normalized[field]
  }
  return normalized
}

async function buildScheduledMealValues(db: ReturnType<typeof createDb>, tenantId: string, scope: { regionId: string | null; branchId: string | null }, data: z.infer<typeof productSchema>) {
  if (data.kind === 'add_on') return { serviceDate: null, servicePeriod: null, orderCutoffAt: null, weeklyDay: null, weeklyCutoffTime: null }
  if (!scope.regionId && !scope.branchId) return null
  const recurring = data.kind === 'recurring_meal'
  if ((!recurring && data.kind !== 'scheduled_meal') || !data.servicePeriod) return null
  if (recurring ? data.weeklyDay === undefined || !data.weeklyCutoffTime : !data.serviceDate || !data.cutoffMalaysiaTime) return null

  if (scope.regionId) {
    const stores = await db.select({ ruleId: pricingRules.id }).from(branches)
      .leftJoin(pricingRules, and(eq(pricingRules.id, branches.pricingRuleId), eq(pricingRules.tenantId, tenantId), eq(pricingRules.isActive, true)))
      .where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, scope.regionId)))
    if (!stores.length || stores.some((store) => !store.ruleId)) return null
  }

  const [branchRule] = await db.select({ id: pricingRules.id }).from(pricingRules).innerJoin(branches, eq(branches.pricingRuleId, pricingRules.id))
    .where(and(
      eq(branches.tenantId, tenantId),
      scope.regionId ? eq(branches.regionId, scope.regionId) : scope.branchId ? eq(branches.id, scope.branchId) : undefined,
      eq(pricingRules.tenantId, tenantId), eq(pricingRules.isActive, true),
    )).limit(1)
  if (!branchRule) return null

  try {
    return {
      serviceDate: data.serviceDate,
      servicePeriod: data.servicePeriod,
      orderCutoffAt: recurring ? null : parseMalaysiaCutoff(data.serviceDate!, data.cutoffMalaysiaTime!),
      weeklyDay: recurring ? data.weeklyDay! : null,
      weeklyCutoffTime: recurring ? data.weeklyCutoffTime! : null,
    }
  } catch {
    return null
  }
}

async function ensureCategory(c: DashboardContext, categoryId: string | null | undefined, tenantId: string) {
  if (categoryId === undefined || categoryId === null) return true
  const scope = await resolveCatalogScope(c)
  if (scope === false) return false
  const [category] = await createDb(c.env)
    .select({ id: categories.id })
    .from(categories)
    .where(scoped(categories, tenantId, and(catalogPredicate(categories, scope), eq(categories.id, categoryId))))
    .limit(1)
  return Boolean(category)
}

dashboardRoutes.post('/products', requireRole('admin'), async (c) => {
  const parsed = productSchema.safeParse(normalizeEmptyScheduleFields(await c.req.json().catch(() => null)))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  if (!(await ensureCategory(c, parsed.data.categoryId, tenantId))) return c.json({ error: 'invalid_category' }, 400)
  const db = createDb(c.env)
  const schedule = await buildScheduledMealValues(db, tenantId, scope, parsed.data)
  if (parsed.data.kind && parsed.data.kind !== 'add_on' && !schedule) return c.json({ error: 'invalid_scheduled_meal' }, 400)
  const id = newId('prod')
  const values = {
    id,
    tenantId,
    ...scope,
    name: parsed.data.name,
    imageUrl: parsed.data.imageUrl ?? null,
    priceSen: parsed.data.priceSen,
    addonConfig: parsed.data.addonConfig ?? null,
    kitchenCategory: parsed.data.kitchenCategory ?? (schedule?.servicePeriod ? 'meal' : null),
    categoryId: parsed.data.categoryId ?? null,
    isPublic: parsed.data.isPublic ?? true,
    isAvailable: parsed.data.isAvailable ?? true,
    serviceDate: schedule?.serviceDate ?? null,
    servicePeriod: schedule?.servicePeriod ?? null,
    orderCutoffAt: schedule?.orderCutoffAt ?? null,
    weeklyDay: schedule?.weeklyDay ?? null,
    weeklyCutoffTime: schedule?.weeklyCutoffTime ?? null,
  }
  await db.insert(products).values(values)
  return c.json({ product: values }, 201)
})

dashboardRoutes.patch('/products/:productId', requireRole('admin'), async (c) => {
  const parsed = productSchema.partial().safeParse(normalizeEmptyScheduleFields(await c.req.json().catch(() => null)))
  if (!parsed.success || Object.keys(parsed.data).length === 0) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const productId = c.req.param('productId')
  if (!(await ensureCategory(c, parsed.data.categoryId, tenantId))) return c.json({ error: 'invalid_category' }, 400)
  const db = createDb(c.env)
  const schedule = parsed.data.kind
    ? await buildScheduledMealValues(db, tenantId, scope, parsed.data as z.infer<typeof productSchema>)
    : undefined
  if (parsed.data.kind && parsed.data.kind !== 'add_on' && !schedule) return c.json({ error: 'invalid_scheduled_meal' }, 400)
  const { kind: _kind, cutoffMalaysiaTime: _cutoffMalaysiaTime, rulePrices: _rulePrices, ...productData } = parsed.data
  const result = await db
    .update(products)
    .set({
      ...productData,
      ...(schedule ? {
        serviceDate: schedule.serviceDate,
        servicePeriod: schedule.servicePeriod,
        orderCutoffAt: schedule.orderCutoffAt,
        weeklyDay: schedule.weeklyDay,
        weeklyCutoffTime: schedule.weeklyCutoffTime,
      } : {}),
    })
    .where(scoped(products, tenantId, and(catalogPredicate(products, scope), eq(products.id, productId))))
  if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  return c.json({ productId, ...parsed.data })
})

dashboardRoutes.delete('/products/:productId', requireRole('admin'), async (c) => {
  const tenantId = c.get('tenant').tenantId
  const scope = await resolveCatalogScope(c)
  if (scope === false) return c.json({ error: 'not_found' }, 404)
  const productId = c.req.param('productId')
  const db = createDb(c.env)
  const productScope = scoped(products, tenantId, and(catalogPredicate(products, scope), eq(products.id, productId)))
  const [product] = await db.select({ id: products.id }).from(products).where(productScope).limit(1)
  if (!product) return c.json({ error: 'not_found' }, 404)

  const imageScope = and(eq(productImages.tenantId, tenantId), eq(productImages.productId, productId))
  const scheduledPriceScope = and(eq(scheduledMealPrices.tenantId, tenantId), eq(scheduledMealPrices.productId, productId))
  const images = await db.select({ r2Key: productImages.r2Key }).from(productImages).where(imageScope)
  const [, , deletedProduct] = await db.batch([
    db.delete(scheduledMealPrices).where(scheduledPriceScope),
    db.delete(productImages).where(imageScope),
    db.delete(products).where(productScope),
  ])
  if (deletedProduct.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
  await Promise.all(images.map((image) => c.env.DOCS_BUCKET.delete(image.r2Key)))
  return c.json({ deleted: true })
})

dashboardRoutes.get('/settings', async (c) => {
  const tenantId = c.get('tenant').tenantId
  const db = createDb(c.env)
  const [[tenant], [settings]] = await Promise.all([
    db.select({ id: tenants.id, name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db.select({
      businessInfo: tenantSettings.businessInfo,
      orderListSendTime: tenantSettings.orderListSendTime,
      receiptRetentionDays: tenantSettings.receiptRetentionDays,
    }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1),
  ])
  return c.json({ tenant, settings: settings ?? { businessInfo: null, orderListSendTime: null, receiptRetentionDays: 90 } })
})

const settingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'invalid_slug').optional(),
  businessInfo: z.record(z.string(), z.unknown()).nullable().optional(),
  orderListSendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  receiptRetentionDays: z.number().int().min(0).max(3650).optional(),
})

dashboardRoutes.patch('/settings', requireRole('admin'), async (c) => {
  const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success || Object.keys(parsed.data).length === 0) return c.json({ error: 'invalid_input' }, 400)
  const tenantId = c.get('tenant').tenantId
  const db = createDb(c.env)
  const { name, slug, ...settingsData } = parsed.data
  if (name !== undefined || slug !== undefined) {
    if (slug !== undefined) {
      const [slugOwner] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug)).limit(1)
      if (slugOwner && slugOwner.id !== tenantId) return c.json({ error: 'slug_taken' }, 409)
    }
    try {
      const result = await db.update(tenants).set({
        ...(name !== undefined ? { name } : {}),
        ...(slug !== undefined ? { slug } : {}),
      }).where(eq(tenants.id, tenantId))
      if (result.meta?.changes !== 1) return c.json({ error: 'not_found' }, 404)
    } catch (err) {
      if (String(err).includes('tenants_slug_unique')) return c.json({ error: 'slug_taken' }, 409)
      throw err
    }
  }
  if (Object.keys(settingsData).length === 0) return c.json({ tenant: { name, slug } })
  const [existing] = await db.select({ tenantId: tenantSettings.tenantId }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1)
  if (existing) {
    await db.update(tenantSettings).set({ ...settingsData, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, tenantId))
  } else {
    await db.insert(tenantSettings).values({ tenantId, ...settingsData })
  }
  return c.json({ settings: settingsData, tenant: { name, slug } })
})

dashboardRoutes.get('/whatsapp-accounts', requirePlatformAdmin, async (c) => {
  const rows = await createDb(c.env)
    .select({ id: users.id, username: users.username, configured: accountWhatsappSettings.accountUserId })
    .from(users)
    .leftJoin(accountWhatsappSettings, eq(accountWhatsappSettings.accountUserId, users.id))
    .where(eq(users.isPlatformAdmin, false))
    .orderBy(asc(users.username))
  return c.json({ accounts: rows.map((row) => ({ id: row.id, username: row.username, configured: Boolean(row.configured) })) })
})

async function resolveWhatsappAccount(c: DashboardContext, accountUserId: string | undefined) {
  if (!accountUserId) return null
  const [account] = await createDb(c.env)
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, accountUserId), eq(users.isPlatformAdmin, false)))
    .limit(1)
  return account ?? null
}

dashboardRoutes.get('/whatsapp-settings', requirePlatformAdmin, async (c) => {
  const accountUserId = c.req.query('accountUserId')
  if (!(await resolveWhatsappAccount(c, accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const [setting] = await createDb(c.env)
    .select({ value: accountWhatsappSettings.value })
    .from(accountWhatsappSettings)
    .where(eq(accountWhatsappSettings.accountUserId, accountUserId!))
    .limit(1)
  if (!setting) return c.json({ configured: false, phoneNumberId: '', recipientNumber: '', templateName: '', languageCode: 'en' })
  const encryptionKey = c.env.WHATSAPP_SETTINGS_ENCRYPTION_KEY
  if (!encryptionKey) return c.json({ error: 'whatsapp_encryption_not_configured' }, 503)
  try {
    const config = JSON.parse(await decryptSecret(setting.value, encryptionKey)) as { accessToken?: string; phoneNumberId?: string; recipientNumber?: string; templateName?: string; languageCode?: string }
    return c.json({ configured: Boolean(config.accessToken && config.phoneNumberId && config.recipientNumber && config.templateName && config.languageCode), phoneNumberId: config.phoneNumberId ?? '', recipientNumber: config.recipientNumber ?? '', templateName: config.templateName ?? '', languageCode: config.languageCode ?? 'en' })
  } catch {
    return c.json({ error: 'whatsapp_settings_unreadable' }, 503)
  }
})

const whatsappSettingsSchema = z.object({
  accountUserId: z.string().min(1),
  accessToken: z.string().trim().min(1).max(2048).optional(),
  phoneNumberId: z.string().regex(/^\d{5,30}$/),
  recipientNumber: z.string().regex(/^\d{8,15}$/),
  templateName: z.string().regex(/^[a-z0-9_]{1,512}$/),
  languageCode: z.string().transform((value) => value.replace(/^([a-z]{2,3})\(([A-Z]{2})\)$/, '$1_$2')).pipe(z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/)),
})

dashboardRoutes.put('/whatsapp-settings', requirePlatformAdmin, async (c) => {
  const parsed = whatsappSettingsSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const encryptionKey = c.env.WHATSAPP_SETTINGS_ENCRYPTION_KEY
  if (!encryptionKey) return c.json({ error: 'whatsapp_encryption_not_configured' }, 503)

  const db = createDb(c.env)
  const [existing] = await db.select({ value: accountWhatsappSettings.value }).from(accountWhatsappSettings).where(eq(accountWhatsappSettings.accountUserId, parsed.data.accountUserId)).limit(1)
  let accessToken = parsed.data.accessToken
  if (!accessToken && existing) {
    try {
      const current = JSON.parse(await decryptSecret(existing.value, encryptionKey)) as { accessToken?: string }
      accessToken = current.accessToken
    } catch {
      return c.json({ error: 'whatsapp_settings_unreadable' }, 503)
    }
  }
  if (!accessToken) return c.json({ error: 'access_token_required' }, 400)

  const encrypted = await encryptSecret(JSON.stringify({ accessToken, phoneNumberId: parsed.data.phoneNumberId, recipientNumber: parsed.data.recipientNumber, templateName: parsed.data.templateName, languageCode: parsed.data.languageCode }), encryptionKey)
  await db.insert(accountWhatsappSettings).values({ accountUserId: parsed.data.accountUserId, value: encrypted, updatedAt: new Date() })
    .onConflictDoUpdate({ target: accountWhatsappSettings.accountUserId, set: { value: encrypted, updatedAt: new Date() } })
  return c.json({ configured: true, phoneNumberId: parsed.data.phoneNumberId, recipientNumber: parsed.data.recipientNumber, templateName: parsed.data.templateName, languageCode: parsed.data.languageCode })
})

dashboardRoutes.post('/whatsapp-settings/test', requirePlatformAdmin, async (c) => {
  const parsed = z.object({ accountUserId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  try {
    await sendWhatsappTestMessage(c.env, createDb(c.env), parsed.data.accountUserId)
    return c.json({ sent: true })
  } catch (error) {
    if (error instanceof WhatsappError) return c.json({ error: error.code }, error.code === 'whatsapp_not_configured' ? 400 : 502)
    throw error
  }
})

dashboardRoutes.get('/whatsapp-kitchen-schedule', requirePlatformAdmin, async (c) => {
  const accountUserId = c.req.query('accountUserId')
  if (!(await resolveWhatsappAccount(c, accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const db = createDb(c.env)
  const [[schedule], deliveries] = await Promise.all([
    db.select().from(accountKitchenSchedules).where(eq(accountKitchenSchedules.accountUserId, accountUserId!)).limit(1),
    db.select({ id: accountKitchenDeliveries.id, reportDate: accountKitchenDeliveries.reportDate, period: accountKitchenDeliveries.period, status: accountKitchenDeliveries.status, errorCategory: accountKitchenDeliveries.errorCategory, orderCount: accountKitchenDeliveries.orderCount })
      .from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.accountUserId, accountUserId!))
      .orderBy(desc(accountKitchenDeliveries.reportDate), desc(accountKitchenDeliveries.createdAt)).limit(10),
  ])
  return c.json({ schedule: schedule ? { mode: schedule.mode, lunchTime: schedule.lunchTime, dinnerTime: schedule.dinnerTime, allTime: schedule.allTime, language: schedule.language, effectiveDate: schedule.effectiveDate } : { mode: 'off', lunchTime: null, dinnerTime: null, allTime: null, language: 'ms', effectiveDate: null }, deliveries })
})

const kitchenScheduleSchema = z.object({
  accountUserId: z.string().min(1),
  mode: z.enum(['off', 'periods', 'all']),
  lunchTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  dinnerTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  allTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  language: z.enum(['en', 'zh', 'ms']),
}).refine((value) => value.mode === 'off' || value.mode === 'all' && !!value.allTime || value.mode === 'periods' && !!value.lunchTime && !!value.dinnerTime)

dashboardRoutes.put('/whatsapp-kitchen-schedule', requirePlatformAdmin, async (c) => {
  const parsed = kitchenScheduleSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const effectiveDate = malaysiaKitchenClock().tomorrow
  const { accountUserId, ...values } = parsed.data
  const db = createDb(c.env)
  await db.insert(accountKitchenSchedules).values({ accountUserId, ...values, effectiveDate, updatedAt: new Date() })
    .onConflictDoUpdate({ target: accountKitchenSchedules.accountUserId, set: { ...values, effectiveDate, updatedAt: new Date() } })
  return c.json({ schedule: { ...values, effectiveDate } })
})

dashboardRoutes.post('/whatsapp-kitchen-deliveries/:deliveryId/retry', requirePlatformAdmin, async (c) => {
  const parsed = z.object({ accountUserId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const delivery = await retryKitchenAutoDelivery(c.env, parsed.data.accountUserId, c.req.param('deliveryId'))
  if (delivery === null) return c.json({ error: 'not_found' }, 404)
  if (delivery === false) return c.json({ error: 'not_retryable' }, 409)
  return c.json({ delivery })
})

dashboardRoutes.get('/whatsapp-order-list-schedule', requirePlatformAdmin, async (c) => {
  const accountUserId = c.req.query('accountUserId')
  if (!(await resolveWhatsappAccount(c, accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const db = createDb(c.env)
  const [[schedule], deliveries, legacySettings] = await Promise.all([
    db.select().from(accountOrderListSchedules).where(eq(accountOrderListSchedules.accountUserId, accountUserId!))
      .orderBy(desc(accountOrderListSchedules.effectiveDate)).limit(1),
    db.select({
      id: accountOrderListDeliveries.id, reportDate: accountOrderListDeliveries.reportDate,
      period: accountOrderListDeliveries.period, status: accountOrderListDeliveries.status,
      errorCategory: accountOrderListDeliveries.errorCategory, orderCount: accountOrderListDeliveries.orderCount,
    }).from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.accountUserId, accountUserId!))
      .orderBy(desc(accountOrderListDeliveries.reportDate), desc(accountOrderListDeliveries.createdAt)).limit(10),
    db.select({ sendTime: tenantSettings.orderListSendTime }).from(tenantSettings)
      .innerJoin(tenants, eq(tenants.id, tenantSettings.tenantId))
      .where(and(eq(tenants.accountUserId, accountUserId!), isNotNull(tenantSettings.orderListSendTime))),
  ])
  return c.json({
    schedule: schedule
      ? { lunchTime: schedule.lunchTime, dinnerTime: schedule.dinnerTime, effectiveDate: schedule.effectiveDate }
      : { lunchTime: null, dinnerTime: null, effectiveDate: null },
    legacySendTimes: [...new Set(legacySettings.map((row) => row.sendTime).filter((time): time is string => time !== null))].sort(),
    deliveries,
  })
})

const orderListScheduleSchema = z.object({
  accountUserId: z.string().min(1),
  lunchTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  dinnerTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
})

dashboardRoutes.put('/whatsapp-order-list-schedule', requirePlatformAdmin, async (c) => {
  const parsed = orderListScheduleSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const effectiveDate = malaysiaKitchenClock().tomorrow
  const { accountUserId, ...values } = parsed.data
  await createDb(c.env).insert(accountOrderListSchedules).values({ accountUserId, ...values, effectiveDate, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [accountOrderListSchedules.accountUserId, accountOrderListSchedules.effectiveDate], set: { ...values, updatedAt: new Date() } })
  return c.json({ schedule: { ...values, effectiveDate } })
})

dashboardRoutes.post('/whatsapp-order-list-deliveries/:deliveryId/retry', requirePlatformAdmin, async (c) => {
  const parsed = z.object({ accountUserId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  if (!(await resolveWhatsappAccount(c, parsed.data.accountUserId))) return c.json({ error: 'account_not_found' }, 404)
  const delivery = await retryOrderListAutoDelivery(c.env, parsed.data.accountUserId, c.req.param('deliveryId'))
  if (delivery === null) return c.json({ error: 'not_found' }, 404)
  if (delivery === false) return c.json({ error: 'not_retryable' }, 409)
  return c.json({ delivery })
})
