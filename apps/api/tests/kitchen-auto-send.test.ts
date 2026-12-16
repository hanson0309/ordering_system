import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { accountKitchenDeliveries, accountKitchenSchedules, orderItems, users } from '../src/db/schema'
import { newId } from '../src/lib/id'
import { buildAccountKitchenReport, malaysiaKitchenClock, processDueKitchenReports } from '../src/services/kitchen-auto-send'
import { WhatsappError } from '../src/services/notifications'
import * as notifications from '../src/services/notifications'
import * as kitchenPdf from '../src/services/kitchen-pdf'
import * as orderPdf from '../src/services/order-pdf'
import { SELF, addMembership, createCustomer, createOrder, createTenant, createUser, db, env, loginAndGetCookie } from './helpers'
import type { Env } from '../src/types'

const reportDate = '2027-01-04'

async function addKitchenOrder(tenantId: string, name: string, period: 'lunch' | 'dinner') {
  const customerId = await createCustomer(tenantId, name)
  const orderId = await createOrder(tenantId, customerId, `KITCHEN-${name}`)
  await db().insert(orderItems).values({ id: newId('item'), tenantId, orderId, productNameSnapshot: `${name} meal`, unitPriceSenSnapshot: 850, quantity: 1, preparationDateSnapshot: reportDate, preparationPeriodSnapshot: period, kitchenCategorySnapshot: 'meal' })
  return orderId
}

describe('automatic account kitchen reports', () => {
  it('validates and saves an account-wide schedule for a platform administrator', async () => {
    const owner = await createUser('kitchen-auto-owner@example.com')
    const tenant = await createTenant('Kitchen auto owner store', 'kitchen-auto-owner', owner)
    await addMembership(owner, tenant, 'owner')
    const ownerCookie = await loginAndGetCookie('kitchen-auto-owner@example.com')
    const input = { accountUserId: owner, mode: 'periods', lunchTime: '08:05', dinnerTime: '14:05', allTime: null, language: 'ms' }
    const forbidden = await SELF.fetch('https://test.local/api/dashboard/whatsapp-kitchen-schedule', { method: 'PUT', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: JSON.stringify(input) })
    expect(forbidden.status).toBe(403)

    const admin = await createUser('kitchen-auto-platform@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin))
    const adminTenant = await createTenant('Kitchen auto platform store', 'kitchen-auto-platform')
    await addMembership(admin, adminTenant, 'owner')
    const cookie = await loginAndGetCookie('kitchen-auto-platform@example.com')
    const invalid = await SELF.fetch('https://test.local/api/dashboard/whatsapp-kitchen-schedule', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ...input, lunchTime: null }) })
    expect(invalid.status).toBe(400)
    const saved = await SELF.fetch('https://test.local/api/dashboard/whatsapp-kitchen-schedule', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(input) })
    expect(saved.status).toBe(200)
    await expect(saved.json()).resolves.toMatchObject({ schedule: { mode: 'periods', lunchTime: '08:05', dinnerTime: '14:05', language: 'ms', effectiveDate: malaysiaKitchenClock().tomorrow } })
    const read = await SELF.fetch(`https://test.local/api/dashboard/whatsapp-kitchen-schedule?accountUserId=${owner}`, { headers: { cookie } })
    await expect(read.json()).resolves.toMatchObject({ schedule: { mode: 'periods' }, deliveries: [] })
  })

  it('combines all of an account’s stores, excludes other accounts, and submits each period once', async () => {
    const owner = await createUser('kitchen-auto-combine@example.com')
    const first = await createTenant('First account store', 'kitchen-auto-first', owner)
    const second = await createTenant('Second account store', 'kitchen-auto-second', owner)
    const other = await createTenant('Different account store', 'kitchen-auto-other', await createUser('kitchen-auto-other@example.com'))
    await addKitchenOrder(first, 'First', 'lunch')
    await addKitchenOrder(second, 'Second', 'lunch')
    await addKitchenOrder(second, 'Evening', 'dinner')
    await addKitchenOrder(other, 'Foreign', 'lunch')
    const report = await buildAccountKitchenReport(db(), owner, reportDate, 'lunch')
    expect(report.lines.map((line) => line.productName)).toEqual(['First meal', 'Second meal'])
    expect(report.lines.map((line) => line.regionName)).toEqual(expect.arrayContaining([expect.stringContaining('First account store'), expect.stringContaining('Second account store')]))
    expect(report.orderCount).toBe(2)

    await db().insert(accountKitchenSchedules).values({ accountUserId: owner, mode: 'periods', lunchTime: '08:05', dinnerTime: '14:05', allTime: null, language: 'ms', effectiveDate: reportDate })
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(kitchenPdf, 'renderKitchenPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T00:04:00Z'))
      expect(sendSpy).not.toHaveBeenCalled()
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T00:05:00Z'))
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T00:10:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenCalledWith(expect.anything(), owner, expect.any(Uint8Array), `kitchen-${reportDate}-lunch-ms.pdf`)
      expect(pdfSpy.mock.calls[0][0]).toMatchObject({ orderCount: 2, filters: { date: reportDate, period: 'lunch' } })
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T06:05:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(2)
      expect(pdfSpy.mock.calls[1][0]).toMatchObject({ orderCount: 1, filters: { date: reportDate, period: 'dinner' } })
      const deliveries = await db().select().from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.accountUserId, owner))
      expect(deliveries.map((delivery) => [delivery.period, delivery.status, delivery.orderCount]).sort()).toEqual([['dinner', 'sent', 1], ['lunch', 'sent', 2]])
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('supports one all-day report and records a rejected send without automatic duplication', async () => {
    const owner = await createUser('kitchen-auto-all@example.com')
    const tenant = await createTenant('All-day account store', 'kitchen-auto-all', owner)
    await addKitchenOrder(tenant, 'AllDay', 'lunch')
    await db().insert(accountKitchenSchedules).values({ accountUserId: owner, mode: 'all', lunchTime: null, dinnerTime: null, allTime: '15:00', language: 'en', effectiveDate: reportDate })
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(kitchenPdf, 'renderKitchenPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockRejectedValue(new WhatsappError('whatsapp_rejected'))
    try {
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T07:00:00Z'))
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T07:05:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(pdfSpy.mock.calls[0][0].filters.period).toBe('all')
      const [delivery] = await db().select().from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.accountUserId, owner))
      expect(delivery).toMatchObject({ status: 'failed', errorCategory: 'whatsapp_rejected', period: 'all' })
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('keeps unknown-period orders out of both separate reports and skips empty deliveries', async () => {
    const owner = await createUser('kitchen-auto-unknown@example.com')
    const tenant = await createTenant('Unknown period store', 'kitchen-auto-unknown', owner)
    const customerId = await createCustomer(tenant, 'Unknown')
    const orderId = await createOrder(tenant, customerId, 'KITCHEN-UNKNOWN')
    await db().insert(orderItems).values({ id: newId('item'), tenantId: tenant, orderId, productNameSnapshot: 'Unassigned meal', unitPriceSenSnapshot: 850, quantity: 1, preparationDateSnapshot: reportDate, preparationPeriodSnapshot: null, kitchenCategorySnapshot: 'meal' })
    expect((await buildAccountKitchenReport(db(), owner, reportDate, 'all')).lines).toHaveLength(1)
    expect((await buildAccountKitchenReport(db(), owner, reportDate, 'lunch')).lines).toHaveLength(0)
    expect((await buildAccountKitchenReport(db(), owner, reportDate, 'dinner')).lines).toHaveLength(0)
    await db().insert(accountKitchenSchedules).values({ accountUserId: owner, mode: 'periods', lunchTime: '08:05', dinnerTime: '14:05', allTime: null, language: 'ms', effectiveDate: reportDate })
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueKitchenReports(env as unknown as Env, new Date('2027-01-04T06:05:00Z'))
      expect(sendSpy).not.toHaveBeenCalled()
      const deliveries = await db().select().from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.accountUserId, owner))
      expect(deliveries.map((delivery) => [delivery.period, delivery.status, delivery.orderCount]).sort()).toEqual([['dinner', 'skipped', 0], ['lunch', 'skipped', 0]])
    } finally { sendSpy.mockRestore() }
  })

  it('retries only a failed delivery belonging to the selected account', async () => {
    const owner = await createUser('kitchen-retry-owner@example.com')
    const other = await createUser('kitchen-retry-other@example.com')
    const tenant = await createTenant('Retry store', 'kitchen-retry-store', owner)
    await addKitchenOrder(tenant, 'Retry', 'lunch')
    await db().insert(accountKitchenSchedules).values({ accountUserId: owner, mode: 'periods', lunchTime: '08:05', dinnerTime: '14:05', allTime: null, language: 'ms', effectiveDate: reportDate })
    const failedId = newId('kitchen_auto')
    const sentId = newId('kitchen_auto')
    const foreignId = newId('kitchen_auto')
    await db().insert(accountKitchenDeliveries).values([
      { id: failedId, accountUserId: owner, reportDate, period: 'lunch', status: 'failed', errorCategory: 'whatsapp_rejected' },
      { id: sentId, accountUserId: owner, reportDate, period: 'dinner', status: 'sent' },
      { id: foreignId, accountUserId: other, reportDate, period: 'all', status: 'failed' },
    ])
    const admin = await createUser('kitchen-retry-admin@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin))
    const adminTenant = await createTenant('Retry admin store', 'kitchen-retry-admin-store')
    await addMembership(admin, adminTenant, 'owner')
    const cookie = await loginAndGetCookie('kitchen-retry-admin@example.com')
    const request = (id: string, accountUserId = owner) => SELF.fetch(`https://test.local/api/dashboard/whatsapp-kitchen-deliveries/${id}/retry`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ accountUserId }),
    })
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(kitchenPdf, 'renderKitchenPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      expect((await request(foreignId)).status).toBe(404)
      expect((await request(sentId)).status).toBe(409)
      expect(sendSpy).not.toHaveBeenCalled()
      const retried = await request(failedId)
      expect(retried.status).toBe(200)
      await expect(retried.json()).resolves.toMatchObject({ delivery: { id: failedId, status: 'sent', orderCount: 1, errorCategory: null } })
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect((await request(failedId)).status).toBe(409)
      expect((await request(foreignId, other)).status).toBe(404)
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })
})
