import { describe, it, expect } from 'vitest'
import { eq } from 'drizzle-orm'
import { orders, orderItems, notificationJobs, products } from '../src/db/schema'
import { scoped } from '../src/repositories/scoped'
import { db, createTenant, createProduct, postPublicOrder } from './helpers'

describe('public order creation', () => {
  it('returns saved confirmation details on retry even after catalog prices change', async () => {
    const tenant = await createTenant('Summary Store', 'order-summary-retry')
    const productId = await createProduct(tenant, { name: 'Lunch box', priceSen: 850 })
    const payload = { idempotencyKey: 'summary-retry', customer: { name: 'LXM', phone: '+60 (12) 345-6789' }, items: [{ productId, quantity: 2 }] }
    const first = await postPublicOrder('order-summary-retry', payload)
    expect(first.status).toBe(201)
    const body = await first.json<any>()
    expect(body.summary).toMatchObject({ customer: { name: 'LXM', phone: '+60123456789' }, items: [{ name: 'Lunch box', quantity: 2, basePriceSen: 850, unitPriceSen: 850 }] })
    expect(body.summary.items[0].serviceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await db().update(products).set({ name: 'New name', priceSen: 1500 }).where(eq(products.id, productId))
    const second = await postPublicOrder('order-summary-retry', payload)
    const retried = await second.json<any>()
    expect(retried.totalSen).toBe(1700)
    expect(retried.summary.items).toEqual(body.summary.items)
  })

  it('rejects alphabetic phone numbers and blank customer names', async () => {
    const tenant = await createTenant('Contacts', 'order-invalid-contact')
    const productId = await createProduct(tenant)
    for (const customer of [{ name: 'A', phone: 'abcdefg123' }, { name: '   ', phone: '0123456789' }]) {
      expect((await postPublicOrder('order-invalid-contact', { idempotencyKey: 'invalid-contact', customer, items: [{ productId, quantity: 1 }] })).status).toBe(400)
    }
  })

  it('computes totalSen from server-side product prices, ignoring any client-submitted price', async () => {
    const tenant = await createTenant('NE', 'order-test-1')
    const productId = await createProduct(tenant, { name: 'Widget', priceSen: 1500 })

    const res = await postPublicOrder('order-test-1', {
      idempotencyKey: 'order-1',
      customer: { name: 'Alice', phone: '0111111111' },
      // A client-submitted price field, if present, must be ignored entirely.
      items: [{ productId, quantity: 3, price: 1 }],
    })

    expect(res.status).toBe(201)
    const body = await res.json<{ totalSen: number }>()
    expect(body.totalSen).toBe(4500)
  })

  it('resubmitting the same idempotencyKey returns the same order and creates no duplicate', async () => {
    const tenant = await createTenant('NE', 'order-test-2')
    const productId = await createProduct(tenant, { priceSen: 1000 })

    const payload = {
      idempotencyKey: 'order-2-idem',
      customer: { name: 'Bob', phone: '0122222222' },
      items: [{ productId, quantity: 1 }],
    }

    const first = await postPublicOrder('order-test-2', payload)
    const firstBody = await first.json<{ orderId: string }>()

    const second = await postPublicOrder('order-test-2', payload)
    const secondBody = await second.json<{ orderId: string }>()

    expect(secondBody.orderId).toBe(firstBody.orderId)

    const rows = await db()
      .select()
      .from(orders)
      .where(scoped(orders, tenant, eq(orders.idempotencyKey, 'order-2-idem')))
    expect(rows).toHaveLength(1)
  })

  it('creates order_items and a pending notification_job atomically with the order', async () => {
    const tenant = await createTenant('NE', 'order-test-7')
    const productId = await createProduct(tenant, { name: 'Gadget', priceSen: 2000 })

    const res = await postPublicOrder('order-test-7', {
      idempotencyKey: 'order-7',
      customer: { name: 'Frank', phone: '0177777777' },
      items: [{ productId, quantity: 2 }],
    })
    const body = await res.json<{ orderId: string }>()

    const items = await db().select().from(orderItems).where(scoped(orderItems, tenant, eq(orderItems.orderId, body.orderId)))
    expect(items).toHaveLength(1)
    expect(items[0].productNameSnapshot).toBe('Gadget')
    expect(items[0].unitPriceSenSnapshot).toBe(2000)
    expect(items[0].quantity).toBe(2)

    const jobs = await db().select().from(notificationJobs).where(scoped(notificationJobs, tenant, eq(notificationJobs.orderId, body.orderId)))
    expect(jobs).toHaveLength(1)
    expect(jobs[0].status).toBe('pending')
  })

  it('stores a customer remark with the order', async () => {
    const tenant = await createTenant('NE', 'order-test-remark')
    const productId = await createProduct(tenant, { priceSen: 1200 })

    const res = await postPublicOrder('order-test-remark', {
      idempotencyKey: 'order-remark-1',
      customer: { name: 'Remark Customer', phone: '0178888888' },
      remark: 'Please leave at the front desk',
      items: [{ productId, quantity: 1 }],
    })

    expect(res.status).toBe(201)
    const body = await res.json<{ orderId: string }>()
    const [order] = await db().select().from(orders).where(eq(orders.id, body.orderId)).limit(1)
    expect(order.remark).toBe('Please leave at the front desk')
  })

  it('validates menu add-ons, adds their prices, and stores a snapshot', async () => {
    const tenant = await createTenant('NE', 'order-test-addons')
    const productId = await createProduct(tenant, { name: 'Rice noodles', priceSen: 800 })
    await db().update(products).set({
      addonConfig: {
        groups: [{
          id: 'toppings',
          name: 'Toppings',
          required: false,
          minSelections: 0,
          maxSelections: 3,
          options: [{ id: 'egg', name: 'Egg', priceSen: 200, isAvailable: true }],
        }],
      },
    }).where(eq(products.id, productId))

    const res = await postPublicOrder('order-test-addons', {
      idempotencyKey: 'order-addons-1',
      customer: { name: 'Addon Customer', phone: '0179999999' },
      items: [{ productId, quantity: 2, options: { toppings: { egg: 2 } } }],
    })

    expect(res.status).toBe(201)
    const body = await res.json<{ orderId: string; totalSen: number }>()
    expect(body.totalSen).toBe(2400)
    const [item] = await db().select().from(orderItems).where(eq(orderItems.orderId, body.orderId)).limit(1)
    expect(item.unitPriceSenSnapshot).toBe(1200)
    expect(item.optionsSnapshot).toEqual([{
      groupId: 'toppings',
      groupName: 'Toppings',
      options: [{ optionId: 'egg', optionName: 'Egg', quantity: 2, unitPriceSen: 200 }],
    }])
  })

  it('rejects add-on quantities outside the seller-defined group limit', async () => {
    const tenant = await createTenant('NE', 'order-test-addons-invalid')
    const productId = await createProduct(tenant)
    await db().update(products).set({
      addonConfig: {
        groups: [{
          id: 'sauce',
          name: 'Sauce',
          required: true,
          minSelections: 1,
          maxSelections: 1,
          options: [{ id: 'chili', name: 'Chili', priceSen: 0, isAvailable: true }],
        }],
      },
    }).where(eq(products.id, productId))

    const res = await postPublicOrder('order-test-addons-invalid', {
      idempotencyKey: 'order-addons-invalid-1',
      customer: { name: 'Invalid Addon Customer', phone: '0178888888' },
      items: [{ productId, quantity: 1, options: { sauce: {} } }],
    })

    expect(res.status).toBe(400)
  })

  it('keeps different add-on combinations for the same menu item on separate order lines', async () => {
    const tenant = await createTenant('NE', 'order-test-addon-combos')
    const productId = await createProduct(tenant, { name: 'Rice noodles', priceSen: 800 })
    await db().update(products).set({
      addonConfig: {
        groups: [{
          id: 'toppings',
          name: 'Toppings',
          required: false,
          minSelections: 0,
          maxSelections: 2,
          options: [
            { id: 'egg', name: 'Egg', priceSen: 200, isAvailable: true },
            { id: 'tofu', name: 'Tofu', priceSen: 100, isAvailable: true },
          ],
        }],
      },
    }).where(eq(products.id, productId))

    const res = await postPublicOrder('order-test-addon-combos', {
      idempotencyKey: 'order-addon-combos-1',
      customer: { name: 'Combo Customer', phone: '0177777778' },
      items: [
        { productId, quantity: 1, options: { toppings: { egg: 1 } } },
        { productId, quantity: 1, options: { toppings: { tofu: 1 } } },
      ],
    })

    expect(res.status).toBe(201)
    const body = await res.json<{ orderId: string; totalSen: number }>()
    expect(body.totalSen).toBe(1900)
    const items = await db().select().from(orderItems).where(eq(orderItems.orderId, body.orderId))
    expect(items.map((item) => item.unitPriceSenSnapshot).sort((left, right) => left - right)).toEqual([900, 1000])
    expect(items.map((item) => item.optionsSnapshot?.[0]?.options[0]?.optionName).sort()).toEqual(['Egg', 'Tofu'])
  })

  it('rejects an order referencing an unavailable product', async () => {
    const tenant = await createTenant('NE', 'order-test-3')
    const productId = await createProduct(tenant, { isAvailable: false })

    const res = await postPublicOrder('order-test-3', {
      idempotencyKey: 'order-3',
      customer: { name: 'Carl', phone: '0133333333' },
      items: [{ productId, quantity: 1 }],
    })

    expect(res.status).toBe(400)
  })

  it('rejects an order referencing a private (non-public) product', async () => {
    const tenant = await createTenant('NE', 'order-test-4')
    const productId = await createProduct(tenant, { isPublic: false })

    const res = await postPublicOrder('order-test-4', {
      idempotencyKey: 'order-4',
      customer: { name: 'Dana', phone: '0144444444' },
      items: [{ productId, quantity: 1 }],
    })

    expect(res.status).toBe(400)
  })

  it('rejects an empty items array', async () => {
    await createTenant('NE', 'order-test-5')

    const res = await postPublicOrder('order-test-5', {
      idempotencyKey: 'order-5',
      customer: { name: 'Eve', phone: '0155555555' },
      items: [],
    })

    expect(res.status).toBe(400)
  })

  it('rejects invalid input (missing customer)', async () => {
    await createTenant('NE', 'order-test-6')

    const res = await postPublicOrder('order-test-6', {
      idempotencyKey: 'order-6',
      items: [{ productId: 'whatever', quantity: 1 }],
    })

    expect(res.status).toBe(400)
  })
})
