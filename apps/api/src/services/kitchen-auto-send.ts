import { and, eq, ne } from 'drizzle-orm'
import { createDb, type Db } from '../db/client'
import { accountKitchenDeliveries, accountKitchenSchedules, tenants, users } from '../db/schema'
import { newId } from '../lib/id'
import { renderKitchenPdf } from './kitchen-pdf'
import { getKitchenReport, summarizeKitchenLines } from './kitchen-summary'
import { loadOrderPdfFont } from './order-pdf'
import { sendAccountKitchenDocument, WhatsappError } from './notifications'
import type { Env } from '../types'
import type { KitchenPeriodFilter, KitchenReport, KitchenReportLanguage } from '../../../../shared/kitchen'

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000

export function malaysiaKitchenClock(now = new Date()) {
  const local = new Date(now.getTime() + MALAYSIA_OFFSET_MS)
  return {
    date: local.toISOString().slice(0, 10),
    time: local.toISOString().slice(11, 16),
    tomorrow: new Date(local.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  }
}

export async function buildAccountKitchenReport(db: Db, accountUserId: string, date: string, period: KitchenPeriodFilter, now = new Date()): Promise<KitchenReport> {
  const [[account], stores] = await Promise.all([
    db.select({ username: users.username }).from(users).where(eq(users.id, accountUserId)).limit(1),
    db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(and(eq(tenants.accountUserId, accountUserId), eq(tenants.status, 'active'))),
  ])
  const reports = await Promise.all(stores.map((store) => getKitchenReport(db, store.id, { date, period }, now)))
  const lines = reports.flatMap((report, index) => report.lines.map((line) => ({
    ...line,
    regionName: `${stores[index].name} / ${line.regionName ?? '-'}`,
  })))
  const report = {
    organizationName: stores.length === 1 ? stores[0].name : account?.username ?? 'Account',
    regionName: null,
    branchName: null,
    filters: { date, period },
    generatedAt: now.toISOString(),
    orderCount: new Set(lines.map((line) => line.orderId)).size,
    issueCount: lines.filter((line) => line.issues.length > 0).length,
    rows: summarizeKitchenLines(lines),
    lines,
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ date, period, lines })))
  return { ...report, revision: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') }
}

async function deliver(env: Env, db: Db, accountUserId: string, date: string, period: KitchenPeriodFilter, language: KitchenReportLanguage, deliveryId: string, now: Date) {
  try {
    const report = await buildAccountKitchenReport(db, accountUserId, date, period, now)
    if (report.lines.length === 0) {
      await db.update(accountKitchenDeliveries).set({ status: 'skipped', orderCount: 0, updatedAt: new Date() }).where(eq(accountKitchenDeliveries.id, deliveryId))
      return
    }
    const font = await loadOrderPdfFont(env.DOCS_BUCKET)
    if (!font) throw new Error('pdf_font_not_configured')
    const pdf = await renderKitchenPdf(report, font, language)
    await sendAccountKitchenDocument(env, accountUserId, pdf, `kitchen-${date}-${period}-${language}.pdf`)
    await db.update(accountKitchenDeliveries).set({ status: 'sent', orderCount: report.orderCount, errorCategory: null, updatedAt: new Date() }).where(eq(accountKitchenDeliveries.id, deliveryId))
  } catch (error) {
    const errorCategory = error instanceof WhatsappError ? error.code : error instanceof Error && error.message === 'pdf_font_not_configured' ? 'pdf_font_not_configured' : 'internal_error'
    await db.update(accountKitchenDeliveries).set({ status: 'failed', errorCategory, updatedAt: new Date() }).where(eq(accountKitchenDeliveries.id, deliveryId))
    console.error('Kitchen automatic delivery failed', { accountUserId, date, period, errorCategory })
  }
}

/** The five-minute Worker cron submits at most one automatic report per account, date, and period. */
export async function processDueKitchenReports(env: Env, now = new Date()) {
  const db = createDb(env)
  const clock = malaysiaKitchenClock(now)
  const schedules = await db.select().from(accountKitchenSchedules).where(ne(accountKitchenSchedules.mode, 'off'))
  for (const schedule of schedules) {
    if (schedule.effectiveDate > clock.date) continue
    const slots: Array<{ period: KitchenPeriodFilter; time: string | null }> = schedule.mode === 'all'
      ? [{ period: 'all', time: schedule.allTime }]
      : [{ period: 'lunch', time: schedule.lunchTime }, { period: 'dinner', time: schedule.dinnerTime }]
    for (const slot of slots) {
      if (!slot.time || slot.time > clock.time) continue
      const id = newId('kitchen_auto')
      const [claimed] = await db.insert(accountKitchenDeliveries).values({ id, accountUserId: schedule.accountUserId, reportDate: clock.date, period: slot.period, status: 'sending' })
        .onConflictDoNothing().returning({ id: accountKitchenDeliveries.id })
      if (!claimed) continue
      await deliver(env, db, schedule.accountUserId, clock.date, slot.period, schedule.language, id, now)
    }
  }
}

export async function retryKitchenAutoDelivery(env: Env, accountUserId: string, deliveryId: string, now = new Date()) {
  const db = createDb(env)
  const [[delivery], [schedule]] = await Promise.all([
    db.select().from(accountKitchenDeliveries).where(and(eq(accountKitchenDeliveries.id, deliveryId), eq(accountKitchenDeliveries.accountUserId, accountUserId))).limit(1),
    db.select().from(accountKitchenSchedules).where(eq(accountKitchenSchedules.accountUserId, accountUserId)).limit(1),
  ])
  if (!delivery || !schedule) return null
  if (delivery.status !== 'failed') return false
  const [claimed] = await db.update(accountKitchenDeliveries).set({ status: 'sending', errorCategory: null, updatedAt: new Date() })
    .where(and(eq(accountKitchenDeliveries.id, deliveryId), eq(accountKitchenDeliveries.accountUserId, accountUserId), eq(accountKitchenDeliveries.status, 'failed')))
    .returning({ id: accountKitchenDeliveries.id })
  if (!claimed) return false
  await deliver(env, db, accountUserId, delivery.reportDate, delivery.period, schedule.language, delivery.id, now)
  const [result] = await db.select({ id: accountKitchenDeliveries.id, reportDate: accountKitchenDeliveries.reportDate, period: accountKitchenDeliveries.period, status: accountKitchenDeliveries.status, errorCategory: accountKitchenDeliveries.errorCategory, orderCount: accountKitchenDeliveries.orderCount })
    .from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.id, deliveryId)).limit(1)
  return result
}
