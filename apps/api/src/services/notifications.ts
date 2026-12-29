import { and, asc, eq, gt, inArray, isNotNull, ne, or, sql } from 'drizzle-orm'
import { createDb, type Db } from '../db/client'
import { accountOrderListSchedules, accountWhatsappSettings, branches, customers, notificationJobs, orderItems, orders, regions, tenantSettings, tenants } from '../db/schema'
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
  const payload = await response.json().catch(() => null) as {
    id?: string
    messages?: { id: string }[]
    error?: { code?: number | string; type?: string; message?: string } | unknown
  } | null
  if (!response.ok || payload?.error || !payload) {
    const metaError = payload?.error && typeof payload.error === 'object'
      ? payload.error as { code?: number | string; type?: string; message?: string }
      : null
    const safeMessage = typeof metaError?.message === 'string'
      ? metaError.message.replace(/\+?\d[\d\s().-]{6,}\d/g, '[redacted-number]').slice(0, 300)
      : undefined
    console.error('WhatsApp Cloud API rejected request', {
      endpoint: new URL(url).pathname.split('/').at(-1),
      httpStatus: response.status,
      metaErrorCode: metaError?.code,
      metaErrorType: metaError?.type?.slice(0, 100),
      metaErrorMessage: safeMessage,
    })
    throw new WhatsappError('whatsapp_rejected')
  }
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

function preparationDate() {
  return sql<string>`coalesce(${orderItems.preparationDateSnapshot}, ${orderItems.serviceDateSnapshot}, date(${orders.createdAt}, 'unixepoch', '+8 hours'))`
}

function preparationPeriod() {
  return sql<'lunch' | 'dinner' | null>`case when ${orderItems.preparationDateSnapshot} is not null then ${orderItems.preparationPeriodSnapshot} else coalesce(${orderItems.servicePeriodSnapshot}, ${branches.deliveryPeriod}) end`
}

type OrderListMealPeriod = 'lunch' | 'dinner'

async function loadOrderListRows(db: Db, tenantId: string, date: string, regionId?: string, pendingOnly = false, period?: OrderListMealPeriod) {
  const rows = await db.select({
    id: orders.id, orderNumber: orders.orderNumber, createdAt: orders.createdAt,
    customerName: customers.name, customerPhone: customers.phone,
    totalSen: orders.totalSen, regionName: regions.name, branchName: branches.name,
    item: {
      productNameSnapshot: orderItems.productNameSnapshot,
      quantity: orderItems.quantity,
      period: preparationPeriod(),
      optionsSnapshot: orderItems.optionsSnapshot,
    },
  }).from(orderItems)
    .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, tenantId)))
    .innerJoin(customers, and(eq(customers.id, orders.customerId), eq(customers.tenantId, tenantId)))
    .leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, tenantId)))
    .leftJoin(regions, and(eq(regions.id, branches.regionId), eq(regions.tenantId, tenantId)))
    .leftJoin(notificationJobs, and(eq(notificationJobs.orderId, orders.id), eq(notificationJobs.tenantId, tenantId)))
    .where(and(
      eq(orderItems.tenantId, tenantId), ne(orders.status, 'cancelled'),
      eq(preparationDate(), date),
      regionId ? eq(branches.regionId, regionId) : undefined,
      period ? eq(preparationPeriod(), period) : undefined,
      pendingOnly ? or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled')) : undefined,
      pendingOnly ? sql`(${notificationJobs.lastAttemptAt} is null or date(${notificationJobs.lastAttemptAt}, 'unixepoch', '+8 hours') <> ${date})` : undefined,
    ))
    .orderBy(asc(orders.createdAt), asc(orders.id), asc(orderItems.id))
  const byOrder = new Map<string, Omit<(typeof rows)[number], 'item'> & { items: Array<(typeof rows)[number]['item']> }>()
  for (const { item, ...row } of rows) {
    const existing = byOrder.get(row.id)
    if (existing) existing.items.push(item)
    else byOrder.set(row.id, { ...row, items: [item] })
  }
  return [...byOrder.values()]
}

async function sendTenantOrderList(env: Env, db: Db, setting: { tenantId: string; accountUserId: string | null; organizationName: string; sendTime: string | null; lastSentDate: string | null }, now: Date, force = false, regionId?: string) {
  const parts = malaysiaDateParts(now)
  if (!force && (!isDue(setting.sendTime, parts.time) || setting.lastSentDate === parts.date)) return 0
  const rows = await loadOrderListRows(db, setting.tenantId, parts.date, regionId, true)
  if (rows.length === 0) {
    if (!force) await db.update(tenantSettings).set({ orderListLastSentDate: parts.date, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, setting.tenantId))
    return 0
  }
  const orderIds = rows.map((row) => row.id)
  const fontBytes = await loadOrderPdfFont(env.DOCS_BUCKET)
  const pdf = await renderOrderListPdf({ organizationName: setting.organizationName, businessDate: parts.date, orders: rows }, { fontBytes })
  const whatsapp = await getWhatsappCredentials(env, db, setting.accountUserId)
  await sendDocument({ ...whatsapp, pdf, filename: `order-list-${parts.date}.pdf` })
  const futureItems = await db.select({ orderId: orderItems.orderId }).from(orderItems)
    .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, setting.tenantId)))
    .where(and(eq(orderItems.tenantId, setting.tenantId), inArray(orderItems.orderId, orderIds), gt(preparationDate(), parts.date)))
  const futureOrderIds = new Set(futureItems.map((item) => item.orderId))
  const finishedIds = orderIds.filter((id) => !futureOrderIds.has(id))
  const jobPredicate = and(eq(notificationJobs.tenantId, setting.tenantId), inArray(notificationJobs.orderId, orderIds), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled')))
  const jobsUpdate = db.update(notificationJobs).set({ lastAttemptAt: new Date(), nextRetryAt: null, errorCategory: null }).where(jobPredicate)
  const finishedUpdate = finishedIds.length ? db.update(notificationJobs).set({ status: 'sent' }).where(and(eq(notificationJobs.tenantId, setting.tenantId), inArray(notificationJobs.orderId, finishedIds))) : null
  if (force) {
    await db.batch(finishedUpdate ? [jobsUpdate, finishedUpdate] : [jobsUpdate])
  } else {
    await db.batch([
      db.update(tenantSettings).set({ orderListLastSentDate: parts.date, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, setting.tenantId)),
      jobsUpdate,
      ...(finishedUpdate ? [finishedUpdate] : []),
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

export async function renderPendingOrderList(env: Env, tenantId: string, regionId?: string, now = new Date(), period?: OrderListMealPeriod) {
  const db = createDb(env)
  const [tenant] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1)
  if (!tenant) return null

  const parts = malaysiaDateParts(now)
  const rows = await loadOrderListRows(db, tenantId, parts.date, regionId, false, period)

  const filename = `order-list-${parts.date}${period ? `-${period}` : ''}.pdf`
  if (rows.length === 0) return { pdf: null, orderCount: 0, filename }

  const fontBytes = await loadOrderPdfFont(env.DOCS_BUCKET)
  const pdf = await renderOrderListPdf({
    organizationName: tenant.name,
    businessDate: parts.date,
    orders: rows,
  }, { fontBytes })
  return { pdf, orderCount: rows.length, filename }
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
  const today = malaysiaDateParts().date
  // Existing tenant schedules continue until an explicit account schedule
  // takes effect. This also allows an all-null account schedule to turn them off.
  const settings = await db.select({ tenantId: tenantSettings.tenantId, accountUserId: tenants.accountUserId, sendTime: tenantSettings.orderListSendTime, lastSentDate: tenantSettings.orderListLastSentDate, organizationName: tenants.name })
    .from(tenantSettings)
    .innerJoin(tenants, eq(tenants.id, tenantSettings.tenantId))
    .where(and(isNotNull(tenantSettings.orderListSendTime),
      sql`not exists (
        select 1 from ${accountOrderListSchedules}
        where ${accountOrderListSchedules.accountUserId} = ${tenants.accountUserId}
          and ${accountOrderListSchedules.effectiveDate} <= ${today}
      )`))
    .limit(limit)
  for (const setting of settings) {
    try { await sendTenantOrderList(env, db, setting, new Date()) } catch (error) {
      if (error instanceof WhatsappError) {
        const today = malaysiaDateParts().date
        const affected = await loadOrderListRows(db, setting.tenantId, today, undefined, true)
        if (affected.length) await db.update(notificationJobs).set({ errorCategory: error.code })
          .where(and(eq(notificationJobs.tenantId, setting.tenantId), inArray(notificationJobs.orderId, affected.map((row) => row.id))))
      }
      console.error(error)
    }
  }
}
