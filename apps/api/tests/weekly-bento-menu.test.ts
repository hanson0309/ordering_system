import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  branches,
  orderItems,
  pricingRules,
  products,
  scheduledMealPrices,
} from '../src/db/schema'
import { newId } from '../src/lib/id'
import {
  expandWeeklyMealDates,
  filterOpenScheduledMeals,
  getMalaysiaDate,
  isScheduledMealOpen,
  malaysiaWeekday,
  parseMalaysiaCutoff,
  resolveEffectiveProductPrices,
} from '../src/services/scheduled-meals'
import { createOrder as createPublicOrder } from '../src/services/orders'
import { SELF, addMembership, createCustomer, createOrder, createProduct, createTenant, createUser, db, getPublic, loginAndGetCookie, postPublicOrder } from './helpers'

describe('weekly bento menu schema', () => {
  it('hides meals after their Malaysia ordering cutoff', () => {
    const lunchCutoff = parseMalaysiaCutoff('2026-12-29', '08:00')
    const dinnerCutoff = parseMalaysiaCutoff('2026-12-29', '14:00')
    const nextDinnerCutoff = parseMalaysiaCutoff('2026-12-30', '14:00')
    const meal = (servicePeriod: 'lunch' | 'dinner', orderCutoffAt: Date, serviceDate: string) => ({
      id: `${serviceDate}-${servicePeriod}`,
      serviceDate,
      servicePeriod,
      orderCutoffAt,
      isPublic: true,
      isAvailable: true,
    })

    expect(filterOpenScheduledMeals([
      meal('lunch', lunchCutoff, '2026-12-29'),
      meal('dinner', dinnerCutoff, '2026-12-29'),
      meal('dinner', nextDinnerCutoff, '2026-12-30'),
    ], new Date('2026-12-29T09:00:00+08:00')).map((item) => item.id)).toEqual([
      '2026-12-29-dinner',
      '2026-12-30-dinner',
    ])

    expect(filterOpenScheduledMeals([
      meal('lunch', lunchCutoff, '2026-12-29'),
      meal('dinner', dinnerCutoff, '2026-12-29'),
      meal('dinner', nextDinnerCutoff, '2026-12-30'),
    ], new Date('2026-12-29T15:00:00+08:00')).map((item) => item.id)).toEqual([
      '2026-12-30-dinner',
    ])
  })

  it('persists tenant pricing rules and a location assignment', async () => {
    const tenantId = await createTenant('Bento rules', 'bento-rules')
    const productId = await createProduct(tenantId, { name: 'Monday lunch' })
    const [branch] = await db()
      .select({ id: branches.id })
      .from(branches)
      .where(eq(branches.tenantId, tenantId))
      .limit(1)

    const studentRuleId = newId('price-rule')
    const deliveryRuleId = newId('price-rule')
    await db().insert(pricingRules).values([
      { id: studentRuleId, tenantId, name: 'UPM Student', sortOrder: 0 },
      { id: deliveryRuleId, tenantId, name: 'Klang Valley Delivery', sortOrder: 1 },
    ])
    await db().update(branches).set({ pricingRuleId: studentRuleId }).where(eq(branches.id, branch.id))
    await db().insert(scheduledMealPrices).values({
      id: newId('scheduled-price'),
      tenantId,
      productId,
      pricingRuleId: studentRuleId,
      priceSen: 850,
    })

    expect(await db().select().from(pricingRules).where(eq(pricingRules.tenantId, tenantId))).toHaveLength(2)
    await expect(db().insert(scheduledMealPrices).values({
      id: newId('scheduled-price'),
      tenantId,
      productId,
      pricingRuleId: studentRuleId,
      priceSen: 900,
    })).rejects.toThrow()
  })

  it('keeps ordinary legacy products and order items without schedule snapshots', async () => {
    const tenantId = await createTenant('Legacy bento', 'legacy-bento')
    const customerId = await createCustomer(tenantId)
    const orderId = await createOrder(tenantId, customerId, 'LEGACY-BENTO-1')
    const productId = await createProduct(tenantId, { name: 'Coke', priceSen: 300 })
    const itemId = newId('item')

    await db().insert(orderItems).values({
      id: itemId,
      tenantId,
      orderId,
      productNameSnapshot: 'Coke',
      unitPriceSenSnapshot: 300,
      quantity: 1,
    })

    expect(await db().select({ serviceDate: products.serviceDate }).from(products).where(eq(products.id, productId))).toEqual([
      { serviceDate: null },
    ])
    const [weekly] = await db().select({ weeklyDay: products.weeklyDay, weeklyCutoffTime: products.weeklyCutoffTime }).from(products).where(eq(products.id, productId))
    expect(weekly).toEqual({ weeklyDay: null, weeklyCutoffTime: null })
    expect(await db().select().from(orderItems).where(eq(orderItems.id, itemId))).toMatchObject([
      { serviceDateSnapshot: null, servicePeriodSnapshot: null, pricingRuleNameSnapshot: null },
    ])

  })

  it('keeps new locations without a delivery-period restriction by default', async () => {
    const tenantId = await createTenant('Default delivery period', 'default-delivery-period')
    const [branch] = await db().select({ deliveryPeriod: branches.deliveryPeriod }).from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    expect(branch.deliveryPeriod).toBeNull()
  })
})

describe('scheduled meal pricing', () => {
  it('expands a weekday template to the matching Malaysia-local dates only', () => {
    expect(getMalaysiaDate(new Date('2026-10-26T16:30:00.000Z'))).toBe('2026-10-27')
    expect(malaysiaWeekday('2026-10-26')).toBe(1)
    expect(expandWeeklyMealDates({ weekday: 1, fromDate: '2026-10-27', days: 14 })).toEqual([
      '2026-11-02', '2026-11-09',
    ])
  })

  it('converts Malaysia cutoff time to UTC and closes at the exact instant', () => {
    const cutoff = parseMalaysiaCutoff('2026-10-29', '09:00')
    expect(cutoff.toISOString()).toBe('2026-10-29T01:00:00.000Z')
    const meal = {
      serviceDate: '2026-10-29',
      servicePeriod: 'lunch' as const,
      orderCutoffAt: cutoff,
      isPublic: true,
      isAvailable: true,
    }
    expect(isScheduledMealOpen(meal, new Date('2026-10-29T00:59:59.000Z'))).toBe(true)
    expect(isScheduledMealOpen(meal, new Date('2026-10-29T01:00:00.000Z'))).toBe(false)
  })

  it('keeps the scheduled meal base price separate from the selected rule delivery fee', async () => {
    const tenantId = await createTenant('Location pricing', 'location-pricing')
    const productId = await createProduct(tenantId, { name: 'Wednesday lunch', priceSen: 1000 })
    const [studentBranch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const deliveryBranchId = newId('branch')
    await db().insert(branches).values({
      id: deliveryBranchId,
      tenantId,
      regionId: studentBranch.regionId,
      name: 'Delivery',
      slug: 'delivery',
    })
    const studentRuleId = newId('price-rule')
    const deliveryRuleId = newId('price-rule')
    await db().insert(pricingRules).values([
      { id: studentRuleId, tenantId, name: 'UPM Student', deliveryFeeSen: 0, sortOrder: 0 },
      { id: deliveryRuleId, tenantId, name: 'Klang Valley Delivery', deliveryFeeSen: 500, sortOrder: 1 },
    ])
    await db().update(branches).set({ pricingRuleId: studentRuleId }).where(eq(branches.id, studentBranch.id))
    await db().update(branches).set({ pricingRuleId: deliveryRuleId }).where(eq(branches.id, deliveryBranchId))
    await db().update(products).set({
      serviceDate: '2026-10-29',
      servicePeriod: 'lunch',
      orderCutoffAt: new Date('2026-10-30T01:00:00.000Z'),
    }).where(eq(products.id, productId))
    await db().insert(scheduledMealPrices).values([
      { id: newId('scheduled-price'), tenantId, productId, pricingRuleId: studentRuleId, priceSen: 0 },
      { id: newId('scheduled-price'), tenantId, productId, pricingRuleId: deliveryRuleId, priceSen: 500 },
    ])

    const [meal] = await db().select().from(products).where(eq(products.id, productId))
    await expect(resolveEffectiveProductPrices(db(), tenantId, studentBranch.id, [meal], new Date('2026-10-29T00:00:00.000Z'))).resolves.toEqual([
      expect.objectContaining({ id: productId, effectivePriceSen: 1000, deliveryFeeSen: 0, pricingRuleName: 'UPM Student' }),
    ])
    await expect(resolveEffectiveProductPrices(db(), tenantId, deliveryBranchId, [meal], new Date('2026-10-29T00:00:00.000Z'))).resolves.toEqual([
      expect.objectContaining({ id: productId, effectivePriceSen: 1000, deliveryFeeSen: 500, pricingRuleName: 'Klang Valley Delivery' }),
    ])
  })

  it('snapshots scheduled pricing and service data when the order is created', async () => {
    const tenantId = await createTenant('Snapshot pricing', 'snapshot-pricing')
    const productId = await createProduct(tenantId, { name: 'Thursday lunch', priceSen: 1000 })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'UPM Student', deliveryFeeSen: 500, sortOrder: 0 })
    await db().update(branches).set({ pricingRuleId: ruleId }).where(eq(branches.id, branch.id))
    await db().update(products).set({
      serviceDate: '2026-10-29',
      servicePeriod: 'lunch',
      orderCutoffAt: new Date('2026-10-29T01:00:00.000Z'),
    }).where(eq(products.id, productId))
    await db().insert(scheduledMealPrices).values({
      id: newId('scheduled-price'),
      tenantId,
      productId,
      pricingRuleId: ruleId,
      priceSen: 850,
    })

    const order = await createPublicOrder(db(), tenantId, {
      idempotencyKey: 'snapshot-pricing-1',
      customer: { name: 'Snapshot customer', phone: '0180000001' },
      items: [{ productId, quantity: 2 }],
    }, branch.id, new Date('2026-10-29T00:00:00.000Z'))

    expect(order.totalSen).toBe(2500)
    expect(order.deliveryFeeSenSnapshot).toBe(500)
    expect(order.pricingRuleNameSnapshot).toBe('UPM Student')
    expect(await db().select().from(orderItems).where(eq(orderItems.orderId, order.id))).toMatchObject([
      {
        productNameSnapshot: 'Thursday lunch',
        unitPriceSenSnapshot: 1000,
        serviceDateSnapshot: '2026-10-29',
        servicePeriodSnapshot: 'lunch',
        pricingRuleNameSnapshot: 'UPM Student',
      },
    ])
  })

  it('validates a recurring meal occurrence and snapshots the selected date', async () => {
    const tenantId = await createTenant('Recurring bento', 'recurring-bento')
    const productId = await createProduct(tenantId, { name: 'Sesame chicken rice', priceSen: 850 })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'UPM Student', sortOrder: 0 })
    await db().update(branches).set({ pricingRuleId: ruleId, deliveryPeriod: 'lunch' }).where(eq(branches.id, branch.id))
    await db().update(products).set({ servicePeriod: 'lunch', weeklyDay: 3, weeklyCutoffTime: '09:00' }).where(eq(products.id, productId))
    await db().insert(scheduledMealPrices).values({ id: newId('scheduled-price'), tenantId, productId, pricingRuleId: ruleId, priceSen: 0 })

    const order = await createPublicOrder(db(), tenantId, {
      idempotencyKey: 'recurring-meal-order', customer: { name: 'Weekly customer', phone: '0180000002' },
      items: [{ productId, quantity: 1, serviceDate: '2026-10-28' }],
    }, branch.id, new Date('2026-10-26T00:00:00.000Z'))
    expect(order.totalSen).toBe(850)
    expect(await db().select().from(orderItems).where(eq(orderItems.orderId, order.id))).toMatchObject([
      { serviceDateSnapshot: '2026-10-28', servicePeriodSnapshot: 'lunch', pricingRuleNameSnapshot: 'UPM Student' },
    ])

    await expect(createPublicOrder(db(), tenantId, {
      idempotencyKey: 'recurring-meal-wrong-weekday', customer: { name: 'Weekly customer', phone: '0180000002' },
      items: [{ productId, quantity: 1, serviceDate: '2026-10-29' }],
    }, branch.id, new Date('2026-10-26T00:00:00.000Z'))).rejects.toThrow()

    await expect(createPublicOrder(db(), tenantId, {
      idempotencyKey: 'recurring-meal-too-far-ahead', customer: { name: 'Weekly customer', phone: '0180000002' },
      items: [{ productId, quantity: 1, serviceDate: '2026-11-18' }],
    }, branch.id, new Date('2026-10-28T00:00:00.000Z'))).rejects.toThrow()
  })

  it('accepts Friday preorders across weekends and enforces the local cutoff and 14-day boundary', async () => {
    const tenantId = await createTenant('Friday lunch', 'friday-lunch')
    const productId = await createProduct(tenantId, { name: 'Friday lunch', priceSen: 850 })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const pricingRuleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: pricingRuleId, tenantId, name: 'Student' })
    await db().update(branches).set({ pricingRuleId, deliveryPeriod: 'lunch' }).where(eq(branches.id, branch.id))
    await db().update(products).set({ servicePeriod: 'lunch', weeklyDay: 5, weeklyCutoffTime: '08:00' }).where(eq(products.id, productId))
    const orderFor = (now: string, ...dates: string[]) => createPublicOrder(db(), tenantId, {
      idempotencyKey: newId('preorder'), customer: { name: 'Customer', phone: '0180000004' },
      items: dates.map(serviceDate => ({ productId, quantity: 1, serviceDate })),
    }, branch.id, new Date(now))

    await expect(orderFor('2026-12-18T08:00:00+08:00', '2026-12-18')).rejects.toThrow('order_cutoff_passed')
    await expect(orderFor('2026-12-17T23:59:59+08:00', '2027-01-01')).rejects.toThrow('invalid_scheduled_product')
    await expect(orderFor('2026-12-18T08:00:00+08:00', '2027-01-01')).resolves.toMatchObject({ totalSen: 850 })
    await expect(orderFor('2026-12-18T07:59:00+08:00', '2026-12-18')).resolves.toMatchObject({ totalSen: 850 })
    await expect(orderFor('2026-12-18T08:00:00+08:00', '2026-12-25')).resolves.toMatchObject({ totalSen: 850 })
    const order = await orderFor('2026-12-19T00:00:00+08:00', '2026-12-25', '2027-01-01')
    const items = await db().select().from(orderItems).where(eq(orderItems.orderId, order.id)).orderBy(orderItems.serviceDateSnapshot)
    expect(items).toMatchObject([
      { serviceDateSnapshot: '2026-12-25', preparationDateSnapshot: '2026-12-25' },
      { serviceDateSnapshot: '2027-01-01', preparationDateSnapshot: '2027-01-01' },
    ])
  })

  it('hides a meal after its cutoff and refuses a late order', async () => {
    const tenantId = await createTenant('Visible closed meal', 'visible-closed-meal')
    const productId = await createProduct(tenantId, { name: 'Today lunch' })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    const today = getMalaysiaDate(new Date())
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'Student' })
    await db().update(branches).set({ pricingRuleId: ruleId }).where(eq(branches.id, branch.id))
    await db().update(products).set({ serviceDate: today, servicePeriod: 'lunch', orderCutoffAt: parseMalaysiaCutoff(today, '00:00') }).where(eq(products.id, productId))

    const response = await getPublic('visible-closed-meal', '/products')
    const body = await response.json<{ products: Array<{ id: string }> }>()
    expect(body.products.some((product) => product.id === productId)).toBe(false)
    await expect(createPublicOrder(db(), tenantId, {
      idempotencyKey: newId('late-order'), customer: { name: 'Late customer', phone: '0180000005' },
      items: [{ productId, quantity: 1, serviceDate: today }],
    }, branch.id, new Date())).rejects.toThrow('order_cutoff_passed')
    const lateResponse = await postPublicOrder('visible-closed-meal', {
      idempotencyKey: newId('late-order'), customer: { name: 'Leo', phone: '0180000005' },
      items: [{ productId, quantity: 1, serviceDate: today }],
    })
    expect(lateResponse.status).toBe(400)
    expect(await lateResponse.json()).toMatchObject({ error: 'order_cutoff_passed', cutoffAt: parseMalaysiaCutoff(today, '00:00').toISOString() })
  })

  it('accepts morning and evening meals in a single store order', async () => {
    const tenantId = await createTenant('Combined store', 'combined-store')
    const morningId = await createProduct(tenantId, { name: 'Morning meal' })
    const eveningId = await createProduct(tenantId, { name: 'Evening meal' })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'Student' })
    await db().update(branches).set({ pricingRuleId: ruleId, deliveryPeriod: null }).where(eq(branches.id, branch.id))
    await db().update(products).set({ servicePeriod: 'lunch', weeklyDay: 5, weeklyCutoffTime: '08:00' }).where(eq(products.id, morningId))
    await db().update(products).set({ servicePeriod: 'dinner', weeklyDay: 5, weeklyCutoffTime: '14:00' }).where(eq(products.id, eveningId))
    const order = await createPublicOrder(db(), tenantId, {
      idempotencyKey: newId('combined-order'), customer: { name: 'Combined customer', phone: '0180000006' },
      items: [{ productId: morningId, quantity: 1, serviceDate: '2026-12-25' }, { productId: eveningId, quantity: 1, serviceDate: '2026-12-25' }],
    }, branch.id, new Date('2026-12-18T09:00:00+08:00'))
    const snapshots = await db().select({ period: orderItems.servicePeriodSnapshot }).from(orderItems).where(eq(orderItems.orderId, order.id))
    expect(snapshots.map((item) => item.period).sort()).toEqual(['dinner', 'lunch'])
  })

  it('lists both upcoming occurrences of a future weekday, including across weekends', async () => {
    const tenantId = await createTenant('Active week bento', 'active-week-bento')
    const productId = await createProduct(tenantId, { name: 'Weekly meal', priceSen: 850 })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'UPM Student', sortOrder: 0 })
    await db().update(branches).set({ pricingRuleId: ruleId }).where(eq(branches.id, branch.id))
    const today = getMalaysiaDate(new Date())
    const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay()
    const targetWeekday = weekday >= 5 ? 1 : weekday + 1
    const daysUntilMeal = (targetWeekday - weekday + 7) % 7
    const dateIn = (days: number) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10)
    await db().update(products).set({
      servicePeriod: 'lunch',
      weeklyDay: targetWeekday,
      weeklyCutoffTime: '23:59',
    }).where(eq(products.id, productId))
    await db().insert(scheduledMealPrices).values({ id: newId('scheduled-price'), tenantId, productId, pricingRuleId: ruleId, priceSen: 0 })

    const response = await getPublic('active-week-bento', '/products')
    expect(response.status).toBe(200)
    const body = await response.json<{ products: Array<{ id: string; serviceDate: string | null }> }>()
    expect(body.products.filter((product) => product.id === productId).map((product) => product.serviceDate)).toEqual([
      dateIn(daysUntilMeal), dateIn(daysUntilMeal + 7),
    ])
  })

  it('hides future one-time meals and rejects future dated orders', async () => {
    const tenantId = await createTenant('Today only one-time bento', 'today-only-one-time-bento')
    const productId = await createProduct(tenantId, { name: 'Future one-time meal', priceSen: 850 })
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenantId)).limit(1)
    const ruleId = newId('price-rule')
    await db().insert(pricingRules).values({ id: ruleId, tenantId, name: 'UPM Student', sortOrder: 0 })
    await db().update(branches).set({ pricingRuleId: ruleId }).where(eq(branches.id, branch.id))
    await db().update(products).set({
      serviceDate: '2099-01-01',
      servicePeriod: 'lunch',
      orderCutoffAt: new Date('2099-01-01T15:59:00.000Z'),
    }).where(eq(products.id, productId))
    await db().insert(scheduledMealPrices).values({ id: newId('scheduled-price'), tenantId, productId, pricingRuleId: ruleId, priceSen: 0 })

    const response = await getPublic('today-only-one-time-bento', '/products')
    expect(response.status).toBe(200)
    const body = await response.json<{ products: Array<{ id: string }> }>()
    expect(body.products.some((product) => product.id === productId)).toBe(false)

    await expect(createPublicOrder(db(), tenantId, {
      idempotencyKey: 'future-one-time-order', customer: { name: 'Future customer', phone: '0180000003' },
      items: [{ productId, quantity: 1 }],
    }, branch.id, new Date('2026-10-30T00:00:00.000Z'))).rejects.toThrow()
  })
})

describe('scheduled meal dashboard API', () => {
  it('creates an add-on when schedule form fields are empty', async () => {
    const tenantId = await createTenant('Dashboard add-on', 'dashboard-add-on')
    const userId = await createUser('dashboard-add-on@example.com')
    await addMembership(userId, tenantId, 'admin')
    const cookie = await loginAndGetCookie('dashboard-add-on@example.com')

    const response = await SELF.fetch('https://test.local/api/dashboard/products', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '100plus', priceSen: 400, categoryId: null, isPublic: true, isAvailable: true,
        kind: 'add_on', serviceDate: '', servicePeriod: 'lunch', cutoffMalaysiaTime: '09:00', rulePrices: [],
      }),
    })

    expect(response.status).toBe(201)
  })

  it('creates a scheduled meal with its Malaysia cutoff and base price only', async () => {
    const tenantId = await createTenant('Dashboard bento', 'dashboard-bento')
    const userId = await createUser('dashboard-bento@example.com')
    await addMembership(userId, tenantId, 'admin')
    const cookie = await loginAndGetCookie('dashboard-bento@example.com')
    const [branch] = await db().select({ id: branches.id }).from(branches).where(eq(branches.tenantId, tenantId)).limit(1)

    const createdRule = await SELF.fetch('https://test.local/api/dashboard/pricing-rules', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'UPM Student' }),
    })
    const { pricingRule } = await createdRule.json<{ pricingRule: { id: string } }>()
    await SELF.fetch(`https://test.local/api/dashboard/branches/${branch.id}/pricing-rule`, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ pricingRuleId: pricingRule.id }),
    })

    const createdMeal = await SELF.fetch(`https://test.local/api/dashboard/products?branchId=${branch.id}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Thai mayo dory rice', priceSen: 1000, categoryId: null, isPublic: true, isAvailable: true,
        kind: 'scheduled_meal', serviceDate: '2026-10-29', servicePeriod: 'lunch', cutoffMalaysiaTime: '09:00',
      }),
    })

    expect(createdMeal.status).toBe(201)
    const { product } = await createdMeal.json<{ product: { id: string; serviceDate: string; servicePeriod: string; orderCutoffAt: string } }>()
    expect(product).toMatchObject({ serviceDate: '2026-10-29', servicePeriod: 'lunch' })
    expect(new Date(product.orderCutoffAt).toISOString()).toBe('2026-10-29T01:00:00.000Z')
    expect(await db().select().from(scheduledMealPrices).where(eq(scheduledMealPrices.productId, product.id))).toEqual([])
  })
})
