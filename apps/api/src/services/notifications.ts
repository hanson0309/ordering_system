import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { createDb, type Db } from '../db/client'
import { accountWhatsappSettings, branches, customers, notificationJobs, orderItems, orders, regions, tenantSettings, tenants } from '../db/schema'
import { loadOrderPdfFont, renderOrderListPdf } from './order-pdf'
import { decryptSecret } from './secret-crypto'
import type { Env } from '../types'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000

export class WhatsappError extends Error {
  constructor(public readonly code: 'whatsapp_not_configured' | 'whatsapp_unreachable' | 'whatsapp_rejected') {
    super(code)
  }
}

type WhatsappCredentials = { accessToken: string; phoneNumberId: string; recipientNumber: string; templateName: string; languageCode: string }
const GRAPH_API_VERSION = 'v24.0'

async function getWhatsappCredentials(env: Env, db: Db, accountUserId: string | null): Promise<WhatsappCredentials> {
  if (!accountUserId || !env.WHATSAPP_SETTINGS_ENCRYPTION_KEY) throw new WhatsappError('whatsapp_not_configured')
  const [saved] = await db.select({ value: accountWhatsappSettings.value }).from(accountWhatsappSettings).where(eq(accountWhatsappSettings.accountUserId, accountUserId)).limit(1)
  if (!saved) throw new WhatsappError('whatsapp_not_configured')
  try {
    const config = JSON.parse(await decryptSecret(saved.value, env.WHATSAPP_SETTINGS_ENCRYPTION_KEY)) as Partial<WhatsappCredentials>
    if (config.accessToken && config.phoneNumberId && config.recipientNumber && config.templateName && config.languageCode) return config as WhatsappCredentials
  } catch {
    throw new WhatsappError('whatsapp_not_configured')
  }
  throw new WhatsappError('whatsapp_not_configured')
}

async function whatsappRequest(url: string, init: RequestInit): Promise<{ id?: string; messages?: { id: string }[] }> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
    throw new WhatsappError('whatsapp_unreachable')
  }
  const payload = await response.json().catch(() => null) as { id?: string; messages?: { id: string }[]; error?: unknown } | null
  if (!response.ok || payload?.error || !payload) throw new WhatsappError('whatsapp_rejected')
  return payload
}

async function sendDocument(input: { pdf: Uint8Array; filename: string } & WhatsappCredentials) {
  const endpoint = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(input.phoneNumberId)}`
  const body = new FormData()
  body.set('messaging_product', 'whatsapp')
  body.set('file', new File([input.pdf], input.filename, { type: 'application/pdf' }))
  const headers = { Authorization: `Bearer ${input.accessToken}` }
  const uploaded = await whatsappRequest(`${endpoint}/media`, { method: 'POST', headers, body })
  if (!uploaded.id) throw new WhatsappError('whatsapp_rejected')
  const sent = await whatsappRequest(`${endpoint}/messages`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: input.recipientNumber,
      type: 'template',
      template: {
        name: input.templateName,
        language: { code: input.languageCode },
        components: [{ type: 'header', parameters: [{ type: 'document', document: { id: uploaded.id, filename: input.filename } }] }],
      },
    }),
  })
  if (!sent.messages?.[0]?.id) throw new WhatsappError('whatsapp_rejected')
}

export async function sendWhatsappTestMessage(env: Env, db: Db, accountUserId: string) {
  const credentials = await getWhatsappCredentials(env, db, accountUserId)
  const document = await PDFDocument.create()
  const page = document.addPage([320, 180])
  const font = await document.embedFont(StandardFonts.Helvetica)
  page.drawText('WhatsApp connection test', { x: 24, y: 100, size: 16, font })
  await sendDocument({ ...credentials, pdf: await document.save(), filename: 'whatsapp-test.pdf' })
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
  const whatsapp = await getWhatsappCredentials(env, db, setting.accountUserId)
  await sendDocument({ ...whatsapp, pdf, filename: `order-list-${parts.date}.pdf` })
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
  const credentials = await getWhatsappCredentials(env, db, tenant?.accountUserId ?? null)
  await sendDocument({ ...credentials, pdf, filename })
}

export async function sendAccountKitchenDocument(env: Env, accountUserId: string, pdf: Uint8Array, filename: string) {
  const credentials = await getWhatsappCredentials(env, createDb(env), accountUserId)
  await sendDocument({ ...credentials, pdf, filename })
}

export async function processDueNotifications(env: Env, limit = 10) {
  const db = createDb(env)
  const settings = await db.select({ tenantId: tenantSettings.tenantId, accountUserId: tenants.accountUserId, sendTime: tenantSettings.orderListSendTime, lastSentDate: tenantSettings.orderListLastSentDate, organizationName: tenants.name }).from(tenantSettings).innerJoin(tenants, eq(tenants.id, tenantSettings.tenantId)).where(isNotNull(tenantSettings.orderListSendTime)).limit(limit)
  for (const setting of settings) {
    try { await sendTenantOrderList(env, db, setting, new Date()) } catch (error) {
      if (error instanceof WhatsappError) {
        await db.update(notificationJobs).set({ errorCategory: error.code }).where(and(eq(notificationJobs.tenantId, setting.tenantId), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled'))))
      }
      console.error(error)
    }
  }
}
