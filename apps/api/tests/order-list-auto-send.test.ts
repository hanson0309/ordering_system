import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { accountOrderListDeliveries, accountOrderListDeliveryOrders, accountOrderListSchedules, notificationJobs, orderItems, tenantSettings, users } from '../src/db/schema'
import { newId } from '../src/lib/id'
import { malaysiaKitchenClock } from '../src/services/kitchen-auto-send'
import { processDueOrderListSummaries } from '../src/services/order-list-auto-send'
import { processDueNotifications } from '../src/services/notifications'
import * as notifications from '../src/services/notifications'
import * as orderPdf from '../src/services/order-pdf'
import { SELF, addMembership, createCustomer, createOrder, createTenant, createUser, db, env, loginAndGetCookie } from './helpers'
import type { Env } from '../src/types'

const reportDate = '2027-01-04'

async function addOrder(tenantId: string, name: string, periods: Array<'lunch' | 'dinner' | null>) {
  const customerId = await createCustomer(tenantId, name)
  const orderId = await createOrder(tenantId, customerId, `SUMMARY-${name}`)
  await db().insert(notificationJobs).values({ id: newId('job'), tenantId, orderId, idempotencyKey: newId('notify') })
  await db().insert(orderItems).values(periods.map((period, index) => ({
    id: newId('item'),
    tenantId,
    orderId,
    productNameSnapshot: `${name} ${period ?? 'unknown'} ${index}`,
    unitPriceSenSnapshot: 850,
    quantity: 1,
    preparationDateSnapshot: reportDate,
    preparationPeriodSnapshot: period,
  })))
  return orderId
}

describe('automatic daily order summaries by meal', () => {
  it('restricts the account schedule to platform administrators and validates both send times', async () => {
    const owner = await createUser('summary-auto-owner@example.com')
    const tenant = await createTenant('Summary auto owner store', 'summary-auto-owner', owner)
    await addMembership(owner, tenant, 'owner')
    const ownerCookie = await loginAndGetCookie('summary-auto-owner@example.com')
    const input = { accountUserId: owner, lunchTime: '08:05', dinnerTime: '14:05' }
    const forbidden = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
      method: 'PUT', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    expect(forbidden.status).toBe(403)

    const admin = await createUser('summary-auto-platform@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin))
    const adminTenant = await createTenant('Summary auto platform store', 'summary-auto-platform')
    await addMembership(admin, adminTenant, 'owner')
    const cookie = await loginAndGetCookie('summary-auto-platform@example.com')
    const invalid = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
      method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ ...input, lunchTime: '25:61' }),
    })
    expect(invalid.status).toBe(400)
    const saved = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
      method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    expect(saved.status).toBe(200)
    await expect(saved.json()).resolves.toMatchObject({
      schedule: { lunchTime: '08:05', dinnerTime: '14:05', effectiveDate: malaysiaKitchenClock().tomorrow },
    })
    const read = await SELF.fetch(`https://test.local/api/dashboard/whatsapp-order-list-schedule?accountUserId=${owner}`, { headers: { cookie } })
    await expect(read.json()).resolves.toMatchObject({ schedule: { lunchTime: '08:05', dinnerTime: '14:05' }, deliveries: [] })
    const disabled = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
      method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ accountUserId: owner, lunchTime: null, dinnerTime: null }),
    })
    expect(disabled.status).toBe(200)
    await expect(disabled.json()).resolves.toMatchObject({ schedule: { lunchTime: null, dinnerTime: null } })
  })

  it('sends each meal once across the account stores, including a mixed order in both meals', async () => {
    const owner = await createUser('summary-auto-combine@example.com')
    const first = await createTenant('First summary store', 'summary-auto-first', owner)
    const second = await createTenant('Second summary store', 'summary-auto-second', owner)
    const other = await createTenant('Foreign summary store', 'summary-auto-other', await createUser('summary-auto-other@example.com'))
    const lunch = await addOrder(first, 'First', ['lunch'])
    const mixed = await addOrder(second, 'Mixed', ['lunch', 'dinner'])
    const dinner = await addOrder(second, 'Evening', ['dinner'])
    const unknown = await addOrder(second, 'Unknown', [null])
    await addOrder(other, 'Foreign', ['lunch'])
    const schedule = { accountUserId: owner, lunchTime: '08:05', dinnerTime: '14:05', effectiveDate: reportDate }
    await db().insert(accountOrderListSchedules).values(schedule)
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(orderPdf, 'renderOrderListPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T00:04:00Z'))
      expect(sendSpy).not.toHaveBeenCalled()
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T00:05:00Z'))
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T00:10:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy).toHaveBeenCalledWith(expect.anything(), owner, expect.any(Uint8Array), `order-list-${reportDate}-lunch.pdf`)
      expect(pdfSpy.mock.calls[0][0].orders.map((order) => order.id).sort()).toEqual([lunch, mixed].sort())
      expect(pdfSpy.mock.calls[0][0].businessDate).toBe(`${reportDate} (Lunch)`)
      expect(pdfSpy.mock.calls[0][0].orders.find((order) => order.id === mixed)?.items.map((item) => item.productNameSnapshot))
        .toEqual(['Mixed lunch 0'])
      const [mixedJobAfterLunch] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, mixed))
      expect(mixedJobAfterLunch.status).toBe('pending')

      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T06:05:00Z'))
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T06:10:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(2)
      expect(sendSpy).toHaveBeenCalledWith(expect.anything(), owner, expect.any(Uint8Array), `order-list-${reportDate}-dinner.pdf`)
      expect(pdfSpy.mock.calls[1][0].orders.map((order) => order.id).sort()).toEqual([dinner, mixed].sort())
      expect(pdfSpy.mock.calls[1][0].businessDate).toBe(`${reportDate} (Dinner)`)
      expect(pdfSpy.mock.calls[1][0].orders.find((order) => order.id === mixed)?.items.map((item) => item.productNameSnapshot))
        .toEqual(['Mixed dinner 1'])
      const deliveries = await db().select().from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.accountUserId, owner))
      expect(deliveries.map((delivery) => [delivery.period, delivery.status, delivery.orderCount]).sort())
        .toEqual([['dinner', 'sent', 2], ['lunch', 'sent', 2]])
      const [unknownJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, unknown))
      expect(unknownJob.status).toBe('pending')
      const [mixedJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, mixed))
      expect(mixedJob.status).toBe('sent')
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('skips an empty lunch summary and leaves the disabled dinner slot unsent', async () => {
    const owner = await createUser('summary-auto-lunch-only@example.com')
    const tenant = await createTenant('Lunch only summary store', 'summary-auto-lunch-only', owner)
    await addOrder(tenant, 'Dinner only', ['dinner'])
    await addOrder(tenant, 'Unassigned', [null])
    await db().insert(accountOrderListSchedules).values({
      accountUserId: owner, lunchTime: '08:05', dinnerTime: null, effectiveDate: reportDate,
    })
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T06:05:00Z'))
      expect(sendSpy).not.toHaveBeenCalled()
      const deliveries = await db().select().from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.accountUserId, owner))
      expect(deliveries.map((delivery) => [delivery.period, delivery.status, delivery.orderCount]))
        .toEqual([['lunch', 'skipped', 0]])
    } finally { sendSpy.mockRestore() }
  })

  it('does not finish a mixed order created after the lunch slot already ran', async () => {
    const owner = await createUser('summary-auto-late-owner@example.com')
    const tenant = await createTenant('Late mixed summary store', 'summary-auto-late', owner)
    const earlyMixed = await addOrder(tenant, 'Early mixed', ['lunch', 'dinner'])
    await db().insert(accountOrderListSchedules).values({
      accountUserId: owner, lunchTime: '08:05', dinnerTime: '14:05', effectiveDate: reportDate,
    })
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(orderPdf, 'renderOrderListPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T00:05:00Z'))
      const [earlyAfterLunch] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, earlyMixed))
      expect(earlyAfterLunch.status).toBe('pending')
      expect(pdfSpy.mock.calls[0][0].orders.find((order) => order.id === earlyMixed)?.items.map((item) => item.productNameSnapshot))
        .toEqual(['Early mixed lunch 0'])

      const lateMixed = await addOrder(tenant, 'Late mixed', ['lunch', 'dinner'])
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T06:05:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(2)
      expect(pdfSpy.mock.calls[1][0].orders.map((order) => order.id).sort()).toEqual([earlyMixed, lateMixed].sort())
      expect(pdfSpy.mock.calls[1][0].orders.find((order) => order.id === earlyMixed)?.items.map((item) => item.productNameSnapshot))
        .toEqual(['Early mixed dinner 1'])
      expect(pdfSpy.mock.calls[1][0].orders.find((order) => order.id === lateMixed)?.items.map((item) => item.productNameSnapshot))
        .toEqual(['Late mixed dinner 1'])
      const [earlyAfterDinner] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, earlyMixed))
      const [lateAfterDinner] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, lateMixed))
      expect(earlyAfterDinner.status).toBe('sent')
      expect(lateAfterDinner.status).toBe('pending')
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('finishes more than 100 lunch orders without exceeding D1 parameter limits', async () => {
    const owner = await createUser('summary-auto-volume-owner@example.com')
    const tenant = await createTenant('Volume summary store', 'summary-auto-volume', owner)
    for (let index = 0; index < 120; index++) {
      await addOrder(tenant, `Volume ${index}`, ['lunch'])
    }
    await db().insert(accountOrderListSchedules).values({
      accountUserId: owner, lunchTime: '08:05', dinnerTime: null, effectiveDate: reportDate,
    })
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(orderPdf, 'renderOrderListPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueOrderListSummaries(env as unknown as Env, new Date('2027-01-04T00:05:00Z'))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(pdfSpy.mock.calls[0][0].orders).toHaveLength(120)
      const [delivery] = await db().select().from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.accountUserId, owner))
      expect(delivery).toMatchObject({ status: 'sent', orderCount: 120, period: 'lunch' })
      const memberships = await db().select().from(accountOrderListDeliveryOrders).where(eq(accountOrderListDeliveryOrders.deliveryId, delivery.id))
      expect(memberships).toHaveLength(120)
      const jobs = await db().select().from(notificationJobs).where(eq(notificationJobs.tenantId, tenant))
      expect(jobs).toHaveLength(120)
      expect(jobs.every((job) => job.status === 'sent')).toBe(true)
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('keeps today’s active plan when tomorrow’s edit disables the schedule', async () => {
    const owner = await createUser('summary-auto-edit-owner@example.com')
    const tenant = await createTenant('Edited summary store', 'summary-auto-edited', owner)
    const orderId = await addOrder(tenant, 'Today lunch', ['lunch'])
    const { date: today, tomorrow } = malaysiaKitchenClock()
    await db().update(orderItems).set({ preparationDateSnapshot: today }).where(eq(orderItems.orderId, orderId))
    await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '00:00' })
    await db().insert(accountOrderListSchedules).values({ accountUserId: owner, lunchTime: '08:05', dinnerTime: '14:05', effectiveDate: today })

    const admin = await createUser('summary-auto-edit-admin@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin))
    const adminTenant = await createTenant('Edited schedule platform store', 'summary-auto-edit-admin')
    await addMembership(admin, adminTenant, 'owner')
    const cookie = await loginAndGetCookie('summary-auto-edit-admin@example.com')
    const edited = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
      method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ accountUserId: owner, lunchTime: null, dinnerTime: null }),
    })
    expect(edited.status).toBe(200)
    await expect(edited.json()).resolves.toMatchObject({ schedule: { lunchTime: null, dinnerTime: null, effectiveDate: tomorrow } })

    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(orderPdf, 'renderOrderListPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendAccountKitchenDocument').mockResolvedValue(undefined)
    try {
      await processDueNotifications(env as unknown as Env, 1000)
      const [before] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))
      expect(before).toMatchObject({ status: 'pending', errorCategory: null })

      await processDueOrderListSummaries(env as unknown as Env, new Date(`${today}T00:05:00Z`))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(pdfSpy.mock.calls[0][0].orders.map((order) => order.id)).toEqual([orderId])
      await processDueOrderListSummaries(env as unknown as Env, new Date(`${tomorrow}T06:05:00Z`))
      expect(sendSpy).toHaveBeenCalledTimes(1)
      const deliveries = await db().select().from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.accountUserId, owner))
      expect(deliveries.map((delivery) => [delivery.reportDate, delivery.period, delivery.status]))
        .toEqual([[today, 'lunch', 'sent']])
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('keeps the legacy store schedule active until a new account schedule takes effect', async () => {
    const owner = await createUser('summary-auto-legacy@example.com')
    const tenant = await createTenant('Legacy summary store', 'summary-auto-legacy', owner)
    const orderId = await addOrder(tenant, 'Legacy', ['lunch'])
    const malaysiaToday = malaysiaKitchenClock().date
    await db().update(orderItems).set({ preparationDateSnapshot: malaysiaToday }).where(eq(orderItems.orderId, orderId))
    await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '00:00' })

    const admin = await createUser('summary-auto-legacy-admin@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, admin))
    const adminTenant = await createTenant('Legacy platform store', 'summary-auto-legacy-admin')
    await addMembership(admin, adminTenant, 'owner')
    const cookie = await loginAndGetCookie('summary-auto-legacy-admin@example.com')
    const keyEnv = env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }
    const previousKey = keyEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
    keyEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = 'test-only-encryption-key'
    let fetchSpy: ReturnType<typeof vi.spyOn> | undefined
    try {
      const credentials = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', {
        method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ accountUserId: owner, accessToken: 'test-token', phoneNumberId: '123456789012345', recipientNumber: '60123456789', templateName: 'order_report_document', languageCode: 'en_US' }),
      })
      expect(credentials.status).toBe(200)
      const schedule = await SELF.fetch('https://test.local/api/dashboard/whatsapp-order-list-schedule', {
        method: 'PUT', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ accountUserId: owner, lunchTime: '08:05', dinnerTime: '14:05' }),
      })
      expect(schedule.status).toBe(200)
      const [legacySettings] = await db().select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenant))
      expect(legacySettings.orderListSendTime).toBe('00:00')

      fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 'media-id', messages: [{ id: 'message-id' }] }), { status: 200 }))
      await processDueNotifications(env as unknown as Env, 1000)
      const [job] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))
      expect(job.status).toBe('sent')
      expect(fetchSpy).toHaveBeenCalledTimes(2)

      const secondOrderId = await addOrder(tenant, 'After migration', ['dinner'])
      await db().update(orderItems).set({ preparationDateSnapshot: malaysiaToday }).where(eq(orderItems.orderId, secondOrderId))
      await db().update(accountOrderListSchedules).set({ effectiveDate: malaysiaToday }).where(eq(accountOrderListSchedules.accountUserId, owner))
      await processDueNotifications(env as unknown as Env, 1000)
      const [secondJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, secondOrderId))
      expect(secondJob.status).toBe('pending')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally {
      fetchSpy?.mockRestore()
      if (previousKey === undefined) delete keyEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
      else keyEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = previousKey
    }
  })
})
