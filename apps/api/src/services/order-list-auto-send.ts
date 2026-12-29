import { and, asc, desc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm'
import { createDb, type Db } from '../db/client'
import { chunkRowsForParameterLimit } from '../db/batching'
import {
  accountOrderListDeliveries, accountOrderListDeliveryOrders, accountOrderListSchedules, branches, customers,
  notificationJobs, orderItems, orders, regions, tenants, users,
} from '../db/schema'
import { newId } from '../lib/id'
import { loadOrderPdfFont, renderOrderListPdf, type OrderListPdfRow } from './order-pdf'
import { malaysiaKitchenClock } from './kitchen-auto-send'
import { sendAccountKitchenDocument, WhatsappError } from './notifications'
import type { Env } from '../types'

type Period = 'lunch' | 'dinner'

const preparationDate = () => sql<string>`coalesce(${orderItems.preparationDateSnapshot}, ${orderItems.serviceDateSnapshot}, date(${orders.createdAt}, 'unixepoch', '+8 hours'))`
// A new preparation snapshot with an unknown period must stay unknown, even if
// the store's mutable delivery period changes later.
const preparationPeriod = () => sql<Period | null>`case when ${orderItems.preparationDateSnapshot} is not null then ${orderItems.preparationPeriodSnapshot} else coalesce(${orderItems.servicePeriodSnapshot}, ${branches.deliveryPeriod}) end`

async function loadAccountPeriodOrders(db: Db, accountUserId: string, date: string, period: Period) {
  const [[account], rows] = await Promise.all([
    db.select({ username: users.username }).from(users).where(eq(users.id, accountUserId)).limit(1),
    db.select({
      tenantId: tenants.id, tenantName: tenants.name, id: orders.id,
      orderNumber: orders.orderNumber, createdAt: orders.createdAt,
      customerName: customers.name, customerPhone: customers.phone,
      regionName: regions.name, branchName: branches.name,
      item: {
        productNameSnapshot: orderItems.productNameSnapshot,
        unitPriceSenSnapshot: orderItems.unitPriceSenSnapshot,
        quantity: orderItems.quantity,
        period: preparationPeriod(),
        optionsSnapshot: orderItems.optionsSnapshot,
      },
    }).from(orderItems)
      .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, orderItems.tenantId)))
      .innerJoin(tenants, and(eq(tenants.id, orders.tenantId), eq(tenants.accountUserId, accountUserId), eq(tenants.status, 'active')))
      .innerJoin(customers, and(eq(customers.id, orders.customerId), eq(customers.tenantId, orders.tenantId)))
      .leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, orders.tenantId)))
      .leftJoin(regions, and(eq(regions.id, branches.regionId), eq(regions.tenantId, orders.tenantId)))
      .innerJoin(notificationJobs, and(eq(notificationJobs.orderId, orders.id), eq(notificationJobs.tenantId, orders.tenantId)))
      .where(and(
        ne(orders.status, 'cancelled'),
        eq(preparationDate(), date),
        eq(preparationPeriod(), period),
        or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled')),
        sql`(${notificationJobs.lastAttemptAt} is null or date(${notificationJobs.lastAttemptAt}, 'unixepoch', '+8 hours') <> ${date})`,
      ))
      .orderBy(asc(tenants.name), asc(orders.createdAt), asc(orders.id), asc(orderItems.id)),
  ])

  const byOrder = new Map<string, OrderListPdfRow & { id: string; tenantId: string }>()
  for (const { item, tenantId, tenantName, id, regionName, ...row } of rows) {
    const existing = byOrder.get(id)
    if (existing) {
      existing.items.push(item)
      existing.totalSen += item.unitPriceSenSnapshot * item.quantity
    }
    else byOrder.set(id, {
      ...row, id, tenantId,
      regionName: `${tenantName} / ${regionName ?? 'Unassigned region'}`,
      totalSen: item.unitPriceSenSnapshot * item.quantity,
      items: [item],
    })
  }
  const ordersForPeriod = [...byOrder.values()]
  return {
    organizationName: account?.username ?? 'Account',
    orders: ordersForPeriod,
    orderIds: ordersForPeriod.map((order) => order.id),
  }
}

async function finishedOrderIds(db: Db, accountUserId: string, date: string, currentPeriod: Period, orderIds: string[]) {
  const blocked = new Set<string>()
  const deliveredOrders = new Set<string>()
  const currentItems: Array<{ orderId: string; period: Period | null }> = []
  // D1 accepts at most 100 bound parameters per statement. Leave room for
  // the date/account/status predicates in addition to the order IDs.
  for (const ids of chunkRowsForParameterLimit(orderIds, 1, 80)) {
    const [future, delivered, current] = await Promise.all([
      db.select({ orderId: orderItems.orderId }).from(orderItems)
        .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, orderItems.tenantId)))
        .where(and(inArray(orderItems.orderId, ids), gt(preparationDate(), date))),
      db.select({ period: accountOrderListDeliveries.period, orderId: accountOrderListDeliveryOrders.orderId }).from(accountOrderListDeliveries)
        .innerJoin(accountOrderListDeliveryOrders, eq(accountOrderListDeliveryOrders.deliveryId, accountOrderListDeliveries.id))
        .where(and(eq(accountOrderListDeliveries.accountUserId, accountUserId), eq(accountOrderListDeliveries.reportDate, date),
          eq(accountOrderListDeliveries.status, 'sent'), inArray(accountOrderListDeliveryOrders.orderId, ids))),
      db.select({ orderId: orderItems.orderId, period: preparationPeriod() }).from(orderItems)
        .innerJoin(orders, and(eq(orders.id, orderItems.orderId), eq(orders.tenantId, orderItems.tenantId)))
        .leftJoin(branches, and(eq(branches.id, orders.branchId), eq(branches.tenantId, orders.tenantId)))
        .where(and(inArray(orderItems.orderId, ids), eq(preparationDate(), date))),
    ])
    for (const item of future) blocked.add(item.orderId)
    for (const row of delivered) deliveredOrders.add(`${row.orderId}:${row.period}`)
    currentItems.push(...current)
  }
  // Today's other period may have been delivered already; an unknown-period
  // item remains pending for manual review rather than appearing in both PDFs.
  for (const item of currentItems) {
    if (!item.period || item.period !== currentPeriod && !deliveredOrders.has(`${item.orderId}:${item.period}`)) {
      blocked.add(item.orderId)
    }
  }
  return orderIds.filter((id) => !blocked.has(id))
}

async function deliver(env: Env, db: Db, accountUserId: string, date: string, period: Period, deliveryId: string) {
  try {
    const report = await loadAccountPeriodOrders(db, accountUserId, date, period)
    if (!report.orders.length) {
      await db.update(accountOrderListDeliveries).set({ status: 'skipped', updatedAt: new Date() }).where(eq(accountOrderListDeliveries.id, deliveryId))
      return
    }
    const finishedIds = await finishedOrderIds(db, accountUserId, date, period, report.orderIds)
    const fontBytes = await loadOrderPdfFont(env.DOCS_BUCKET)
    const pdf = await renderOrderListPdf({
      organizationName: report.organizationName,
      businessDate: `${date} (${period === 'lunch' ? 'Lunch' : 'Dinner'})`,
      orders: report.orders,
    }, { fontBytes })
    await sendAccountKitchenDocument(env, accountUserId, pdf, `order-list-${date}-${period}.pdf`)

    await db.batch([
      db.update(accountOrderListDeliveries).set({ status: 'sent', orderCount: report.orders.length, errorCategory: null, updatedAt: new Date() }).where(eq(accountOrderListDeliveries.id, deliveryId)),
      ...chunkRowsForParameterLimit(report.orderIds, 2).map((ids) => db.insert(accountOrderListDeliveryOrders).values(ids.map((orderId) => ({ deliveryId, orderId })))),
      ...chunkRowsForParameterLimit(report.orderIds, 1, 80).map((ids) => db.update(notificationJobs).set({ errorCategory: null, nextRetryAt: null })
        .where(and(inArray(notificationJobs.orderId, ids), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled'))))),
      ...chunkRowsForParameterLimit(finishedIds, 1, 80).map((ids) => db.update(notificationJobs).set({ status: 'sent', lastAttemptAt: new Date(), nextRetryAt: null, errorCategory: null })
        .where(and(inArray(notificationJobs.orderId, ids), or(eq(notificationJobs.status, 'pending'), eq(notificationJobs.status, 'retry_scheduled'))))),
    ])
  } catch (error) {
    const errorCategory = error instanceof WhatsappError ? error.code : 'internal_error'
    await db.update(accountOrderListDeliveries).set({ status: 'failed', errorCategory, updatedAt: new Date() }).where(eq(accountOrderListDeliveries.id, deliveryId))
    console.error('Order list automatic delivery failed', { accountUserId, date, period, errorCategory })
  }
}

/** Each account/date/meal-period slot is claimed once, even across overlapping cron runs. */
export async function processDueOrderListSummaries(env: Env, now = new Date()) {
  const db = createDb(env)
  const clock = malaysiaKitchenClock(now)
  const schedules = await db.select().from(accountOrderListSchedules)
    .where(sql`${accountOrderListSchedules.effectiveDate} <= ${clock.date}`)
    .orderBy(desc(accountOrderListSchedules.effectiveDate))
  const seenAccounts = new Set<string>()
  for (const schedule of schedules) {
    if (seenAccounts.has(schedule.accountUserId)) continue
    seenAccounts.add(schedule.accountUserId)
    const slots: Array<{ period: Period; time: string | null }> = [
      { period: 'lunch', time: schedule.lunchTime },
      { period: 'dinner', time: schedule.dinnerTime },
    ]
    for (const slot of slots) {
      if (!slot.time || slot.time > clock.time) continue
      const id = newId('order_list_auto')
      const [claimed] = await db.insert(accountOrderListDeliveries).values({
        id, accountUserId: schedule.accountUserId, reportDate: clock.date, period: slot.period, status: 'sending',
      }).onConflictDoNothing().returning({ id: accountOrderListDeliveries.id })
      if (!claimed) continue
      await deliver(env, db, schedule.accountUserId, clock.date, slot.period, id)
    }
  }
}

export async function retryOrderListAutoDelivery(env: Env, accountUserId: string, deliveryId: string) {
  const db = createDb(env)
  const [delivery] = await db.select().from(accountOrderListDeliveries)
    .where(and(eq(accountOrderListDeliveries.id, deliveryId), eq(accountOrderListDeliveries.accountUserId, accountUserId))).limit(1)
  if (!delivery) return null
  if (delivery.status !== 'failed') return false
  const [claimed] = await db.update(accountOrderListDeliveries).set({ status: 'sending', errorCategory: null, updatedAt: new Date() })
    .where(and(eq(accountOrderListDeliveries.id, deliveryId), eq(accountOrderListDeliveries.accountUserId, accountUserId), eq(accountOrderListDeliveries.status, 'failed')))
    .returning({ id: accountOrderListDeliveries.id })
  if (!claimed) return false
  await deliver(env, db, accountUserId, delivery.reportDate, delivery.period, delivery.id)
  const [result] = await db.select().from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.id, deliveryId)).limit(1)
  return result
}
