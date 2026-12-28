import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { auditLogs, branches, orders, regions, tenantSettings } from '../src/db/schema'
import { isUploadFile } from '../src/services/uploads'
import { cleanupReceipts, isReceiptCleanupDue } from '../src/services/receipt-retention'
import type { Env } from '../src/types'
import { db, createProduct, createTenant, createUser, addMembership, loginAndGetCookie, postPublicOrder, SELF, env } from './helpers'

describe('payment QR and receipt uploads', () => {
  it('runs receipt cleanup only after 03:00 Malaysia time', () => {
    expect(isReceiptCleanupDue(new Date('2026-12-13T18:59:00.000Z'))).toBe(false)
    expect(isReceiptCleanupDue(new Date('2026-12-13T19:00:00.000Z'))).toBe(true)
  })

  it('defaults receipt retention to 90 days and tracks cleanup state per order', async () => {
    const tenant = await createTenant('Receipt Retention Defaults', 'receipt-retention-defaults')
    await db().insert(tenantSettings).values({ tenantId: tenant })
    const product = await createProduct(tenant)
    const [location] = await db().select().from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const created = await postPublicOrder(`receipt-retention-defaults/${location.slug}`, {
      idempotencyKey: 'receipt-retention-default-order',
      customer: { name: 'Retention Customer', phone: '0187777777' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()

    const [settings] = await db().select().from(tenantSettings).where(eq(tenantSettings.tenantId, tenant))
    const [order] = await db().select().from(orders).where(eq(orders.id, orderId))

    expect(settings.receiptRetentionDays).toBe(90)
    expect(order.paymentReceiptCleanupStatus).toBe('active')
    expect(order.paymentReceiptDeletedAt).toBeNull()
  })

  it('shares one region payment QR across stores and ignores old branch-specific codes', async () => {
    const tenant = await createTenant('QR Store', 'payment-qr-store')
    const regionId = `region_default_${tenant}`
    const [branch] = await db().insert(branches).values({ id: 'branch-payment-qr', tenantId: tenant, regionId, name: 'Main', slug: 'main', isDefault: true, paymentQrKey: 'private/old-store-qr.png' }).returning()
    await env.DOCS_BUCKET.put('private/old-store-qr.png', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } })
    const [second] = await db().insert(branches).values({ id: 'branch-payment-qr-second', tenantId: tenant, regionId, name: 'Second', slug: 'second' }).returning()
    const user = await createUser('payment-qr-admin@example.com')
    await addMembership(user, tenant, 'admin')
    const cookie = await loginAndGetCookie('payment-qr-admin@example.com')
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'qr.png')

    const upload = await SELF.fetch(`https://test.local/api/dashboard/regions/${regionId}/payment-qr`, { method: 'POST', headers: { cookie }, body: form })
    expect(upload.status).toBe(200)
    const [saved] = await db().select().from(regions).where(eq(regions.id, regionId)).limit(1)
    expect(saved.paymentQrKey).toContain(`regions/${regionId}/payment-qr`)

    for (const store of [branch, second]) {
      const publicInfo = await SELF.fetch(`https://test.local/api/public/payment-qr-store/main/${store.slug}`)
      expect(publicInfo.status).toBe(200)
      const body = await publicInfo.json<{ paymentQrUrl: string | null }>()
      expect(body.paymentQrUrl).toMatch(new RegExp(`^/api/public/payment-qr-store/main/${store.slug}/payment-qr\\?v=`))
      const image = await SELF.fetch(`https://test.local${body.paymentQrUrl}`)
      expect(image.status).toBe(200)
      expect(image.headers.get('content-type')).toBe('image/png')
      expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]))
    }

    const replacement = new FormData()
    replacement.append('file', new Blob([new Uint8Array([137, 80, 78, 71, 1])], { type: 'image/png' }), 'qr.png')
    const replaceUpload = await SELF.fetch(`https://test.local/api/dashboard/regions/${regionId}/payment-qr`, { method: 'POST', headers: { cookie }, body: replacement })
    expect(replaceUpload.status).toBe(200)

    const replacementInfo = await SELF.fetch('https://test.local/api/public/payment-qr-store/main/main')
    const replacementBody = await replacementInfo.json<{ paymentQrUrl: string | null }>()
    expect(replacementBody.paymentQrUrl).toContain('/payment-qr?v=')
    const replacementImage = await SELF.fetch(`https://test.local${replacementBody.paymentQrUrl}`)
    expect(new Uint8Array(await replacementImage.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71, 1]))

    const removed = await SELF.fetch(`https://test.local/api/dashboard/regions/${regionId}/payment-qr`, { method: 'DELETE', headers: { cookie } })
    expect(removed.status).toBe(200)
    for (const store of [branch, second]) {
      const response = await SELF.fetch(`https://test.local/api/public/payment-qr-store/main/${store.slug}`)
      expect((await response.json<{ paymentQrUrl: string | null }>()).paymentQrUrl).toBeNull()
    }
  })

  it('accepts a receipt upload, stores metadata, and allows dashboard download without a new notification job', async () => {
    const tenant = await createTenant('Receipt Store', 'receipt-store')
    const product = await createProduct(tenant, { priceSen: 1200 })
    const [location] = await db().select().from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const orderResponse = await postPublicOrder(`receipt-store/${location.slug}`, {
      idempotencyKey: 'receipt-order-1',
      customer: { name: 'Receipt Customer', phone: '0188888888' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await orderResponse.json<{ orderId: string }>()
    await db().update(orders).set({
      paymentReceiptCleanupStatus: 'deleted',
      paymentReceiptDeletedAt: new Date('2026-01-01T00:00:00Z'),
    }).where(eq(orders.id, orderId))
    const form = new FormData()
    form.append('file', new Blob(['%PDF-1.4 receipt'], { type: 'application/pdf' }), 'receipt.pdf')

    const upload = await SELF.fetch(`https://test.local/api/public/receipt-store/main/${location.slug}/orders/${orderId}/payment-receipt`, { method: 'POST', body: form })
    expect(upload.status).toBe(200)
    const [saved] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1)
    expect(saved.paymentReceiptKey).toContain(`orders/${orderId}/payment-receipt`)
    expect(saved.paymentReceiptContentType).toBe('application/pdf')
    expect(saved.paymentReceiptUploadedAt).toBeInstanceOf(Date)
    expect(saved.paymentReceiptCleanupStatus).toBe('active')
    expect(saved.paymentReceiptDeletedAt).toBeNull()

    const user = await createUser('receipt-dashboard@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('receipt-dashboard@example.com')
    const preview = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/payment-receipt?branchId=${location.id}`, { headers: { cookie } })
    expect(preview.status).toBe(200)
    expect(preview.headers.get('content-type')).toBe('application/pdf')
    expect(preview.headers.get('content-disposition')).toBe('inline')
    expect(new TextDecoder().decode(await preview.arrayBuffer())).toBe('%PDF-1.4 receipt')

    const download = await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/payment-receipt?branchId=${location.id}&download=1`, { headers: { cookie } })
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toMatch(/^attachment; filename="payment-receipt-.+\.pdf"$/)

    const remove = await SELF.fetch(`https://test.local/api/public/receipt-store/main/${location.slug}/orders/${orderId}/payment-receipt`, { method: 'DELETE' })
    expect(remove.status).toBe(200)
    await expect(remove.json()).resolves.toEqual({ orderId, deleted: true })

    const [removed] = await db().select().from(orders).where(eq(orders.id, orderId)).limit(1)
    expect(removed.paymentReceiptKey).toBeNull()
    expect(removed.paymentReceiptContentType).toBeNull()
    expect(removed.paymentReceiptUploadedAt).toBeNull()
    expect((await SELF.fetch(`https://test.local/api/dashboard/orders/${orderId}/payment-receipt?branchId=${location.id}`, { headers: { cookie } })).status).toBe(404)
  })

  it('rejects unsupported receipt files and files larger than 5 MB', async () => {
    const tenant = await createTenant('Receipt Validation', 'receipt-validation')
    const product = await createProduct(tenant)
    const [location] = await db().select().from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const orderResponse = await postPublicOrder(`receipt-validation/${location.slug}`, {
      idempotencyKey: 'receipt-validation-order',
      customer: { name: 'Validation Customer', phone: '0189999999' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await orderResponse.json<{ orderId: string }>()
    const invalid = new FormData()
    invalid.append('file', new Blob(['not allowed'], { type: 'text/plain' }), 'receipt.txt')
    expect((await SELF.fetch(`https://test.local/api/public/receipt-validation/main/${location.slug}/orders/${orderId}/payment-receipt`, { method: 'POST', body: invalid })).status).toBe(400)
    const oversized = new FormData()
    oversized.append('file', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'large.png')
    expect((await SELF.fetch(`https://test.local/api/public/receipt-validation/main/${location.slug}/orders/${orderId}/payment-receipt`, { method: 'POST', body: oversized })).status).toBe(413)
  })

  it('deletes a completed receipt after retention while preserving the order and auditing cleanup', async () => {
    const tenant = await createTenant('Receipt Cleanup', 'receipt-cleanup')
    await db().insert(tenantSettings).values({ tenantId: tenant, receiptRetentionDays: 90 })
    const product = await createProduct(tenant)
    const [location] = await db().select().from(branches).where(eq(branches.tenantId, tenant)).limit(1)
    const created = await postPublicOrder(`receipt-cleanup/${location.slug}`, {
      idempotencyKey: 'receipt-cleanup-order',
      customer: { name: 'Cleanup Customer', phone: '0176666666' },
      items: [{ productId: product, quantity: 1 }],
    })
    const { orderId } = await created.json<{ orderId: string }>()
    const receiptKey = `private/${tenant}/orders/${orderId}/payment-receipt.pdf`
    const uploadedAt = new Date('2026-08-01T00:00:00.000Z')
    await env.DOCS_BUCKET.put(receiptKey, 'old receipt')
    await db().update(orders).set({
      status: 'completed',
      paymentReceiptKey: receiptKey,
      paymentReceiptContentType: 'application/pdf',
      paymentReceiptUploadedAt: uploadedAt,
    }).where(eq(orders.id, orderId))
    const user = await createUser('receipt-cleanup-dashboard@example.com')
    await addMembership(user, tenant, 'staff')
    const cookie = await loginAndGetCookie('receipt-cleanup-dashboard@example.com')
    const now = new Date('2026-12-14T00:00:00.000Z')

    await expect(cleanupReceipts(env as unknown as Env, now)).resolves.toEqual({ deleted: 1, failed: 0 })

    expect(await env.DOCS_BUCKET.get(receiptKey)).toBeNull()
    const [order] = await db().select().from(orders).where(eq(orders.id, orderId))
    expect(order).toMatchObject({
      status: 'completed',
      paymentReceiptKey: null,
      paymentReceiptContentType: null,
      paymentReceiptUploadedAt: uploadedAt,
      paymentReceiptCleanupStatus: 'deleted',
      paymentReceiptDeletedAt: now,
    })
    expect(await db().select().from(auditLogs).where(eq(auditLogs.targetId, orderId))).toEqual([
      expect.objectContaining({ action: 'payment_receipt.retention_deleted', targetType: 'order' }),
    ])
    const listed = await SELF.fetch(`https://test.local/api/dashboard/orders?branchId=${location.id}`, { headers: { cookie } })
    expect(listed.status).toBe(200)
    await expect(listed.json()).resolves.toMatchObject({
      orders: [expect.objectContaining({
        id: orderId,
        hasPaymentReceipt: false,
        paymentReceiptCleanupStatus: 'deleted',
        paymentReceiptDeletedAt: now.toISOString(),
      })],
    })
  })

  it('keeps pending, recent, indefinite, and QR receipt files', async () => {
    const pendingTenant = await createTenant('Pending Receipt', 'pending-receipt')
    const recentTenant = await createTenant('Recent Receipt', 'recent-receipt')
    const keepTenant = await createTenant('Keep Receipt', 'keep-receipt')
    await db().insert(tenantSettings).values([
      { tenantId: pendingTenant, receiptRetentionDays: 90 },
      { tenantId: recentTenant, receiptRetentionDays: 90 },
      { tenantId: keepTenant, receiptRetentionDays: 0 },
    ])
    const fixtures = [
      { tenant: pendingTenant, slug: 'pending-receipt', status: 'pending' as const, uploadedAt: new Date('2026-01-01T00:00:00Z'), key: 'pending-receipt.pdf' },
      { tenant: recentTenant, slug: 'recent-receipt', status: 'cancelled' as const, uploadedAt: new Date('2026-12-01T00:00:00Z'), key: 'recent-receipt.pdf' },
      { tenant: keepTenant, slug: 'keep-receipt', status: 'completed' as const, uploadedAt: new Date('2026-01-01T00:00:00Z'), key: 'keep-receipt.pdf' },
    ]
    const keys: string[] = []
    for (const fixture of fixtures) {
      const product = await createProduct(fixture.tenant)
      const [location] = await db().select().from(branches).where(eq(branches.tenantId, fixture.tenant)).limit(1)
      const created = await postPublicOrder(`${fixture.slug}/${location.slug}`, {
        idempotencyKey: `${fixture.slug}-order`,
        customer: { name: 'Retention Customer', phone: `01${fixture.tenant.slice(-8)}` },
        items: [{ productId: product, quantity: 1 }],
      })
      const { orderId } = await created.json<{ orderId: string }>()
      const key = `private/${fixture.tenant}/orders/${orderId}/${fixture.key}`
      keys.push(key)
      await env.DOCS_BUCKET.put(key, 'receipt')
      await db().update(orders).set({
        status: fixture.status,
        paymentReceiptKey: key,
        paymentReceiptContentType: 'application/pdf',
        paymentReceiptUploadedAt: fixture.uploadedAt,
      }).where(eq(orders.id, orderId))
    }
    const qrKey = 'private/admin/payment-qr.png'
    await env.DOCS_BUCKET.put(qrKey, 'qr')

    await cleanupReceipts(env as unknown as Env, new Date('2026-12-14T00:00:00Z'))

    for (const key of keys) expect(await env.DOCS_BUCKET.get(key)).not.toBeNull()
    expect(await env.DOCS_BUCKET.get(qrKey)).not.toBeNull()
  })

  it('recognizes File-compatible objects from another realm', () => {
    const foreignRealmFile = { type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(0) }
    expect(isUploadFile(foreignRealmFile)).toBe(true)
  })
})
