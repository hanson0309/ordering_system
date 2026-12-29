import { describe, it, expect } from 'vitest'
import { eq } from 'drizzle-orm'
import { branches, customers, orders, orderItems, notificationJobs, products } from '../src/db/schema'
import { scoped } from '../src/repositories/scoped'
import { getMalaysiaDate } from '../src/services/scheduled-meals'
import { db, createCustomer, createOrder, createTenant, createProduct, postPublicOrder, SELF, env } from './helpers'

describe('public order creation', () => {
  it('requires a valid receipt before creating an order or notification', async () => {
    const tenant = await createTenant('Receipt Required', 'receipt-required')
    const productId = await createProduct(tenant)
    await db().update(branches).set({ deliveryPeriod: 'lunch' }).where(eq(branches.tenantId, tenant))
    const input = { idempotencyKey: 'missing-receipt', customer: { name: 'Ali', phone: '0123456789' }, items: [{ productId, quantity: 1 }] }
    const url = 'https://test.local/api/public/receipt-required/main/default/orders'
    const withoutFile = new FormData()
    withoutFile.append('order', JSON.stringify(input))
    const missing = await SELF.fetch(url, { method: 'POST', body: withoutFile })
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toEqual({ error: 'payment_receipt_required' })
    const oldClient = await SELF.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
    expect(oldClient.status).toBe(400)
    const invalid = await postPublicOrder('receipt-required', input, new Blob(['bad'], { type: 'text/plain' }))
    expect(invalid.status).toBe(400)
    expect(await db().select().from(orders).where(scoped(orders, tenant))).toEqual([])
    expect(await db().select().from(notificationJobs).where(scoped(notificationJobs, tenant))).toEqual([])

    const created = await postPublicOrder('receipt-required', input)
    expect(created.status).toBe(201)
    const body = await created.json<{ orderId: string; storeName: string; items: { name: string; quantity: number; date: string; period: string | null }[] }>()
    expect(body.storeName).toBe('Default location')
    expect(body.items).toEqual([{ name: 'Test Product', quantity: 1, date: getMalaysiaDate(new Date()), period: 'lunch' }])
    const [saved] = await db().select().from(orders).where(eq(orders.id, body.orderId))
    expect(saved.paymentReceiptKey).toBeTruthy()
    expect(await env.DOCS_BUCKET.get(saved.paymentReceiptKey!)).not.toBeNull()
  })
  it('rejects empty names, more than three letters and non-English characters', async () => {
    const tenant = await createTenant('NE', 'order-name-invalid')
    const productId = await createProduct(tenant)
    for (const name of ['', 'Alex', 'A2', 'A B', 'A-B', '林', 'É']) {
      const res = await postPublicOrder('order-name-invalid', {
        idempotencyKey: `invalid-name-${name}`,
        customer: { name, phone: '0123456789' },
        items: [{ productId, quantity: 1 }],
      })
      expect(res.status, name).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_input' })
    }
  })

  it('accepts only Malaysian mobile numbers beginning with 011–019 and 10 or 11 digits', async () => {
    const tenant = await createTenant('Phone validation', 'order-phone-validation')
    const productId = await createProduct(tenant)

    for (const [index, phone] of [
      '0111234567',
      '01212345678',
      '0131234567',
      '01412345678',
      '0151234567',
      '01612345678',
      '0171234567',
      '01812345678',
      '0191234567',
    ].entries()) {
      const response = await postPublicOrder('order-phone-validation', {
        idempotencyKey: `valid-phone-${index}`,
        customer: { name: 'Ali', phone },
        items: [{ productId, quantity: 1 }],
      })
      expect(response.status, phone).toBe(201)
    }

    for (const [index, phone] of [
      '0101234567',
      '0201234567',
      '011123456',
      '011123456789',
      '011123456a',
      ' 0111234567',
    ].entries()) {
      const response = await postPublicOrder('order-phone-validation', {
        idempotencyKey: `invalid-phone-${index}`,
        customer: { name: 'Ali', phone },
        items: [{ productId, quantity: 1 }],
      })
      expect(response.status, phone).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'invalid_input' })
    }
  })

  it('keeps the name entered for each order even when a phone number is reused', async () => {
    const tenant = await createTenant('NE', 'order-name-returning')
    const productId = await createProduct(tenant)
    const previous = await createCustomer(tenant, 'Alex Tan')
    const previousOrder = await createOrder(tenant, previous, 'OLD-1')
    const expected: Record<string, string> = { [previousOrder]: 'Alex Tan' }
    for (const name of ['A', 'Li', 'Tan']) {
      const res = await postPublicOrder('order-name-returning', {
        idempotencyKey: `returning-${name}`,
        customer: { name, phone: '0123456789' },
        items: [{ productId, quantity: 1 }],
      })
      expect(res.status).toBe(201)
      const { orderId } = await res.json<{ orderId: string }>()
      expected[orderId] = name
    }
    const rows = await db().select({ id: orders.id, name: customers.name })
      .from(orders).innerJoin(customers, eq(orders.customerId, customers.id))
      .where(scoped(orders, tenant))
    expect(Object.fromEntries(rows.map(({ id, name }) => [id, name]))).toEqual(expected)
  })

  it('computes totalSen from server-side product prices, ignoring any client-submitted price', async () => {
    const tenant = await createTenant('NE', 'order-test-1')
    const productId = await createProduct(tenant, { name: 'Widget', priceSen: 1500 })

    const res = await postPublicOrder('order-test-1', {
      idempotencyKey: 'order-1',
      customer: { name: 'Ali', phone: '0111111111' },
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

  it('generates date-based sequential order numbers for new orders', async () => {
    const tenant = await createTenant('NE', 'order-number-format')
    const productId = await createProduct(tenant, { priceSen: 1000 })

    const first = await postPublicOrder('order-number-format', {
      idempotencyKey: 'order-number-format-1',
      customer: { name: 'Ali', phone: '0123000001' },
      items: [{ productId, quantity: 1 }],
    })
    const second = await postPublicOrder('order-number-format', {
      idempotencyKey: 'order-number-format-2',
      customer: { name: 'Bob', phone: '0123000002' },
      items: [{ productId, quantity: 1 }],
    })

    const firstNumber = (await first.json<{ orderNumber: string }>()).orderNumber
    const secondNumber = (await second.json<{ orderNumber: string }>()).orderNumber
    const datePrefix = `ORD-${getMalaysiaDate(new Date()).replaceAll('-', '')}-`
    expect(firstNumber).toBe(`${datePrefix}001`)
    expect(secondNumber).toBe(`${datePrefix}002`)
  })

  it('creates order_items and a pending notification_job atomically with the order', async () => {
    const tenant = await createTenant('NE', 'order-test-7')
    const productId = await createProduct(tenant, { name: 'Gadget', priceSen: 2000 })

    const res = await postPublicOrder('order-test-7', {
      idempotencyKey: 'order-7',
      customer: { name: 'Fay', phone: '0177777777' },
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

  it('ignores remarks sent by an older client', async () => {
    const tenant = await createTenant('NE', 'order-test-remark')
    const productId = await createProduct(tenant, { priceSen: 1200 })

    const res = await postPublicOrder('order-test-remark', {
      idempotencyKey: 'order-remark-1',
      customer: { name: 'Rem', phone: '0178888888' },
      remark: 'Please leave at the front desk',
      items: [{ productId, quantity: 1 }],
    })

    expect(res.status).toBe(201)
    const body = await res.json<{ orderId: string }>()
    const [order] = await db().select().from(orders).where(eq(orders.id, body.orderId)).limit(1)
    expect(order.remark).toBeNull()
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
      customer: { name: 'Ada', phone: '0179999999' },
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
      customer: { name: 'Ian', phone: '0178888888' },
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
      customer: { name: 'Cam', phone: '0177777778' },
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
      customer: { name: 'Cal', phone: '0133333333' },
      items: [{ productId, quantity: 1 }],
    })

    expect(res.status).toBe(400)
  })

  it('rejects an order referencing a private (non-public) product', async () => {
    const tenant = await createTenant('NE', 'order-test-4')
    const productId = await createProduct(tenant, { isPublic: false })

    const res = await postPublicOrder('order-test-4', {
      idempotencyKey: 'order-4',
      customer: { name: 'Dan', phone: '0144444444' },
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
