import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { branches, orders, products } from '../src/db/schema'
import { SELF, addMembership, createBranch, createRegion, createTenant, createUser, db, loginAndGetCookie } from './helpers'

describe('region menu', () => {
  it('lists stores once per region and shares its catalog while keeping orders store-scoped', async () => {
    const tenantId = await createTenant('Region Menu', 'region-menu')
    const regionId = `region_default_${tenantId}`
    const otherRegionId = await createRegion(tenantId, 'Other', 'other')
    const first = await createBranch(tenantId, 'K10', 'k10', false, regionId)
    const second = await createBranch(tenantId, 'K12', 'k12', false, regionId)
    await createBranch(tenantId, 'Other store', 'other-store', false, otherRegionId)
    const owner = await createUser('region-menu-owner@example.com')
    await addMembership(owner, tenantId, 'owner')
    const cookie = await loginAndGetCookie('region-menu-owner@example.com')
    const headers = { cookie, 'content-type': 'application/json' }

    const periodsUpdate = await SELF.fetch(`https://test.local/api/dashboard/branches/${first}/meal-periods`, {
      method: 'PATCH', headers, body: JSON.stringify({ availableMealPeriods: ['lunch'] }),
    })
    expect(periodsUpdate.status).toBe(200)
    const landingAfterPeriodUpdate = await SELF.fetch('https://test.local/api/public/region-menu/main')
    const periodBody = await landingAfterPeriodUpdate.json<{ stores: { slug: string; availableMealPeriods: string[] }[] }>()
    expect(periodBody.stores.find((store) => store.slug === 'k10')?.availableMealPeriods).toEqual(['lunch'])
    expect(periodBody.stores.find((store) => store.slug === 'k12')?.availableMealPeriods).toEqual(['lunch', 'dinner'])
    expect(await db().select({ availableMealPeriods: branches.availableMealPeriods }).from(branches).where(eq(branches.id, first))).toEqual([{ availableMealPeriods: '["lunch"]' }])

    const landing = await SELF.fetch('https://test.local/api/public/region-menu/main')
    expect(landing.status).toBe(200)
    const { stores } = await landing.json<{ stores: { slug: string }[] }>()
    expect(stores.map((store) => store.slug)).toContain('k10')
    expect(stores.map((store) => store.slug)).toContain('k12')
    expect(stores.map((store) => store.slug)).not.toContain('other-store')

    const category = await SELF.fetch(`https://test.local/api/dashboard/categories?regionId=${regionId}`, {
      method: 'POST', headers, body: JSON.stringify({ name: 'Meals' }),
    })
    expect(category.status).toBe(201)
    const { category: createdCategory } = await category.json<{ category: { id: string } }>()
    const created = await SELF.fetch(`https://test.local/api/dashboard/products?regionId=${regionId}`, {
      method: 'POST', headers, body: JSON.stringify({ name: 'Rice', priceSen: 1000, categoryId: createdCategory.id, kind: 'add_on' }),
    })
    expect(created.status).toBe(201)
    const { product } = await created.json<{ product: { id: string } }>()

    for (const slug of ['k10', 'k12']) {
      const result = await SELF.fetch(`https://test.local/api/public/region-menu/main/${slug}/products`)
      expect((await result.json<{ products: { id: string }[] }>()).products.map((item) => item.id)).toContain(product.id)
    }
    const updated = await SELF.fetch(`https://test.local/api/dashboard/products/${product.id}?regionId=${regionId}`, {
      method: 'PATCH', headers, body: JSON.stringify({ name: 'Updated rice' }),
    })
    expect(updated.status).toBe(200)
    for (const slug of ['k10', 'k12']) {
      const result = await SELF.fetch(`https://test.local/api/public/region-menu/main/${slug}/products`)
      expect((await result.json<{ products: { name: string }[] }>()).products.map((item) => item.name)).toContain('Updated rice')
    }
    const foreignMenu = await SELF.fetch('https://test.local/api/public/region-menu/other/other-store/products')
    expect((await foreignMenu.json<{ products: { id: string }[] }>()).products.map((item) => item.id)).not.toContain(product.id)

    const orderForm = new FormData()
    orderForm.append('order', JSON.stringify({ idempotencyKey: 'region-menu-order', customer: { name: 'Ben', phone: '0123456789' }, items: [{ productId: product.id, quantity: 1 }] }))
    orderForm.append('file', new Blob(['receipt'], { type: 'application/pdf' }), 'receipt.pdf')
    const order = await SELF.fetch('https://test.local/api/public/region-menu/main/k12/orders', { method: 'POST', body: orderForm })
    expect(order.status).toBe(201)
    const { orderId } = await order.json<{ orderId: string }>()
    expect(await db().select({ branchId: orders.branchId }).from(orders).where(eq(orders.id, orderId))).toEqual([{ branchId: second }])
    const wrongForm = new FormData()
    wrongForm.append('order', JSON.stringify({ idempotencyKey: 'wrong-region', customer: { name: 'Ben', phone: '0123456789' }, items: [{ productId: product.id, quantity: 1 }] }))
    wrongForm.append('file', new Blob(['receipt'], { type: 'application/pdf' }), 'receipt.pdf')
    expect((await SELF.fetch('https://test.local/api/public/region-menu/other/other-store/orders', { method: 'POST', body: wrongForm })).status).toBe(400)
    expect((await db().select({ regionId: products.regionId }).from(products).where(eq(products.id, product.id)))[0].regionId).toBe(regionId)
    const removeStore = await SELF.fetch(`https://test.local/api/dashboard/branches/${first}`, { method: 'DELETE', headers: { cookie } })
    expect(removeStore.status).toBe(200)
    const remainingMenu = await SELF.fetch('https://test.local/api/public/region-menu/main/k12/products')
    expect((await remainingMenu.json<{ products: { id: string }[] }>()).products.map((item) => item.id)).toContain(product.id)
  })

  it('rejects a foreign region id on dashboard catalog writes', async () => {
    const tenantId = await createTenant('Catalog Scope', 'catalog-scope')
    const foreignId = await createTenant('Other Catalog', 'other-catalog')
    const owner = await createUser('catalog-scope-owner@example.com')
    await addMembership(owner, tenantId, 'owner')
    const cookie = await loginAndGetCookie('catalog-scope-owner@example.com')
    const response = await SELF.fetch(`https://test.local/api/dashboard/products?regionId=region_default_${foreignId}`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'No', priceSen: 100, kind: 'add_on' }),
    })
    expect(response.status).toBe(404)
  })
})
