import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { createDb, type Db } from '../db/client'
import { accountTelegramSettings, branches, customers, notificationJobs, orderItems, orders, regions, tenantSettings, tenants } from '../db/schema'
import { loadOrderPdfFont, renderOrderListPdf } from './order-pdf'
import { decryptSecret } from './secret-crypto'
import type { Env } from '../types'

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000

export class TelegramError extends Error {
  constructor(public readonly code: 'telegram_not_configured' | 'telegram_unreachable' | 'telegram_rejected') {
    super(code)
  }
}

async function getTelegramCredentials(env: Env, db: Db, accountUserId: string | null) {
  if (!accountUserId || !env.TELEGRAM_SETTINGS_ENCRYPTION_KEY) throw new TelegramError('telegram_not_configured')
  const [saved] = await db.select({ value: accountTelegramSettings.value }).from(accountTelegramSettings).where(eq(accountTelegramSettings.accountUserId, accountUserId)).limit(1)
  if (!saved) throw new TelegramError('telegram_not_configured')
  try {
    const config = JSON.parse(await decryptSecret(saved.value, env.TELEGRAM_SETTINGS_ENCRYPTION_KEY)) as { botToken?: string; chatId?: string }
    if (config.botToken && config.chatId) return { botToken: config.botToken, chatId: config.chatId }
  } catch {
    throw new TelegramError('telegram_not_configured')
  }
  throw new TelegramError('telegram_not_configured')
}

export async function sendTelegramTestMessage(env: Env, db: Db, accountUserId: string) {
  const credentials = await getTelegramCredentials(env, db, accountUserId)
  let response: Response
  try {
    response = await fetch(`https://api.telegram.org/bot${credentials.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: credentials.chatId, text: 'Telegram connection test successful.' }),
    })
  } catch {
    throw new TelegramError('telegram_unreachable')
  }
  const rawBody = await response.text().catch(() => '')
  const payload = (() => { try { return JSON.parse(rawBody) as { ok?: boolean } } catch { return null } })()
  if (!response.ok || payload?.ok === false) throw new TelegramError('telegram_rejected')
}

async function sendDocument(input: { pdf: Uint8Array; filename: string; botToken: string; chatId: string }) {
  const body = new FormData()
  body.set('chat_id', input.chatId)
  body.set('document', new File([input.pdf], input.filename, { type: 'application/pdf' }))
  let response: Response
  try {
    response = await fetch(`https://api.telegram.org/bot${input.botToken}/sendDocument`, { method: 'POST', body })
  } catch {
    throw new TelegramError('telegram_unreachable')
  }
  const rawBody = await response.text().catch(() => '')
  const payload = (() => { try { return JSON.parse(rawBody) as { ok?: boolean } } catch { return null } })()
  if (!response.ok || payload?.ok === false) throw new TelegramError('telegram_rejected')
}

function malaysiaDateParts(now = new Date()) {
  const local = new Date(now.getTime() + MALAYSIA_OFFSET_MS)
  const year = local.getUTCFullYear()
  const month = local.getUTCMonth()
  const day = local.getUTCDate()
  return {
    date: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    time: `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`,
    start: new Date(Date.UTC(year, month, day) - MALAYSIA_OFFSET_MS),
    end: new Date(Date.UTC(year, month, day + 1) - MALAYSIA_OFFSET_MS),
  }
}

function isDue(sendTime: string | null, currentTime: string) {
  return Boolean(sendTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime) && sendTime <= currentTime)
}

async function sendTenantOrderList(env: Env, db: Db, setting: { tenantId: string; accountUserId: string | null; organizationName: string; sendTime: string | null; lastSentDate: string | null }, now: Date, force = false, regionId?: string) {
  const parts = malaysiaDateParts(now)
  if (!force && (!isDue(setting.sendTime, parts.time) || setting.lastSentDate === parts.date)) return 0
  const regionPredicate = regionId
    ? inArray(orders.branchId, db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, setting.tenantId), eq(branches.regionId, regionId))))
    : undefined
  const rows = await db.select({ id: orders.id, orderNumber: orders.orderNumber, createdAt: orders.createdAt, customerName: customers.name, customerPhone: customers.phone, remark: orders.remark, totalSen: orders.totalSen, regionName: regions.name, branchName: branches.name }).from(orders).innerJoin(customers, and(eq(customers.id, orders.customerId), eq(customers.tenantId, setting.tenantId))).leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, setting.tenantId))).leftJoin(regions, and(eq(regions.id, branches.regionId), eq(regions.tenantId, setting.tenantId))).innerJoin(notificationJobs, and(eq(notificationJobs.orderId, orders.id), eq(notificationJobs.tenantId, setting.tenantId))).where(and(eq(orders.tenantId, setting.tenantId), regionPredicate, or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled')))).orderBy(asc(orders.createdAt))
  if (rows.length === 0) {
    if (!force) await db.update(tenantSettings).set({ orderListLastSentDate: parts.date, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, setting.tenantId))
    return 0
  }
  const orderIds = rows.map((row) => row.id)
  const items = await db.select({ orderId: orderItems.orderId, productNameSnapshot: orderItems.productNameSnapshot, quantity: orderItems.quantity, optionsSnapshot: orderItems.optionsSnapshot }).from(orderItems).where(and(eq(orderItems.tenantId, setting.tenantId), inArray(orderItems.orderId, orderIds))).orderBy(asc(orderItems.id))
  const itemsByOrder = new Map<string, Array<{ productNameSnapshot: string; quantity: number; optionsSnapshot: typeof orderItems.$inferSelect.optionsSnapshot }>>()
  for (const item of items) itemsByOrder.set(item.orderId, [...(itemsByOrder.get(item.orderId) ?? []), item])
  const fontBytes = await loadOrderPdfFont(env.DOCS_BUCKET)
  const pdf = await renderOrderListPdf({ organizationName: setting.organizationName, businessDate: parts.date, orders: rows.map((row) => ({ ...row, items: itemsByOrder.get(row.id) ?? [] })) }, { fontBytes })
  const telegram = await getTelegramCredentials(env, db, setting.accountUserId)
  await sendDocument({ ...telegram, pdf, filename: `order-list-${parts.date}.pdf` })
  const jobsUpdate = db.update(notificationJobs).set({ status: 'sent', lastAttemptAt: new Date(), nextRetryAt: null, errorCategory: null }).where(and(eq(notificationJobs.tenantId, setting.tenantId), inArray(notificationJobs.orderId, orderIds), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled'))))
  if (force) {
    await db.batch([jobsUpdate])
  } else {
    await db.batch([
      db.update(tenantSettings).set({ orderListLastSentDate: parts.date, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, setting.tenantId)),
      jobsUpdate,
    ])
  }
  return rows.length
}

export async function sendOrderListNow(env: Env, tenantId: string, regionId?: string) {
  const db = createDb(env)
  const [[tenant], [settings]] = await Promise.all([
    db.select({ name: tenants.name, accountUserId: tenants.accountUserId }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db.select({ orderListSendTime: tenantSettings.orderListSendTime, orderListLastSentDate: tenantSettings.orderListLastSentDate }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).limit(1),
  ])
  if (!tenant) return null
  const orderCount = await sendTenantOrderList(env, db, {
    tenantId,
    accountUserId: tenant.accountUserId,
    organizationName: tenant.name,
    sendTime: settings?.orderListSendTime ?? null,
    lastSentDate: settings?.orderListLastSentDate ?? null,
  }, new Date(), true, regionId)
  return orderCount
}

export async function renderPendingOrderList(env: Env, tenantId: string, regionId?: string, now = new Date()) {
  const db = createDb(env)
  const [tenant] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
  if (!tenant) return null

  const parts = malaysiaDateParts(now)
  const regionPredicate = regionId
    ? inArray(orders.branchId, db.select({ id: branches.id }).from(branches).where(and(eq(branches.tenantId, tenantId), eq(branches.regionId, regionId))))
    : undefined
  const rows = await db.select({
    id: orders.id,
    orderNumber: orders.orderNumber,
    createdAt: orders.createdAt,
    customerName: customers.name,
    customerPhone: customers.phone,
    remark: orders.remark,
    totalSen: orders.totalSen,
    regionName: regions.name,
    branchName: branches.name,
  }).from(orders)
    .innerJoin(customers, and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)))
    .leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, tenantId)))
    .leftJoin(regions, and(eq(regions.id, branches.regionId), eq(regions.tenantId, tenantId)))
    .innerJoin(notificationJobs, and(eq(notificationJobs.orderId, orders.id), eq(notificationJobs.tenantId, tenantId)))
    .where(and(
      eq(orders.tenantId, tenantId),
      regionPredicate,
      or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled')),
    ))
    .orderBy(asc(orders.createdAt))

  if (rows.length === 0) return { pdf: null, orderCount: 0, filename: `order-list-${parts.date}.pdf` }

  const orderIds = rows.map((row) => row.id)
  const items = await db.select({
    orderId: orderItems.orderId,
    productNameSnapshot: orderItems.productNameSnapshot,
    quantity: orderItems.quantity,
    optionsSnapshot: orderItems.optionsSnapshot,
  }).from(orderItems)
    .where(and(eq(orderItems.tenantId, tenantId), inArray(orderItems.orderId, orderIds)))
    .orderBy(asc(orderItems.id))
  const itemsByOrder = new Map<string, Array<{ productNameSnapshot: string; quantity: number; optionsSnapshot: typeof orderItems.$inferSelect.optionsSnapshot }>>()
  for (const item of items) itemsByOrder.set(item.orderId, [...(itemsByOrder.get(item.orderId) ?? []), item])
  const fontBytes = await loadOrderPdfFont(env.DOCS_BUCKET)
  const pdf = await renderOrderListPdf({
    organizationName: tenant.name,
    businessDate: parts.date,
    orders: rows.map((row) => ({ ...row, items: itemsByOrder.get(row.id) ?? [] })),
  }, { fontBytes })
  return { pdf, orderCount: rows.length, filename: `order-list-${parts.date}.pdf` }
}

/** Explicit user-requested report delivery; never changes per-order notification state. */
export async function sendKitchenDocument(env: Env, tenantId: string, pdf: Uint8Array, filename: string) {
  const db = createDb(env)
  const [tenant] = await db.select({ accountUserId: tenants.accountUserId }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
  const credentials = await getTelegramCredentials(env, db, tenant?.accountUserId ?? null)
  await sendDocument({ ...credentials, pdf, filename })
}

export async function processDueNotifications(env: Env, limit = 10) {
  const db = createDb(env)
  const settings = await db.select({ tenantId: tenantSettings.tenantId, accountUserId: tenants.accountUserId, sendTime: tenantSettings.orderListSendTime, lastSentDate: tenantSettings.orderListLastSentDate, organizationName: tenants.name }).from(tenantSettings).innerJoin(tenants, eq(tenants.id, tenantSettings.tenantId)).where(isNotNull(tenantSettings.orderListSendTime)).limit(limit)
  for (const setting of settings) {
    try { await sendTenantOrderList(env, db, setting, new Date()) } catch (error) {
      if (error instanceof TelegramError && error.code === 'telegram_not_configured') {
        await db.update(notificationJobs).set({ errorCategory: error.code }).where(and(eq(notificationJobs.tenantId, setting.tenantId), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled'))))
      }
      console.error(error)
    }
  }
}
