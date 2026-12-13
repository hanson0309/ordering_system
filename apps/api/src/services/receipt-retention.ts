import { and, eq, gt, inArray, isNotNull, lte, sql } from 'drizzle-orm'
import { createDb } from '../db/client'
import { auditLogs, orders, tenantSettings } from '../db/schema'
import { newId } from '../lib/id'
import type { Env } from '../types'

export function isReceiptCleanupDue(now = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    hour12: false,
  }).format(now))
  return hour >= 3
}

export async function cleanupReceipts(env: Env, now = new Date(), limit = 100) {
  const db = createDb(env)
  const candidates = await db
    .select({
      id: orders.id,
      tenantId: orders.tenantId,
      paymentReceiptKey: orders.paymentReceiptKey,
    })
    .from(orders)
    .innerJoin(tenantSettings, eq(tenantSettings.tenantId, orders.tenantId))
    .where(and(
      isNotNull(orders.paymentReceiptKey),
      isNotNull(orders.paymentReceiptUploadedAt),
      eq(orders.paymentReceiptCleanupStatus, 'active'),
      inArray(orders.status, ['completed', 'cancelled']),
      gt(tenantSettings.receiptRetentionDays, 0),
      lte(
        orders.paymentReceiptUploadedAt,
        sql`${Math.floor(now.getTime() / 1000)} - ${tenantSettings.receiptRetentionDays} * 86400`,
      ),
    ))
    .limit(Math.min(Math.max(limit, 1), 100))

  let deleted = 0
  let failed = 0
  for (const order of candidates) {
    if (!order.paymentReceiptKey) continue
    try {
      await env.DOCS_BUCKET.delete(order.paymentReceiptKey)
      await db.batch([
        db.update(orders).set({
          paymentReceiptKey: null,
          paymentReceiptContentType: null,
          paymentReceiptDeletedAt: now,
          paymentReceiptCleanupStatus: 'deleted',
        }).where(and(
          eq(orders.id, order.id),
          eq(orders.tenantId, order.tenantId),
          eq(orders.paymentReceiptKey, order.paymentReceiptKey),
          eq(orders.paymentReceiptCleanupStatus, 'active'),
        )),
        db.insert(auditLogs).values({
          id: newId('audit'),
          tenantId: order.tenantId,
          userId: null,
          action: 'payment_receipt.retention_deleted',
          targetType: 'order',
          targetId: order.id,
        }),
      ])
      deleted += 1
    } catch (error) {
      failed += 1
      console.error('Payment receipt retention cleanup failed', order.id, error)
    }
  }
  return { deleted, failed }
}
