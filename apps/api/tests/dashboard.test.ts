import { describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { accountKitchenDeliveries, accountOrderListDeliveries, accountOrderListDeliveryOrders, accountWhatsappSettings, auditLogs, branches, categories, customers, notificationAttempts, notificationJobs, orderItems, orders, pricingRules, productImages, products, regions, scheduledMealPrices, tenantSettings, tenants, users } from '../src/db/schema'
import { newId } from '../src/lib/id'
import { chunkRowsForParameterLimit } from '../src/db/batching'
import { processDueNotifications, renderPendingOrderList } from '../src/services/notifications'
import { getAnalyticsRange, getMalaysiaDayStart } from '../src/routes/dashboard'
import type { Env } from '../src/types'
import {
  SELF,
  addMembership,
  createBranch,
  createCategory,
  createCustomer,
  createRegion,
  createProduct,
  createTenant,
  createUser,
  db,
  loginAndGetCookie,
  postPublicOrder,
  switchOrganization,
  env,
} from './helpers'

describe('tenant dashboard', () => {
  it('lets only admins delete an order and removes its kitchen, notification, delivery, audit, and file data', async () => {
    const tenant = await createTenant('Delete Order', 'dashboard-delete-order')
    const customerId = await createCustomer(tenant, 'Delete Customer')
    const orderId = newId('order')
    const jobId = newId('job')
    const reportDate = '2026-12-29'
    // Link this tenant to an account so the historical kitchen delivery aggregate can be corrected.
    const ownerId = await createUser('dashboard-delete-order-owner@example.com')
    await addMembership(ownerId, tenant, 'admin')
    await db().update(tenants).set({ accountUserId: ownerId }).where(eq(tenants.id, tenant))
    await db().insert(orders).values({ id: orderId, tenantId: tenant, customerId, orderNumber: 'DELETE-ORDER', totalSen: 1000, idempotencyKey: newId('idem'), paymentReceiptKey: `private/${tenant}/receipts/${orderId}.jpg` })
    await db().insert(orderItems).values({ id: newId('item'), tenantId: tenant, orderId, productNameSnapshot: 'Kitchen meal', unitPriceSenSnapshot: 1000, quantity: 1, serviceDateSnapshot: reportDate, servicePeriodSnapshot: 'lunch' })
    await db().insert(notificationJobs).values({ id: jobId, tenantId: tenant, orderId, idempotencyKey: newId('notify') })
    await db().insert(notificationAttempts).values({ id: newId('attempt'), jobId, tenantId: tenant, result: 'failure' })
    const deliveryId = newId('delivery')
    await db().insert(accountOrderListDeliveries).values({ id: deliveryId, accountUserId: ownerId, reportDate, period: 'lunch', status: 'sent', orderCount: 1 })
    await db().insert(accountOrderListDeliveryOrders).values({ deliveryId, orderId })
    await db().insert(accountKitchenDeliveries).values({ id: newId('kitchen_delivery'), accountUserId: ownerId, reportDate, period: 'lunch', status: 'sent', orderCount: 1 })
    await db().insert(auditLogs).values({ id: newId('audit'), tenantId: tenant, userId: ownerId, action: 'order.status_changed', targetType: 'order', targetId: orderId })
    await env.DOCS_BUCKET.put(`private/${tenant}/receipts/${orderId}.jpg`, 'receipt')
    await env.DOCS_BUCKET.put(`private/${tenant}/orders/${orderId}-v3.pdf`, 'old pdf')
    await env.DOCS_BUCKET.put(`private/${tenant}/orders/${orderId}-v4.pdf`, 'pdf')

    const adminCookie = await loginAndGetCookie('dashboard-delete-order-owner@example.com')
    const response = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}`, { method: 'DELETE', headers: { cookie: adminCookie } })
    expect(response.status, await response.clone().text()).toBe(200)
    await expect(response.json()).resolves.toEqual({ orderId, deleted: true })
    expect(await db().select().from(orders).where(eq(orders.id, orderId))).toEqual([])
    expect(await db().select().from(customers).where(eq(customers.id, customerId))).toEqual([])
    expect(await db().select().from(orderItems).where(eq(orderItems.orderId, orderId))).toEqual([])
    expect(await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))).toEqual([])
    expect(await db().select().from(notificationAttempts).where(eq(notificationAttempts.jobId, jobId))).toEqual([])
    expect(await db().select().from(accountOrderListDeliveryOrders).where(eq(accountOrderListDeliveryOrders.orderId, orderId))).toEqual([])
    await expect(db().select({ orderCount: accountOrderListDeliveries.orderCount }).from(accountOrderListDeliveries).where(eq(accountOrderListDeliveries.id, deliveryId))).resolves.toEqual([{ orderCount: 0 }])
    expect(await db().select().from(auditLogs).where(eq(auditLogs.targetId, orderId))).toEqual([])
    await expect(db().select({ orderCount: accountKitchenDeliveries.orderCount }).from(accountKitchenDeliveries).where(eq(accountKitchenDeliveries.accountUserId, ownerId))).resolves.toEqual([{ orderCount: 0 }])
    expect(await env.DOCS_BUCKET.get(`private/${tenant}/receipts/${orderId}.jpg`)).toBeNull()
    expect(await env.DOCS_BUCKET.get(`private/${tenant}/orders/${orderId}-v3.pdf`)).toBeNull()
    expect(await env.DOCS_BUCKET.get(`private/${tenant}/orders/${orderId}-v4.pdf`)).toBeNull()

    const staffId = await createUser('dashboard-delete-order-staff@example.com')
    await addMembership(staffId, tenant, 'staff')
    const staffCookie = await loginAndGetCookie('dashboard-delete-order-staff@example.com')
    const forbidden = await SELF.fetch(`https://test.local/api/dashboard/orders/${newId('missing')}`, { method: 'DELETE', headers: { cookie: staffCookie } })
    expect(forbidden.status).toBe(403)
  })

  it('keeps account-wide Cloudflare usage restricted to the platform administrator', async () => {
    const tenant = await createTenant('Usage Store', 'usage-store')
    const user = await createUser('usage-owner@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('usage-owner@example.com')
    const response = await SELF.fetch('https://test.local/api/dashboard/cloudflare-storage', { headers: { cookie } })
    expect(response.status).toBe(403)

    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, user))
    const adminResponse = await SELF.fetch('https://test.local/api/dashboard/cloudflare-storage', { headers: { cookie } })
    expect(adminResponse.status).toBe(503)
    await expect(adminResponse.json()).resolves.toMatchObject({ error: 'cloudflare_usage_not_configured' })
  })

  it('chunks copied menu rows below the D1 bound-parameter limit', () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({ index }))

    const chunks = chunkRowsForParameterLimit(rows, 16)

    expect(chunks.map((chunk) => chunk.length)).toEqual([6, 4])
    expect(chunks.flat()).toEqual(rows)
  })

  it('calculates the dashboard day boundary in Malaysia time', () => {
    expect(getMalaysiaDayStart(new Date('2026-10-17T01:30:00.000Z')).toISOString()).toBe('2026-10-16T16:00:00.000Z')
    expect(getMalaysiaDayStart(new Date('2026-10-17T16:00:00.000Z')).toISOString()).toBe('2026-10-17T16:00:00.000Z')
  })

  it('builds Malaysia-time analytics ranges for today, week, and month', () => {
    const now = new Date('2026-10-17T01:30:00.000Z')
    expect(getAnalyticsRange('today', now)).toMatchObject({
      start: new Date('2026-10-16T16:00:00.000Z'),
      granularity: 'hour',
    })
    expect(getAnalyticsRange('week', now)).toMatchObject({
      start: new Date('2026-10-11T16:00:00.000Z'),
      granularity: 'day',
    })
    expect(getAnalyticsRange('month', now)).toMatchObject({
      start: new Date('2026-09-30T16:00:00.000Z'),
      granularity: 'day',
    })
  })

  it('returns monthly KPI, trend, and top-product analytics', async () => {
    const tenant = await createTenant('Analytics Store', 'dashboard-analytics')
    const customer = await createCustomer(tenant, 'Analytics Customer')
    const recentOrderId = newId('order')
    const olderOrderId = newId('order')
    const now = Date.now()
    await db().insert(orders).values([
      { id: recentOrderId, tenantId: tenant, customerId: customer, orderNumber: 'ANALYTICS-1', totalSen: 1200, idempotencyKey: newId('idem'), createdAt: new Date(now - 60 * 60 * 1000) },
      { id: olderOrderId, tenantId: tenant, customerId: customer, orderNumber: 'ANALYTICS-2', totalSen: 800, idempotencyKey: newId('idem'), createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000) },
    ])
    await db().insert(orderItems).values({ id: newId('item'), tenantId: tenant, orderId: recentOrderId, productNameSnapshot: 'Tea', unitPriceSenSnapshot: 600, quantity: 2 })
    await db().insert(orderItems).values({ id: newId('item'), tenantId: tenant, orderId: olderOrderId, productNameSnapshot: 'Coffee', unitPriceSenSnapshot: 800, quantity: 1 })
    const user = await createUser('dashboard-analytics@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-analytics@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/summary?period=month', { headers: { cookie } })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      period: 'month',
      orderCount: 1,
      totalSen: 1200,
      averageOrderValueSen: 1200,
      topProducts: [{ name: 'Tea', quantity: 2, totalSen: 1200 }],
    })
  })

  it('does not allow creating a store directly from an account', async () => {
    const originalTenant = await createTenant('Original', 'stores-original')
    const user = await createUser('dashboard-create-store@example.com')
    await addMembership(user, originalTenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-create-store@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/stores', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'UPM Cafe', slug: 'upm-cafe', design: 'midnight', tagline: 'Fresh every day' }),
    })
    expect(response.status).toBe(404)

    const organizations = await SELF.fetch('https://test.local/api/me/organizations', { headers: { cookie } })
    const organizationBody = await organizations.json<{ organizations: { slug: string }[] }>()
    expect(organizationBody.organizations.map((organization) => organization.slug)).toEqual(['stores-original'])
  })

  it('does not expose account-level store creation to a non-owner', async () => {
    const tenant = await createTenant('Staff Store', 'stores-staff')
    const user = await createUser('dashboard-create-store-staff@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-create-store-staff@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/stores', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Blocked', slug: 'stores-blocked', design: 'clean' }),
    })
    expect(response.status).toBe(404)
  })

  it('allows an admin to delete an unused store and its menu copy', async () => {
    const tenant = await createTenant('Delete Store', 'dashboard-delete-store')
    const branchId = await createBranch(tenant, 'Temporary Store', 'temporary-store')
    const user = await createUser('dashboard-delete-store@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-delete-store@example.com')

    const response = await SELF.fetch(`https://test.local/api/dashboard/branches/${branchId}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status, await response.clone().text()).toBe(200)
    await expect(response.json()).resolves.toEqual({ deleted: true, branchId })
    const remaining = await db().select({ id: branches.id }).from(branches).where(eq(branches.id, branchId))
    expect(remaining).toEqual([])
  })

  it('protects stores that already have orders from deletion', async () => {
    const tenant = await createTenant('Keep Store', 'dashboard-keep-store')
    const branchId = await createBranch(tenant, 'Keep Store', 'keep-store')
    const customerId = await createCustomer(tenant, 'Keep Customer')
    await db().insert(orders).values({
      id: newId('order'), tenantId: tenant, branchId, customerId,
      orderNumber: 'KEEP-1', totalSen: 1000, idempotencyKey: newId('idem'),
    })
    const user = await createUser('dashboard-keep-store@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-keep-store@example.com')

    const response = await SELF.fetch(`https://test.local/api/dashboard/branches/${branchId}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({ error: 'branch_in_use' })
  })

  it('only exposes a public store through its location link', async () => {
    const tenant = await createTenant('Location Parent', 'location-parent')
    await createBranch(tenant, 'Main location', 'main-location')

    const accountStore = await SELF.fetch('https://test.local/api/public/location-parent')
    const oldLocationStore = await SELF.fetch('https://test.local/api/public/location-parent/main-location')
    const locationStore = await SELF.fetch('https://test.local/api/public/location-parent/main/main-location')

    expect(accountStore.status).toBe(404)
    expect(oldLocationStore.status).toBe(404)
    expect(locationStore.status, await locationStore.clone().text()).toBe(200)
    await expect(locationStore.json()).resolves.toMatchObject({
      name: 'Main location',
      slug: 'location-parent',
      location: { slug: 'main-location', name: 'Main location' },
    })
  })

  it('allows an owner to change the public store name and slug', async () => {
    const tenant = await createTenant('Old Name', 'old-store-name')
    const user = await createUser('dashboard-settings-name@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-settings-name@example.com')

    const update = await SELF.fetch('https://test.local/api/dashboard/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'UPM', slug: 'upm-custom', orderListSendTime: '18:30', receiptRetentionDays: 180 }),
    })
    expect(update.status).toBe(200)

    const settings = await SELF.fetch('https://test.local/api/dashboard/settings', { headers: { cookie } })
    await expect(settings.json()).resolves.toMatchObject({ settings: { orderListSendTime: '18:30', receiptRetentionDays: 180 } })

    const store = await SELF.fetch('https://test.local/api/public/upm-custom/main/default')
    expect(store.status).toBe(200)
    await expect(store.json()).resolves.toMatchObject({ name: 'Default location', slug: 'upm-custom' })

    const oldStore = await SELF.fetch('https://test.local/api/public/old-store-name/main/default')
    expect(oldStore.status).toBe(404)
  })

  it('rejects a public slug already used by another organization', async () => {
    const first = await createTenant('First', 'settings-slug-first')
    const second = await createTenant('Second', 'settings-slug-second')
    const user = await createUser('dashboard-settings-slug@example.com')
    await addMembership(user, second, 'owner')
    const cookie = await loginAndGetCookie('dashboard-settings-slug@example.com')

    const update = await SELF.fetch('https://test.local/api/dashboard/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'settings-slug-first' }),
    })
    expect(update.status).toBe(409)
    expect(await update.json()).toEqual({ error: 'slug_taken' })
    expect(first).toBeTruthy()
  })

  it('rejects unauthenticated dashboard access', async () => {
    const response = await SELF.fetch('https://test.local/api/dashboard/orders')
    expect(response.status).toBe(401)
  })

  it('deletes a product and its stored images for the selected organization', async () => {
    const tenant = await createTenant('Delete Product Store', 'delete-product-store')
    const user = await createUser('delete-product@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('delete-product@example.com')
    const productId = await createProduct(tenant, { name: 'Remove me' })
    const imageKey = `tests/${productId}.jpg`
    await env.DOCS_BUCKET.put(imageKey, 'product image')
    await db().insert(productImages).values({ id: newId('pimg'), tenantId: tenant, productId, r2Key: imageKey })

    const response = await SELF.fetch(`https://test.local/api/dashboard/products/${productId}?branchId=${(await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1))[0].id}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect(await db().select().from(products).where(eq(products.id, productId))).toEqual([])
    expect(await db().select().from(productImages).where(eq(productImages.productId, productId))).toEqual([])
    expect(await env.DOCS_BUCKET.get(imageKey)).toBeNull()
  })

  it('deletes a scheduled product and its location price adjustments', async () => {
    const tenant = await createTenant('Delete Scheduled Product', 'delete-scheduled-product')
    const user = await createUser('delete-scheduled-product@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('delete-scheduled-product@example.com')
    const productId = await createProduct(tenant, { name: 'Remove scheduled meal', priceSen: 1000 })
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const pricingRuleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: pricingRuleId, tenantId: tenant, name: 'Delivery' })
    await db().insert(scheduledMealPrices).values({
      id: newId('scheduled-price'), tenantId: tenant, productId, pricingRuleId, priceSen: 500,
    })

    const response = await SELF.fetch(`https://test.local/api/dashboard/products/${productId}?branchId=${branch.id}`, {
      method: 'DELETE', headers: { cookie },
    })

    expect(response.status).toBe(200)
    expect(await db().select().from(products).where(eq(products.id, productId))).toEqual([])
    expect(await db().select().from(scheduledMealPrices).where(eq(scheduledMealPrices.productId, productId))).toEqual([])
  })

  it('does not delete another organization product', async () => {
    const tenant = await createTenant('Product Owner Store', 'product-owner-store')
    const otherTenant = await createTenant('Other Product Store', 'other-product-store')
    const user = await createUser('other-delete-product@example.com')
    await addMembership(user, otherTenant, 'owner')
    const cookie = await loginAndGetCookie('other-delete-product@example.com')
    const productId = await createProduct(tenant, { name: 'Keep me' })

    const response = await SELF.fetch(`https://test.local/api/dashboard/products/${productId}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status).toBe(404)
    expect(await db().select().from(products).where(eq(products.id, productId))).toHaveLength(1)
  })

  it('deletes a category and keeps its products uncategorized', async () => {
    const tenant = await createTenant('Delete Category Store', 'delete-category-store')
    const user = await createUser('delete-category@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('delete-category@example.com')
    const categoryId = await createCategory(tenant, 'Snacks')
    const productId = await createProduct(tenant, { name: 'Chips', categoryId })

    const response = await SELF.fetch(`https://test.local/api/dashboard/categories/${categoryId}?branchId=${(await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1))[0].id}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect(await db().select().from(categories).where(eq(categories.id, categoryId))).toEqual([])
    expect(await db().select({ categoryId: products.categoryId }).from(products).where(eq(products.id, productId))).toEqual([{ categoryId: null }])
  })

  it('does not delete another organization category', async () => {
    const tenant = await createTenant('Category Owner Store', 'category-owner-store')
    const otherTenant = await createTenant('Other Category Store', 'other-category-store')
    const user = await createUser('other-delete-category@example.com')
    await addMembership(user, otherTenant, 'owner')
    const cookie = await loginAndGetCookie('other-delete-category@example.com')
    const categoryId = await createCategory(tenant, 'Keep category')

    const response = await SELF.fetch(`https://test.local/api/dashboard/categories/${categoryId}`, {
      method: 'DELETE',
      headers: { cookie },
    })

    expect(response.status).toBe(404)
    expect(await db().select().from(categories).where(eq(categories.id, categoryId))).toHaveLength(1)
  })

  it('blocks tenant owners from changing WhatsApp configuration', async () => {
    const tenant = await createTenant('Telegram Store', 'telegram-global-protection')
    const user = await createUser('telegram-tenant-owner@example.com')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('telegram-tenant-owner@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: 'secret-token', recipientNumber: '60123456789' }),
    })

    expect(response.status).toBe(403)
  })

  it('lets a platform admin save encrypted WhatsApp configuration without returning the token', async () => {
    const user = await createUser('telegram-configured-account@example.com')
    const tenant = await createTenant('Telegram Platform Store', 'telegram-platform-settings', user)
    const platformUser = await createUser('telegram-platform-admin@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, platformUser))
    const platformTenant = await createTenant('Platform Admin Store', 'telegram-platform-admin-store')
    await addMembership(platformUser, platformTenant, 'owner')
    const cookie = await loginAndGetCookie('telegram-platform-admin@example.com')
    const testEnv = env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }
    const previousKey = testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
    testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = 'test-only-encryption-key'
    let fetchSpy: ReturnType<typeof vi.spyOn> | undefined

    try {
      const save = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ accountUserId: user, accessToken: 'sensitive-bot-token', phoneNumberId: '123456789012345', recipientNumber: '60100123456', templateName: 'order_report_document', languageCode: 'en(US)' }),
      })
      expect(save.status).toBe(200)
      expect(await save.json()).toEqual({ configured: true, phoneNumberId: '123456789012345', recipientNumber: '60100123456', templateName: 'order_report_document', languageCode: 'en_US' })

      const [stored] = await db().select().from(accountWhatsappSettings).where(eq(accountWhatsappSettings.accountUserId, user))
      expect(stored.value).not.toContain('sensitive-bot-token')

      const read = await SELF.fetch(`https://test.local/api/dashboard/whatsapp-settings?accountUserId=${user}`, { headers: { cookie } })
      expect(read.status).toBe(200)
      expect(await read.json()).toEqual({ configured: true, phoneNumberId: '123456789012345', recipientNumber: '60100123456', templateName: 'order_report_document', languageCode: 'en_US' })

      const product = await createProduct(tenant)
      const createdOrder = await postPublicOrder('telegram-platform-settings', {
        idempotencyKey: 'telegram-shared-config-order',
        customer: { name: 'Tia', phone: '0165555555' },
        items: [{ productId: product, quantity: 1 }],
      })
      expect(createdOrder.status).toBe(201)
      await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '00:00' })

      fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 'media-id', messages: [{ id: 'message-id' }] }), { status: 200 }))
      const testMessage = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings/test', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ accountUserId: user }) })
      expect(testMessage.status).toBe(200)
      expect(await testMessage.json()).toEqual({ sent: true })
      expect(fetchSpy).toHaveBeenCalledWith('https://graph.facebook.com/v24.0/123456789012345/media', expect.objectContaining({ method: 'POST', headers: { Authorization: 'Bearer sensitive-bot-token' } }))
      const uploaded = (fetchSpy.mock.calls[0]?.[1] as RequestInit).body as FormData
      expect((uploaded.get('file') as File).name).toBe('whatsapp-test.pdf')
      const messageBody = JSON.parse(String((fetchSpy.mock.calls[1]?.[1] as RequestInit).body))
      expect(messageBody).toMatchObject({ to: '60100123456', type: 'template', template: { name: 'order_report_document', language: { code: 'en_US' }, components: [{ type: 'header', parameters: [{ type: 'document', document: { id: 'media-id', filename: 'whatsapp-test.pdf' } }] }] } })
      await processDueNotifications(env as unknown as Env, 1000)
      expect(fetchSpy).toHaveBeenCalledWith('https://graph.facebook.com/v24.0/123456789012345/messages', expect.objectContaining({ method: 'POST' }))
    } finally {
      fetchSpy?.mockRestore()
      if (previousKey === undefined) delete testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
      else testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = previousKey
    }
  })

  it('keeps WhatsApp settings isolated between dashboard accounts', async () => {
    const firstAccount = await createUser('telegram-isolation-first@example.com')
    const secondAccount = await createUser('telegram-isolation-second@example.com')
    const platformUser = await createUser('telegram-isolation-platform@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, platformUser))
    const platformTenant = await createTenant('Telegram Isolation Platform Store', 'telegram-isolation-platform')
    await addMembership(platformUser, platformTenant, 'owner')
    const cookie = await loginAndGetCookie('telegram-isolation-platform@example.com')
    const testEnv = env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }
    const previousKey = testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
    testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = 'test-only-encryption-key'

    try {
      for (const [accountUserId, accessToken, recipientNumber] of [
        [firstAccount, 'first-account-token', '60111111111'],
        [secondAccount, 'second-account-token', '60222222222'],
      ]) {
        const response = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', {
          method: 'PUT',
          headers: { cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ accountUserId, accessToken, phoneNumberId: '123456789012345', recipientNumber, templateName: 'order_report_document', languageCode: 'en_US' }),
        })
        expect(response.status).toBe(200)
      }

      const firstRead = await SELF.fetch(`https://test.local/api/dashboard/whatsapp-settings?accountUserId=${firstAccount}`, { headers: { cookie } })
      const secondRead = await SELF.fetch(`https://test.local/api/dashboard/whatsapp-settings?accountUserId=${secondAccount}`, { headers: { cookie } })
      await expect(firstRead.json()).resolves.toEqual({ configured: true, phoneNumberId: '123456789012345', recipientNumber: '60111111111', templateName: 'order_report_document', languageCode: 'en_US' })
      await expect(secondRead.json()).resolves.toEqual({ configured: true, phoneNumberId: '123456789012345', recipientNumber: '60222222222', templateName: 'order_report_document', languageCode: 'en_US' })

      const firstStored = await db().select().from(accountWhatsappSettings).where(eq(accountWhatsappSettings.accountUserId, firstAccount))
      const secondStored = await db().select().from(accountWhatsappSettings).where(eq(accountWhatsappSettings.accountUserId, secondAccount))
      expect(firstStored).toHaveLength(1)
      expect(secondStored).toHaveLength(1)
      expect(firstStored[0].value).not.toBe(secondStored[0].value)
    } finally {
      if (previousKey === undefined) delete testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY
      else testEnv.WHATSAPP_SETTINGS_ENCRYPTION_KEY = previousKey
    }
  })

  it('lists only the active tenant orders and blocks cross-tenant product mutation', async () => {
    const ne = await createTenant('NE', 'dashboard-ne-1')
    const upm = await createTenant('UPM', 'dashboard-upm-1')
    const neProduct = await createProduct(ne, { name: 'NE Product' })
    await createProduct(upm, { name: 'UPM Product' })
    await postPublicOrder('dashboard-ne-1', {
      idempotencyKey: 'dashboard-ne-order-1',
      customer: { name: 'NE', phone: '0161111111' },
      items: [{ productId: neProduct, quantity: 1 }],
    })

    const user = await createUser('dashboard-owner-1@example.com')
    await addMembership(user, ne, 'owner')
    const cookie = await loginAndGetCookie('dashboard-owner-1@example.com')

    const [neBranch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, ne)).limit(1)
    const ordersResponse = await SELF.fetch(`https://test.local/api/dashboard/orders?branchId=${neBranch.id}`, { headers: { cookie } })
    const ordersBody = await ordersResponse.json<{ orders: { customerName: string }[] }>()
    expect(ordersResponse.status).toBe(200)
    expect(ordersBody.orders.map((order) => order.customerName)).toEqual(['NE'])

    const crossTenantPatch = await SELF.fetch(`https://test.local/api/dashboard/products/${await createProduct(upm)}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'tampered' }),
    })
    expect(crossTenantPatch.status).toBe(404)

    const forbiddenSwitch = await switchOrganization(cookie, upm)
    expect(forbiddenSwitch.res.status).toBe(403)
  })

  it('lists organization orders from every region and store when no store is selected', async () => {
    const tenant = await createTenant('Organization Orders', 'dashboard-organization-orders')
    const otherTenant = await createTenant('Other Organization', 'dashboard-organization-orders-other')
    const secondRegionId = await createRegion(tenant, 'North Region', 'north')
    const secondBranchId = await createBranch(tenant, 'North Store', 'north-store', false, secondRegionId)
    const [defaultBranch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const [otherBranch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, otherTenant)).limit(1)
    const defaultCustomer = await createCustomer(tenant, 'Default Store Customer')
    const northCustomer = await createCustomer(tenant, 'North Store Customer')
    const otherCustomer = await createCustomer(otherTenant, 'Other Store Customer')

    await db().insert(orders).values([
      { id: newId('order'), tenantId: tenant, branchId: defaultBranch.id, customerId: defaultCustomer, orderNumber: 'ORG-DEFAULT', totalSen: 1000, remark: 'Historical private note', idempotencyKey: newId('idem') },
      { id: newId('order'), tenantId: tenant, branchId: secondBranchId, customerId: northCustomer, orderNumber: 'ORG-NORTH', totalSen: 1200, idempotencyKey: newId('idem') },
      { id: newId('order'), tenantId: otherTenant, branchId: otherBranch.id, customerId: otherCustomer, orderNumber: 'OTHER-ORDER', totalSen: 900, idempotencyKey: newId('idem') },
    ])

    const user = await createUser('dashboard-organization-orders@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-organization-orders@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/orders', { headers: { cookie } })
    const body = await response.json<{ orders: { orderNumber: string; regionName: string | null; branchName: string | null }[]; pagination: { total: number } }>()

    expect(response.status).toBe(200)
    expect(body.pagination.total).toBe(2)
    expect(body.orders).toEqual(expect.arrayContaining([
      expect.objectContaining({ orderNumber: 'ORG-DEFAULT', regionName: 'Main Region', branchName: 'Default location' }),
      expect.objectContaining({ orderNumber: 'ORG-NORTH', regionName: 'North Region', branchName: 'North Store' }),
    ]))
    expect(body.orders.every((order) => !Object.hasOwn(order, 'remark'))).toBe(true)
  })

  it('defaults the order list to the current Malaysia day and counts only matching orders', async () => {
    const tenant = await createTenant('Today Orders', 'dashboard-today-orders')
    const customerId = await createCustomer(tenant, 'Today Customer')
    const todayStart = getMalaysiaDayStart(new Date())
    const dayMs = 24 * 60 * 60 * 1000
    await db().insert(orders).values([
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'YESTERDAY', totalSen: 100, idempotencyKey: newId('idem'), createdAt: new Date(todayStart.getTime() - 1000) },
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'TODAY', totalSen: 200, idempotencyKey: newId('idem'), createdAt: todayStart },
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'TOMORROW', totalSen: 300, idempotencyKey: newId('idem'), createdAt: new Date(todayStart.getTime() + dayMs) },
    ])
    const user = await createUser('dashboard-today-orders@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-today-orders@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/orders?limit=1', { headers: { cookie } })
    const body = await response.json<{ orders: { orderNumber: string }[]; pagination: { limit: number; total: number } }>()

    expect(response.status).toBe(200)
    expect(body.orders.map((order) => order.orderNumber)).toEqual(['TODAY'])
    expect(body.pagination).toMatchObject({ limit: 1, total: 1 })
  })

  it('filters order submission dates across Malaysia midnight with inclusive selected dates', async () => {
    const tenant = await createTenant('Date Range Orders', 'dashboard-date-range-orders')
    const customerId = await createCustomer(tenant, 'Date Range Customer')
    await db().insert(orders).values([
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'BEFORE', totalSen: 100, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-26T15:59:59.000Z') },
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'FIRST-DAY', totalSen: 200, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-26T16:00:00.000Z') },
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'LAST-DAY', totalSen: 300, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-28T15:59:59.000Z') },
      { id: newId('order'), tenantId: tenant, customerId, orderNumber: 'AFTER', totalSen: 400, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-28T16:00:00.000Z') },
    ])
    const user = await createUser('dashboard-date-range-orders@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-date-range-orders@example.com')
    const headers = { cookie }

    const range = await SELF.fetch('https://test.local/api/dashboard/orders?dateScope=range&fromDate=2026-12-27&toDate=2026-12-28&limit=1', { headers })
    const firstPage = await range.json<{ orders: { orderNumber: string }[]; pagination: { total: number } }>()
    expect(range.status).toBe(200)
    expect(firstPage.orders.map((order) => order.orderNumber)).toEqual(['LAST-DAY'])
    expect(firstPage.pagination.total).toBe(2)

    const secondPage = await SELF.fetch('https://test.local/api/dashboard/orders?dateScope=range&fromDate=2026-12-27&toDate=2026-12-28&limit=1&offset=1', { headers })
    await expect(secondPage.json()).resolves.toMatchObject({ orders: [{ orderNumber: 'FIRST-DAY' }], pagination: { total: 2 } })

    const all = await SELF.fetch('https://test.local/api/dashboard/orders?dateScope=all', { headers })
    const allBody = await all.json<{ orders: { orderNumber: string }[]; pagination: { total: number } }>()
    expect(all.status).toBe(200)
    expect(allBody.pagination.total).toBe(4)
    expect(allBody.orders.map((order) => order.orderNumber)).toEqual(['AFTER', 'LAST-DAY', 'FIRST-DAY', 'BEFORE'])
  })

  it('rejects invalid order date ranges', async () => {
    const tenant = await createTenant('Invalid Dates', 'dashboard-invalid-dates')
    const user = await createUser('dashboard-invalid-dates@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-invalid-dates@example.com')

    for (const query of [
      'dateScope=range&fromDate=2026-12-27',
      'dateScope=range&fromDate=2026-02-30&toDate=2026-03-01',
      'dateScope=range&fromDate=2026-12-29&toDate=2026-12-27',
      'dateScope=invalid',
    ]) {
      const response = await SELF.fetch(`https://test.local/api/dashboard/orders?${query}`, { headers: { cookie } })
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'invalid_date_range' })
    }
  })

  it('lists distinct customer-selected meal dates instead of the order submission time', async () => {
    const tenant = await createTenant('Meal Date List', 'dashboard-meal-date-list')
    const customerId = await createCustomer(tenant, 'Meal Customer')
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const chosenOrderId = newId('order')
    const legacyOrderId = newId('order')
    await db().insert(orders).values([
      { id: chosenOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'MEAL-DATES', totalSen: 3000, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-28T01:00:00.000Z') },
      { id: legacyOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'NO-MEAL-DATE', totalSen: 500, idempotencyKey: newId('idem'), createdAt: new Date('2026-12-28T02:00:00.000Z') },
    ])
    await db().insert(orderItems).values([
      { id: newId('item'), tenantId: tenant, orderId: chosenOrderId, productNameSnapshot: 'Friday lunch', unitPriceSenSnapshot: 1000, quantity: 1, serviceDateSnapshot: '2027-01-01', servicePeriodSnapshot: 'lunch' },
      { id: newId('item'), tenantId: tenant, orderId: chosenOrderId, productNameSnapshot: 'Friday drink', unitPriceSenSnapshot: 500, quantity: 1, serviceDateSnapshot: '2027-01-01', servicePeriodSnapshot: 'lunch' },
      { id: newId('item'), tenantId: tenant, orderId: chosenOrderId, productNameSnapshot: 'Thursday dinner', unitPriceSenSnapshot: 1500, quantity: 1, serviceDateSnapshot: '2026-12-31', servicePeriodSnapshot: 'dinner' },
      { id: newId('item'), tenantId: tenant, orderId: legacyOrderId, productNameSnapshot: 'Old item', unitPriceSenSnapshot: 500, quantity: 1 },
    ])
    const user = await createUser('dashboard-meal-date-list@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-meal-date-list@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/orders?dateScope=all', { headers: { cookie } })
    const body = await response.json<{ orders: { orderNumber: string; serviceSlots: { date: string; period: string | null }[] }[] }>()

    expect(response.status).toBe(200)
    expect(body.orders.find((order) => order.orderNumber === 'MEAL-DATES')?.serviceSlots).toEqual([
      { date: '2026-12-31', period: 'dinner' },
      { date: '2027-01-01', period: 'lunch' },
    ])
    expect(body.orders.find((order) => order.orderNumber === 'NO-MEAL-DATE')?.serviceSlots).toEqual([])

    const serviceDateRange = await SELF.fetch('https://test.local/api/dashboard/orders?dateScope=range&fromDate=2026-12-31&toDate=2027-01-01', { headers: { cookie } })
    await expect(serviceDateRange.json()).resolves.toMatchObject({ orders: [{ orderNumber: 'MEAL-DATES' }], pagination: { total: 1 } })

    const orderDateRange = await SELF.fetch('https://test.local/api/dashboard/orders?dateBasis=order&dateScope=range&fromDate=2026-12-28&toDate=2026-12-28', { headers: { cookie } })
    const orderDateBody = await orderDateRange.json<{ orders: { orderNumber: string }[]; pagination: { total: number } }>()
    expect(orderDateBody.pagination.total).toBe(2)
    expect(orderDateBody.orders.map((order) => order.orderNumber)).toEqual(['NO-MEAL-DATE', 'MEAL-DATES'])
  })

  it('scopes dashboard orders and analytics to the selected region', async () => {
    const tenant = await createTenant('Region Scope', 'dashboard-region-scope')
    const northRegionId = await createRegion(tenant, 'North', 'north')
    const northBranchId = await createBranch(tenant, 'North Store', 'north-store', false, northRegionId)
    const [mainBranch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const mainCustomer = await createCustomer(tenant, 'Main Region Customer')
    const northCustomer = await createCustomer(tenant, 'North Region Customer')

    await db().insert(orders).values([
      { id: newId('order'), tenantId: tenant, branchId: mainBranch.id, customerId: mainCustomer, orderNumber: 'REGION-MAIN', totalSen: 1000, idempotencyKey: newId('idem'), createdAt: new Date(Date.now() - 60 * 60 * 1000) },
      { id: newId('order'), tenantId: tenant, branchId: northBranchId, customerId: northCustomer, orderNumber: 'REGION-NORTH', totalSen: 2500, idempotencyKey: newId('idem'), createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    ])

    const user = await createUser('dashboard-region-scope@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-region-scope@example.com')
    const ordersResponse = await SELF.fetch(`https://test.local/api/dashboard/orders?regionId=${northRegionId}`, { headers: { cookie } })
    const ordersBody = await ordersResponse.json<{ orders: { orderNumber: string }[]; pagination: { total: number } }>()
    const summaryResponse = await SELF.fetch(`https://test.local/api/dashboard/summary?regionId=${northRegionId}&period=month`, { headers: { cookie } })
    const summaryBody = await summaryResponse.json<{ orderCount: number; totalSen: number }>()

    expect(ordersResponse.status).toBe(200)
    expect(ordersBody.pagination.total).toBe(1)
    expect(ordersBody.orders.map((order) => order.orderNumber)).toEqual(['REGION-NORTH'])
    expect(summaryResponse.status).toBe(200)
    expect(summaryBody.orderCount).toBe(1)
    expect(summaryBody.totalSen).toBe(2500)
  })

  it('enforces role permissions and records an authorized status change', async () => {
    const tenant = await createTenant('NE', 'dashboard-role-1')
    const product = await createProduct(tenant, { priceSen: 2500 })
    const orderResponse = await postPublicOrder('dashboard-role-1', {
      idempotencyKey: 'dashboard-role-order-1',
      customer: { name: 'Roy', phone: '0162222222' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await orderResponse.json<{ orderId: string }>()

    const viewer = await createUser('dashboard-viewer-1@example.com')
    await addMembership(viewer, tenant, 'viewer')
    const viewerCookie = await loginAndGetCookie('dashboard-viewer-1@example.com')
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const viewerMutation = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/status?branchId=${branch.id}`, {
      method: 'PATCH',
      headers: { cookie: viewerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    })
    expect(viewerMutation.status).toBe(403)

    const owner = await createUser('dashboard-owner-2@example.com')
    await addMembership(owner, tenant, 'owner')
    const ownerCookie = await loginAndGetCookie('dashboard-owner-2@example.com')
    const mutation = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/status?branchId=${branch.id}`, {
      method: 'PATCH',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    })
    expect(mutation.status).toBe(200)

    const [savedOrder] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1)
    expect(savedOrder.status).toBe('confirmed')
    const audit = await db().select().from(auditLogs).where(eq(auditLogs.targetId, orderId))
    expect(audit).toHaveLength(1)
    expect(audit[0].tenantId).toBe(tenant)
  })

  it('keeps settings and product creation inside the active tenant', async () => {
    const ne = await createTenant('NE', 'dashboard-settings-ne')
    const upm = await createTenant('UPM', 'dashboard-settings-upm')
    const user = await createUser('dashboard-admin-1@example.com')
    await addMembership(user, ne, 'admin')
    const cookie = await loginAndGetCookie('dashboard-admin-1@example.com')

    const productResponse = await SELF.fetch('https://test.local/api/dashboard/products', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'NE New Product', priceSen: 900, categoryId: null }),
    })
    expect(productResponse.status).toBe(201)

    const settingsResponse = await SELF.fetch('https://test.local/api/dashboard/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ businessInfo: { tagline: 'Telegram orders' } }),
    })
    expect(settingsResponse.status).toBe(200)

    const switchResponse = await switchOrganization(cookie, upm)
    expect(switchResponse.res.status).toBe(403)
  })

  it('allows an admin to edit an existing menu product', async () => {
    const tenant = await createTenant('NE', 'dashboard-edit-product')
    const productId = await createProduct(tenant, { name: 'Old name', priceSen: 900 })
    const user = await createUser('dashboard-edit-product@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-edit-product@example.com')

    const response = await SELF.fetch(`https://test.local/api/dashboard/products/${productId}?branchId=${(await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1))[0].id}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'New name', priceSen: 1250, imageUrl: null, isAvailable: false }),
    })

    expect(response.status).toBe(200)
    const [product] = await db().select().from(products).where(eq(products.id, productId)).limit(1)
    expect(product.name).toBe('New name')
    expect(product.priceSen).toBe(1250)
    expect(product.isAvailable).toBe(false)
  })

  it('creates a location with a one-time copy of the default menu', async () => {
    const tenant = await createTenant('NE', 'dashboard-location-copy')
    const defaultBranch = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const categoryId = 'cat-default-copy'
    await db().insert(categories).values({ id: categoryId, tenantId: tenant, branchId: defaultBranch[0].id, name: 'Drinks', sortOrder: 0 })
    await db().insert(products).values({ id: 'prod-default-copy', tenantId: tenant, branchId: defaultBranch[0].id, categoryId, name: 'Tea', priceSen: 500, isPublic: true, isAvailable: true, serviceDate: '2026-12-01', servicePeriod: 'lunch', orderCutoffAt: new Date('2026-12-01T01:00:00.000Z'), weeklyDay: 2, weeklyCutoffTime: '09:00' })
    const user = await createUser('dashboard-location-copy@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-location-copy@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/branches', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bangi', slug: 'bangi', regionId: `region_default_${tenant}`, syncDefault: true, makeDefault: false }),
    })
    expect(response.status).toBe(201)
    const body = await response.json<{ branch: { id: string } }>()
    const copied = await db().select().from(products).where(eq(products.branchId, body.branch.id))
    expect(copied.map((product) => product.name)).toEqual(['Tea'])
    expect(copied[0]).toMatchObject({ serviceDate: '2026-12-01', servicePeriod: 'lunch', weeklyDay: 2, weeklyCutoffTime: '09:00' })
    expect(copied[0].orderCutoffAt).toEqual(new Date('2026-12-01T01:00:00.000Z'))
  })

  it('creates tenant-owned regions and requires a valid region for each store', async () => {
    const tenant = await createTenant('Region API', 'dashboard-region-api')
    const otherTenant = await createTenant('Other Region API', 'dashboard-other-region-api')
    const user = await createUser('dashboard-region-api@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-region-api@example.com')

    const created = await SELF.fetch('https://test.local/api/dashboard/regions', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Petaling Jaya', slug: 'pj' }),
    })
    expect(created.status).toBe(201)
    const { region } = await created.json<{ region: { id: string; tenantId: string; slug: string } }>()
    expect(region).toMatchObject({ tenantId: tenant, slug: 'pj' })

    const listed = await SELF.fetch('https://test.local/api/dashboard/regions', { headers: { cookie } })
    expect((await listed.json<{ regions: { slug: string }[] }>()).regions.map(({ slug }) => slug)).toContain('pj')

    const missingRegion = await SELF.fetch('https://test.local/api/dashboard/branches', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Missing Region', slug: 'missing-region' }),
    })
    expect(missingRegion.status).toBe(400)

    const otherRegionId = `region_default_${otherTenant}`
    const wrongTenantRegion = await SELF.fetch('https://test.local/api/dashboard/branches', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Wrong Region', slug: 'wrong-region', regionId: otherRegionId }),
    })
    expect(wrongTenantRegion.status).toBe(404)
  })

  it('creates a store with an automatic internal slug and no fixed meal period', async () => {
    const tenant = await createTenant('Automatic Store Link', 'automatic-store-link')
    const user = await createUser('automatic-store-link@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('automatic-store-link@example.com')
    const response = await SELF.fetch('https://test.local/api/dashboard/branches', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ regionId: `region_default_${tenant}`, name: '店铺 A' }),
    })
    const body = await response.json<{ branch: { slug: string; deliveryPeriod: string | null } }>()

    expect(response.status).toBe(201)
    expect(body.branch.slug).toMatch(/^store-[a-f0-9-]{36}$/)
    expect(body.branch.deliveryPeriod).toBeNull()
    const publicStore = await SELF.fetch(`https://test.local/api/public/automatic-store-link/main/${body.branch.slug}`)
    expect(publicStore.status).toBe(200)
  })

  it('deletes only empty owned regions while preserving stores and catalog data', async () => {
    const tenant = await createTenant('Delete Region Store', 'delete-region-store')
    const otherTenant = await createTenant('Other Delete Region', 'other-delete-region')
    const user = await createUser('delete-region-admin@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('delete-region-admin@example.com')
    const emptyId = await createRegion(tenant, 'Unused', 'unused')
    const catalogId = await createRegion(tenant, 'Catalog', 'catalog')
    const [catalog] = await db().insert(products).values({ id: newId('prod'), tenantId: tenant, regionId: catalogId, name: 'Meal', priceSen: 850 }).returning()

    const withStore = await SELF.fetch(`https://test.local/api/dashboard/regions/region_default_${tenant}`, { method: 'DELETE', headers: { cookie } })
    expect(withStore.status).toBe(409)
    await expect(withStore.json()).resolves.toEqual({ error: 'region_in_use' })
    const withCatalog = await SELF.fetch(`https://test.local/api/dashboard/regions/${catalogId}`, { method: 'DELETE', headers: { cookie } })
    expect(withCatalog.status).toBe(409)
    expect((await db().select().from(products).where(eq(products.id, catalog.id))).length).toBe(1)
    const wrongTenant = await SELF.fetch(`https://test.local/api/dashboard/regions/region_default_${otherTenant}`, { method: 'DELETE', headers: { cookie } })
    expect(wrongTenant.status).toBe(404)

    const deleted = await SELF.fetch(`https://test.local/api/dashboard/regions/${emptyId}`, { method: 'DELETE', headers: { cookie } })
    expect(deleted.status).toBe(200)
    expect((await db().select().from(regions).where(eq(regions.id, emptyId))).length).toBe(0)
  })

  it('allows admins to rename their regions and stores without changing their slugs', async () => {
    const tenant = await createTenant('Rename API', 'dashboard-rename-api')
    const otherTenant = await createTenant('Other Rename API', 'dashboard-other-rename-api')
    const user = await createUser('dashboard-rename-api@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-rename-api@example.com')
    const regionId = 'region-dashboard-rename'
    const otherRegionId = `region_default_${otherTenant}`
    const [branch] = await db().insert(branches).values({
      id: 'branch-dashboard-rename', tenantId: tenant, regionId: `region_default_${tenant}`, name: 'K12', slug: 'k12', isDefault: false,
    }).returning({ id: branches.id })
    await db().insert(regions).values({ id: regionId, tenantId: tenant, name: 'Old region', slug: 'old-region' })

    const renamedRegion = await SELF.fetch(`https://test.local/api/dashboard/regions/${regionId}`, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'UPM' }),
    })
    expect(renamedRegion.status).toBe(200)
    expect(await renamedRegion.json()).toMatchObject({ regionId, name: 'UPM' })

    const renamedBranch = await SELF.fetch(`https://test.local/api/dashboard/branches/${branch.id}`, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'K12 Afternoon' }),
    })
    expect(renamedBranch.status).toBe(200)
    expect(await renamedBranch.json()).toMatchObject({ branchId: branch.id, name: 'K12 Afternoon' })

    const rows = await db().select().from(branches).where(eq(branches.id, branch.id))
    expect(rows[0]).toMatchObject({ name: 'K12 Afternoon', slug: 'k12' })
    const regionRows = await db().select().from(regions).where(eq(regions.id, regionId))
    expect(regionRows[0]).toMatchObject({ name: 'UPM', slug: 'old-region' })

    const crossTenantRegion = await SELF.fetch(`https://test.local/api/dashboard/regions/${otherRegionId}`, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hijacked' }),
    })
    const otherBranch = (await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, otherTenant)).limit(1))[0]
    const crossTenantBranch = await SELF.fetch(`https://test.local/api/dashboard/branches/${otherBranch.id}`, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hijacked' }),
    })
    expect(crossTenantRegion.status).toBe(404)
    expect(crossTenantBranch.status).toBe(404)
  })

  it('allows a store slug to repeat across regions but not within one region', async () => {
    const tenant = await createTenant('Repeated Store Slug', 'dashboard-region-slugs')
    const user = await createUser('dashboard-region-slugs@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('dashboard-region-slugs@example.com')
    const firstRegionId = `region_default_${tenant}`
    const secondRegionId = 'region-dashboard-second'
    await db().insert(regions).values({ id: secondRegionId, tenantId: tenant, name: 'Second', slug: 'second' })

    const createStore = (regionId: string, name: string) => SELF.fetch('https://test.local/api/dashboard/branches', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name, slug: 'kk', regionId }),
    })
    expect((await createStore(firstRegionId, 'First KK')).status).toBe(201)
    expect((await createStore(secondRegionId, 'Second KK')).status).toBe(201)
    expect((await createStore(firstRegionId, 'Duplicate KK')).status).toBe(409)
  })

  it('keeps order detail actions inside the selected location', async () => {
    const tenant = await createTenant('NE', 'dashboard-location-order-isolation')
    const defaultRegionId = `region_default_${tenant}`
    const [firstBranch] = await db().insert(branches).values({ id: 'branch-order-a', tenantId: tenant, regionId: defaultRegionId, name: 'A', slug: 'a', isDefault: true }).returning({ id: branches.id })
    const [secondBranch] = await db().insert(branches).values({ id: 'branch-order-b', tenantId: tenant, regionId: defaultRegionId, name: 'B', slug: 'b', isDefault: false }).returning({ id: branches.id })
    const customerId = await createCustomer(tenant, 'Location Customer')
    const orderId = newId('order')
    await db().insert(orders).values({
      id: orderId,
      tenantId: tenant,
      branchId: secondBranch.id,
      customerId,
      orderNumber: 'LOC-ORDER-B',
      totalSen: 1000,
      idempotencyKey: newId('idem'),
    })
    await db().insert(notificationJobs).values({
      id: newId('job'),
      tenantId: tenant,
      orderId,
      idempotencyKey: newId('notify'),
    })

    const user = await createUser('location-order-isolation@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('location-order-isolation@example.com')
    const query = `?branchId=${firstBranch.id}`

    const detail = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}${query}`, { headers: { cookie } })
    expect(detail.status).toBe(404)

    const status = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/status${query}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    })
    expect(status.status).toBe(404)

    const pdf = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/pdf${query}`, { headers: { cookie } })
    expect(pdf.status).toBe(404)

    const retry = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/notification/retry${query}`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(retry.status).toBe(404)
  })

  it('allows organization-wide order actions without a store query', async () => {
    const tenant = await createTenant('Organization Order Actions', 'dashboard-organization-order-actions')
    const secondRegionId = await createRegion(tenant, 'South Region', 'south')
    const secondBranchId = await createBranch(tenant, 'South Store', 'south-store', false, secondRegionId)
    const customerId = await createCustomer(tenant, 'Organization Action Customer')
    const orderId = newId('order')
    const receiptKey = `private/${tenant}/receipts/${orderId}.jpg`
    await db().insert(orders).values({
      id: orderId,
      tenantId: tenant,
      branchId: secondBranchId,
      customerId,
      orderNumber: 'ORG-ACTION-1',
      totalSen: 1000,
      idempotencyKey: newId('idem'),
      paymentReceiptKey: receiptKey,
      paymentReceiptContentType: 'image/jpeg',
    })
    await db().insert(notificationJobs).values({
      id: newId('job'),
      tenantId: tenant,
      orderId,
      idempotencyKey: newId('notify'),
      status: 'failed',
    })
    await env.DOCS_BUCKET.put(receiptKey, 'receipt')

    const user = await createUser('organization-order-actions@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('organization-order-actions@example.com')

    const detail = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}`, { headers: { cookie } })
    expect(detail.status).toBe(200)

    const receipt = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/payment-receipt`, { headers: { cookie } })
    expect(receipt.status).toBe(200)
    expect(receipt.headers.get('content-type')).toContain('image/jpeg')
    expect(new TextDecoder().decode(await receipt.arrayBuffer())).toBe('receipt')

    const pdf = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/pdf`, { headers: { cookie } })
    expect(pdf.status).toBe(200)

    const status = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    })
    expect(status.status).toBe(200)

    const retry = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/notification/retry`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(retry.status).toBe(200)
  })

  it('generates a private PDF only for an authorized tenant order', async () => {
    const ne = await createTenant('NE', 'dashboard-pdf-ne')
    const upm = await createTenant('UPM', 'dashboard-pdf-upm')
    const product = await createProduct(ne, { name: 'PDF Product', priceSen: 1200 })
    const orderResponse = await postPublicOrder('dashboard-pdf-ne', {
      idempotencyKey: 'dashboard-pdf-order-1',
      customer: { name: 'PDF', phone: '0163333333' },
      items: [{ productId: product, quantity: 2 }],
    })
    const { orderId } = await orderResponse.json<{ orderId: string }>()
    await db().update(orders).set({ remark: 'Historical note in cached PDF' }).where(eq(orders.id, orderId))
    await env.DOCS_BUCKET.put(`private/${ne}/orders/${orderId}-v3.pdf`, 'old PDF with remark')

    const owner = await createUser('dashboard-pdf-owner@example.com')
    await addMembership(owner, ne, 'staff')
    const cookie = await loginAndGetCookie('dashboard-pdf-owner@example.com')
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, ne)).limit(1)
    const pdfResponse = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/pdf?branchId=${branch.id}`, { headers: { cookie } })
    const pdf = new Uint8Array(await pdfResponse.arrayBuffer())
    expect(pdfResponse.status).toBe(200)
    expect(pdfResponse.headers.get('content-type')).toContain('application/pdf')
    expect(new TextDecoder().decode(pdf.slice(0, 4))).toBe('%PDF')
    expect(await env.DOCS_BUCKET.get(`private/${ne}/orders/${orderId}-v4.pdf`)).not.toBeNull()

    const otherUser = await createUser('dashboard-pdf-other@example.com')
    await addMembership(otherUser, upm, 'owner')
    const otherCookie = await loginAndGetCookie('dashboard-pdf-other@example.com')
    const forbiddenPdf = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/pdf`, { headers: { cookie: otherCookie } })
    expect(forbiddenPdf.status).toBe(404)
  })

  it('sends queued order PDFs via WhatsApp without changing the saved order', async () => {
    const user = await createUser('dashboard-notify-owner@example.com')
    const tenant = await createTenant('NE', 'dashboard-notify-offline', user)
    const product = await createProduct(tenant, { priceSen: 800 })
    const response = await postPublicOrder('dashboard-notify-offline', {
      idempotencyKey: 'dashboard-notify-offline-order',
      customer: { name: 'Oli', phone: '0164444444' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await response.json<{ orderId: string }>()
    await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '00:00' })

    const previousKey = (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY
    ;(env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY = 'test-only-encryption-key'
    const cryptoAdmin = await createUser('dashboard-notify-platform@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, cryptoAdmin))
    const platformTenant = await createTenant('Notification Platform Admin Store', 'dashboard-notify-platform-store')
    await addMembership(cryptoAdmin, platformTenant, 'owner')
    const cookie = await loginAndGetCookie('dashboard-notify-platform@example.com')
    const save = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ accountUserId: user, accessToken: 'test-token', phoneNumberId: '123456789012345', recipientNumber: '60123456789', templateName: 'order_report_document', languageCode: 'en_US' }) })
    expect(save.status).toBe(200)
    let rejectNextMessage = true
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/messages') && rejectNextMessage) {
        rejectNextMessage = false
        return new Response(JSON.stringify({ error: { code: 131000 } }), { status: 400 })
      }
      return new Response(JSON.stringify({ id: 'media-id', messages: [{ id: 'message-id' }] }), { status: 200 })
    })

    await processDueNotifications(env as unknown as Env, 1000)
    const [rejectedJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId)).limit(1)
    expect(rejectedJob.status).toBe('pending')
    expect(rejectedJob.errorCategory).toBe('whatsapp_rejected')
    await processDueNotifications(env as unknown as Env, 1000)
    const [job] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId)).limit(1)
    const [order] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1)
    expect(job.status).toBe('sent')
    expect(job.errorCategory).toBeNull()
    expect(fetchSpy).toHaveBeenCalledWith('https://graph.facebook.com/v24.0/123456789012345/media', expect.objectContaining({ method: 'POST' }))
    expect(fetchSpy).toHaveBeenCalledWith('https://graph.facebook.com/v24.0/123456789012345/messages', expect.objectContaining({ method: 'POST' }))
    expect(fetchSpy).toHaveBeenCalledTimes(4)
    const request = fetchSpy.mock.calls[0]?.[1] as RequestInit
    const form = request.body as FormData
    expect(form.get('messaging_product')).toBe('whatsapp')
    expect((form.get('file') as File).name).toMatch(/^order-list-.+\.pdf$/)
    expect(JSON.parse(String((fetchSpy.mock.calls[1]?.[1] as RequestInit).body))).toMatchObject({ to: '60123456789', type: 'template' })
    expect(order.totalSen).toBe(800)
    expect(order.status).toBe('pending')
    fetchSpy.mockRestore()
    if (previousKey === undefined) delete (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY
    else (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY = previousKey
  })

  it('lets an admin manually send pending orders without consuming the scheduled digest', async () => {
    const user = await createUser('manual-digest-admin@example.com')
    const tenant = await createTenant('Manual Digest Store', 'manual-digest-store', user)
    const product = await createProduct(tenant, { priceSen: 1250 })
    const mainRegionId = `region_default_${tenant}`
    const northRegionId = await createRegion(tenant, 'North', 'north')
    const northBranchId = await createBranch(tenant, 'North Store', 'north-store', false, northRegionId)
    const northProduct = await createProduct(tenant, { name: 'North product', priceSen: 900 })
    await db().update(products).set({ branchId: northBranchId }).where(eq(products.id, northProduct))
    const created = await postPublicOrder('manual-digest-store', {
      idempotencyKey: 'manual-digest-order',
      customer: { name: 'Max', phone: '0167777777' },
      items: [{ productId: product, quantity: 2 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()
    const northCreated = await postPublicOrder('manual-digest-store/north/north-store', {
      idempotencyKey: 'manual-digest-north-order',
      customer: { name: 'Nia', phone: '0167777778' },
      items: [{ productId: northProduct, quantity: 1 }],
    })
    const { orderId: northOrderId } = await northCreated.json<{ orderId: string }>()
    const malaysiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date())
    const futureDate = new Date(`${malaysiaDate}T00:00:00Z`)
    futureDate.setUTCDate(futureDate.getUTCDate() + 7)
    const futureDateString = futureDate.toISOString().slice(0, 10)
    await db().update(orderItems).set({ preparationDateSnapshot: malaysiaDate }).where(eq(orderItems.orderId, orderId))
    await db().insert(orderItems).values({
      id: newId('item'), tenantId: tenant, orderId, productNameSnapshot: 'Future meal',
      unitPriceSenSnapshot: 1200, quantity: 9, preparationDateSnapshot: futureDateString,
    })
    const futureCreated = await postPublicOrder('manual-digest-store', {
      idempotencyKey: 'manual-digest-future-order',
      customer: { name: 'Fay', phone: '0167777779' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId: futureOrderId } = await futureCreated.json<{ orderId: string }>()
    await db().update(orderItems).set({ preparationDateSnapshot: futureDateString }).where(eq(orderItems.orderId, futureOrderId))
    await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '23:00', orderListLastSentDate: '2099-01-01' })
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('manual-digest-admin@example.com')
    const previousKey = (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY
    ;(env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY = 'test-only-encryption-key'
    const platformUser = await createUser('manual-digest-platform@example.com')
    await db().update(users).set({ isPlatformAdmin: true }).where(eq(users.id, platformUser))
    const platformTenant = await createTenant('Manual Digest Platform Admin Store', 'manual-digest-platform-store')
    await addMembership(platformUser, platformTenant, 'owner')
    const platformCookie = await loginAndGetCookie('manual-digest-platform@example.com')
    const save = await SELF.fetch('https://test.local/api/dashboard/whatsapp-settings', { method: 'PUT', headers: { cookie: platformCookie, 'content-type': 'application/json' }, body: JSON.stringify({ accountUserId: user, accessToken: 'test-token', phoneNumberId: '123456789012345', recipientNumber: '60123456789', templateName: 'order_report_document', languageCode: 'en_US' }) })
    expect(save.status).toBe(200)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 'media-id', messages: [{ id: 'message-id' }] }), { status: 200 }))

    const response = await SELF.fetch(`https://test.local/api/dashboard/orders/order-list/send-now?regionId=${mainRegionId}`, { method: 'POST', headers: { cookie } })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ sent: true, orderCount: 1 })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const sentFile = (fetchSpy.mock.calls[0]?.[1] as RequestInit).body as FormData
    expect((sentFile.get('file') as File).name).toMatch(/^order-list-.+\.pdf$/)
    const [job] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId)).limit(1)
    const [northJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, northOrderId)).limit(1)
    const [futureJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, futureOrderId)).limit(1)
    const [order] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1)
    const [settings] = await db().select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenant)).limit(1)
    expect(job.status).toBe('pending')
    expect(job.lastAttemptAt).not.toBeNull()
    expect(northJob.status).toBe('pending')
    expect(futureJob.status).toBe('pending')
    expect(futureJob.lastAttemptAt).toBeNull()
    expect(order.status).toBe('pending')
    expect(settings.orderListLastSentDate).toBe('2099-01-01')

    const empty = await SELF.fetch(`https://test.local/api/dashboard/orders/order-list/send-now?regionId=${mainRegionId}`, { method: 'POST', headers: { cookie } })
    expect(empty.status).toBe(409)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    fetchSpy.mockRestore()
    if (previousKey === undefined) delete (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY?: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY
    else (env as unknown as { WHATSAPP_SETTINGS_ENCRYPTION_KEY: string }).WHATSAPP_SETTINGS_ENCRYPTION_KEY = previousKey
  })

  it('downloads the pending order summary without consuming its notifications', async () => {
    const user = await createUser('download-digest-admin@example.com')
    const tenant = await createTenant('Download Digest Store', 'download-digest-store', user)
    const product = await createProduct(tenant, { priceSen: 1250 })
    const created = await postPublicOrder('download-digest-store', {
      idempotencyKey: 'download-digest-order',
      customer: { name: 'Don', phone: '0169999999' },
      items: [{ productId: product, quantity: 2 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('download-digest-admin@example.com')
    const before = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))

    const response = await SELF.fetch(`https://test.local/api/dashboard/orders/order-list/pdf?regionId=region_default_${tenant}`, {
      headers: { cookie },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(new TextDecoder().decode((await response.arrayBuffer()).slice(0, 5))).toBe('%PDF-')
    expect(await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))).toEqual(before)

    const invalidPeriod = await SELF.fetch('https://test.local/api/dashboard/orders/order-list/pdf?period=breakfast', { headers: { cookie } })
    expect(invalidPeriod.status).toBe(400)
    await expect(invalidPeriod.json()).resolves.toEqual({ error: 'invalid_period' })
  })

  it('limits the dispatch PDF to items prepared on its Malaysia date, including already notified orders', async () => {
    const tenant = await createTenant('Date Dispatch Store', 'date-dispatch-store')
    const customerId = await createCustomer(tenant, 'Date Customer')
    const regionId = `region_default_${tenant}`
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const todayOrderId = newId('order')
    const futureOrderId = newId('order')
    const anotherFutureOrderId = newId('order')
    const mixedOrderId = newId('order')
    await db().insert(orders).values([
      { id: todayOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'DATE-TODAY', totalSen: 1000, idempotencyKey: newId('idem') },
      { id: futureOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'DATE-FUTURE', totalSen: 1000, idempotencyKey: newId('idem') },
      { id: anotherFutureOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'DATE-FUTURE-2', totalSen: 1000, idempotencyKey: newId('idem') },
      { id: mixedOrderId, tenantId: tenant, branchId: branch.id, customerId, orderNumber: 'DATE-MIXED', totalSen: 2000, idempotencyKey: newId('idem') },
    ])
    await db().insert(orderItems).values([
      { id: newId('item'), tenantId: tenant, orderId: todayOrderId, productNameSnapshot: 'Today lunch', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2026-12-28', preparationPeriodSnapshot: 'lunch' },
      { id: newId('item'), tenantId: tenant, orderId: futureOrderId, productNameSnapshot: 'Future', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2027-01-04' },
      { id: newId('item'), tenantId: tenant, orderId: anotherFutureOrderId, productNameSnapshot: 'Another future', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2027-01-04' },
      { id: newId('item'), tenantId: tenant, orderId: mixedOrderId, productNameSnapshot: 'Today lunch in mixed', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2026-12-28', preparationPeriodSnapshot: 'lunch' },
      { id: newId('item'), tenantId: tenant, orderId: mixedOrderId, productNameSnapshot: 'Today dinner in mixed', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2026-12-28', preparationPeriodSnapshot: 'dinner' },
      { id: newId('item'), tenantId: tenant, orderId: mixedOrderId, productNameSnapshot: 'Future in mixed', unitPriceSenSnapshot: 1000, quantity: 1, preparationDateSnapshot: '2027-01-04' },
    ])
    await db().insert(notificationJobs).values([
      { id: newId('job'), tenantId: tenant, orderId: todayOrderId, idempotencyKey: newId('notify'), status: 'sent' },
      { id: newId('job'), tenantId: tenant, orderId: futureOrderId, idempotencyKey: newId('notify') },
      { id: newId('job'), tenantId: tenant, orderId: anotherFutureOrderId, idempotencyKey: newId('notify') },
      { id: newId('job'), tenantId: tenant, orderId: mixedOrderId, idempotencyKey: newId('notify') },
    ])

    const result = await renderPendingOrderList(env as unknown as Env, tenant, regionId, new Date('2026-12-28T04:00:00Z'))
    expect(result).toMatchObject({ orderCount: 2, filename: 'order-list-2026-12-28.pdf' })
    expect(result?.pdf).toBeTruthy()
    const lunch = await renderPendingOrderList(env as unknown as Env, tenant, regionId, new Date('2026-12-28T04:00:00Z'), 'lunch')
    expect(lunch).toMatchObject({ orderCount: 2, filename: 'order-list-2026-12-28-lunch.pdf' })
    const dinner = await renderPendingOrderList(env as unknown as Env, tenant, regionId, new Date('2026-12-28T04:00:00Z'), 'dinner')
    expect(dinner).toMatchObject({ orderCount: 1, filename: 'order-list-2026-12-28-dinner.pdf' })
    const future = await renderPendingOrderList(env as unknown as Env, tenant, regionId, new Date('2027-01-04T04:00:00Z'))
    expect(future).toMatchObject({ orderCount: 3, filename: 'order-list-2027-01-04.pdf' })
  })

  it('reports missing WhatsApp configuration when an admin manually sends the order list', async () => {
    const tenant = await createTenant('Unconfigured Digest Store', 'unconfigured-digest-store')
    const product = await createProduct(tenant, { priceSen: 900 })
    await postPublicOrder('unconfigured-digest-store', {
      idempotencyKey: 'unconfigured-digest-order',
      customer: { name: 'Uma', phone: '0168888888' },
      items: [{ productId: product, quantity: 1 }],
    })
    const user = await createUser('unconfigured-digest-admin@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('unconfigured-digest-admin@example.com')
    const previousToken = (env as unknown as { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN
    const previousChatId = (env as unknown as { TELEGRAM_CHAT_ID?: string }).TELEGRAM_CHAT_ID
    delete (env as unknown as { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN
    delete (env as unknown as { TELEGRAM_CHAT_ID?: string }).TELEGRAM_CHAT_ID

    const response = await SELF.fetch('https://test.local/api/dashboard/orders/order-list/send-now', { method: 'POST', headers: { cookie } })
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ error: 'whatsapp_not_configured' })

    if (previousToken === undefined) delete (env as unknown as { TELEGRAM_BOT_TOKEN?: string }).TELEGRAM_BOT_TOKEN
    else (env as unknown as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = previousToken
    if (previousChatId === undefined) delete (env as unknown as { TELEGRAM_CHAT_ID?: string }).TELEGRAM_CHAT_ID
    else (env as unknown as { TELEGRAM_CHAT_ID: string }).TELEGRAM_CHAT_ID = previousChatId
  })

  it('records unconfigured WhatsApp jobs without using legacy Worker credentials', async () => {
    const tenant = await createTenant('Unconfigured Scheduled Store', 'unconfigured-scheduled-store')
    const product = await createProduct(tenant, { priceSen: 500 })
    const created = await postPublicOrder('unconfigured-scheduled-store', {
      idempotencyKey: 'unconfigured-scheduled-order',
      customer: { name: 'Sue', phone: '0169999999' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()
    const futureCreated = await postPublicOrder('unconfigured-scheduled-store', {
      idempotencyKey: 'unconfigured-scheduled-future-order',
      customer: { name: 'Flo', phone: '0169999998' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId: futureOrderId } = await futureCreated.json<{ orderId: string }>()
    await db().update(orderItems).set({ preparationDateSnapshot: '2099-01-01' }).where(eq(orderItems.orderId, futureOrderId))
    await db().insert(tenantSettings).values({ tenantId: tenant, orderListSendTime: '00:00' })
    const testEnv = env as unknown as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string }
    const previousToken = testEnv.TELEGRAM_BOT_TOKEN
    const previousChatId = testEnv.TELEGRAM_CHAT_ID
    testEnv.TELEGRAM_BOT_TOKEN = 'legacy-global-token'
    testEnv.TELEGRAM_CHAT_ID = 'legacy-global-chat'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 'media-id', messages: [{ id: 'message-id' }] }), { status: 200 }))

    try {
      await processDueNotifications(env as unknown as Env, 1000)
      const [job] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId)).limit(1)
      const [futureJob] = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, futureOrderId)).limit(1)
      expect(job.status).toBe('pending')
      expect(job.errorCategory).toBe('whatsapp_not_configured')
      expect(futureJob.errorCategory).toBeNull()
      expect(fetchSpy.mock.calls.every(([, init]) => !JSON.stringify(init?.headers).includes('legacy-global-token'))).toBe(true)
    } finally {
      fetchSpy.mockRestore()
      if (previousToken === undefined) delete testEnv.TELEGRAM_BOT_TOKEN
      else testEnv.TELEGRAM_BOT_TOKEN = previousToken
      if (previousChatId === undefined) delete testEnv.TELEGRAM_CHAT_ID
      else testEnv.TELEGRAM_CHAT_ID = previousChatId
    }
  })

  it('exposes the notification error category in the order list', async () => {
    const tenant = await createTenant('Dashboard Notification Error', 'dashboard-notification-error')
    const product = await createProduct(tenant, { priceSen: 500 })
    const created = await postPublicOrder('dashboard-notification-error', {
      idempotencyKey: 'dashboard-notification-error-order',
      customer: { name: 'Nat', phone: '0161111111' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()
    await db().update(notificationJobs).set({ errorCategory: 'whatsapp_not_configured' }).where(eq(notificationJobs.orderId, orderId))

    const user = await createUser('dashboard-notification-error@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('dashboard-notification-error@example.com')
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const response = await SELF.fetch(`https://test.local/api/dashboard/orders?branchId=${branch.id}`, { headers: { cookie } })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      orders: [expect.objectContaining({ notificationStatus: 'pending', notificationError: 'whatsapp_not_configured' })],
    })
  })
})
