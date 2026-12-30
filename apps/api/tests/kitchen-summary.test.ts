import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, PDFPage } from 'pdf-lib'
import { eq } from 'drizzle-orm'
import { branches, notificationJobs, orderItems, orders, products } from '../src/db/schema'
import { getKitchenReport, isKitchenDate, resolveAddonKitchenCategory, summarizeKitchenLines } from '../src/services/kitchen-summary'
import { createOrder as placeOrder } from '../src/services/orders'
import { newId } from '../src/lib/id'
import { validateAddonSelection } from '../src/services/addons'
import { renderKitchenPdf } from '../src/services/kitchen-pdf'
import { prepareKitchenPrintPeriod } from '../src/services/kitchen-print-layout'
import * as kitchenPdf from '../src/services/kitchen-pdf'
import * as orderPdf from '../src/services/order-pdf'
import * as notifications from '../src/services/notifications'
import { addMembership, createCustomer, createOrder, createProduct, createRegion, createTenant, createUser, db, loginAndGetCookie, SELF } from './helpers'
import { formatKitchenAddonDisplayName, kitchenIssueLabels, kitchenLabels, type KitchenLine, type KitchenReport } from '../../../shared/kitchen'

const date = '2026-12-03'
function line(overrides: Partial<KitchenLine> = {}): KitchenLine {
  return { id: 'i', orderId: 'o', orderNumber: 'ORD', createdAt: `${date}T00:00:00Z`, customerName: 'Customer', customerPhone: '0123456789', regionName: 'Region', branchName: 'Store', productName: 'Meal', quantity: 3, category: 'meal', period: 'lunch', addons: [], issues: [], ...overrides }
}

describe('kitchen quantity rules', () => {
  it('provides Malay labels for kitchen reports', () => {
    expect(kitchenLabels.meal.ms).toBe('Kotak makanan')
    expect(kitchenLabels.rice_large.ms).toBe('Nasi besar (tambah)')
    expect(kitchenLabels.rice_small.ms).toBe('Nasi kecil (tambah)')
    expect(kitchenLabels.extra_meat.ms).toBe('Daging tambahan')
    expect(kitchenLabels.drink.ms).toBe('Minuman')
    expect(kitchenIssueLabels.unclassified_addon.ms).toBe('Tambahan belum dikelaskan')
  })

  it('maps every legacy add-on name to the kitchen section used by current menus', () => {
    const cases: Array<[string, string, ReturnType<typeof resolveAddonKitchenCategory>]> = [
      ['+ Rice', 'Extras', 'rice_small'],
      ['+ Rice (extra)', 'Extras', 'rice_large'],
      ['+ Local Vegetable', 'Extras', 'extra_vegetable'],
      ['+ Meat', 'Extras', 'extra_meat'],
      ['+ Kuah', 'Extras', 'other'],
      ['- Rice', 'Extras', 'other'],
      ['x Capsicum', 'Extras', 'other'],
      ['x Purple Cabbage', 'Extras', 'other'],
      ['Orange juice', 'Extras', 'drink'],
      ['Apple juice', 'Extras', 'drink'],
      ['100 plus', 'Extras', 'drink'],
      ['Coca-Cola', 'Extras', 'drink'],
      ['Unknown add-on', 'Extras', null],
    ]

    for (const [name, groupName, expected] of cases) {
      expect(resolveAddonKitchenCategory(name, groupName, null), name).toBe(expected)
    }
    expect(resolveAddonKitchenCategory('Anything', 'Drinks (max 1)', null)).toBe('drink')
    expect(resolveAddonKitchenCategory('+ Rice', 'Extras', 'other')).toBe('other')
  })

  it('formats kitchen add-on labels without duplicated symbols and names less rice clearly', () => {
    expect(formatKitchenAddonDisplayName('+ Rice', 'ms')).toBe('+ Rice')
    expect(formatKitchenAddonDisplayName('- Rice', 'ms')).toBe('Kurang nasi')
    expect(formatKitchenAddonDisplayName('x Capsicum', 'ms')).toBe('x Capsicum')
    expect(formatKitchenAddonDisplayName('Extra meat', 'ms')).toBe('+ Extra meat')
  })

  it('counts meal portions separately from rice sizes, boxes and drinks, preserving unknowns', () => {
    const rows = summarizeKitchenLines([
      line({ addons: [{ name: 'Big rice', groupName: 'Rice', category: 'rice_large', quantity: 3 }, { name: 'Meat', groupName: 'Extras', category: 'extra_meat', quantity: 6 }] }),
      line({ id: 'drink', category: 'drink', productName: 'Cola', quantity: 2 }),
      line({ id: 'box', category: 'tofu_box', quantity: 1, period: 'dinner' }),
      line({ id: 'old', category: null, productName: 'Legacy item', quantity: 4, period: null }),
    ])
    expect(rows.find((r) => r.key === 'meal')).toMatchObject({ lunch: 3, total: 3 })
    expect(rows.find((r) => r.key === 'rice_large')?.total).toBe(3)
    expect(rows.find((r) => r.key === 'extra_meat')?.total).toBe(6)
    expect(rows.find((r) => r.key === 'drink:Cola')?.total).toBe(2)
    expect(rows.find((r) => r.key === 'tofu_box')?.dinner).toBe(1)
    expect(rows.find((r) => r.key === 'unclassified:Legacy item')?.unassigned).toBe(4)
  })

  it('rejects impossible dates rather than rolling into another business day', () => {
    expect(isKitchenDate('2026-02-30')).toBe(false)
    expect(isKitchenDate('2026-2-3')).toBe(false)
    expect(isKitchenDate('2028-02-29')).toBe(true)
  })

  it('rejects multiple rice sizes on one meal and preserves categorized add-on snapshots', () => {
    const config = { groups: [{ id: 'rice', name: 'Rice', required: false, minSelections: 0, maxSelections: 2, options: [
      { id: 'large', name: 'Large', priceSen: 0, isAvailable: true, kitchenCategory: 'rice_large' as const },
      { id: 'small', name: 'Small', priceSen: 0, isAvailable: true, kitchenCategory: 'rice_small' as const },
    ] }] }
    expect(() => validateAddonSelection(config, { rice: { large: 1, small: 1 } })).toThrow('invalid_rice_size_selection')
    expect(validateAddonSelection(config, { rice: { large: 1 } }).snapshot[0].options[0].kitchenCategory).toBe('rice_large')
  })

  it('enforces per-option quantity limits while leaving uncapped paid options alone', () => {
    const config = { groups: [{ id: 'extras', name: 'Extras', required: false, minSelections: 0, maxSelections: 5, options: [
      { id: 'free', name: 'Free sauce', priceSen: 0, isAvailable: true, maxQuantity: 1 },
      { id: 'paid', name: 'Extra egg', priceSen: 100, isAvailable: true },
    ] }] }
    expect(validateAddonSelection(config, { extras: { free: 1, paid: 3 } }).totalSen).toBe(300)
    expect(() => validateAddonSelection(config, { extras: { free: 2 } })).toThrow('invalid_addon_selection')
  })
})

describe('kitchen report and snapshots', () => {
  it('snapshots classification, period and addon quantities; catalog edits do not rewrite history', async () => {
    const tenant = await createTenant('Kitchen snapshots', 'kitchen-snapshots')
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenant))
    await db().update(branches).set({ deliveryPeriod: 'lunch' }).where(eq(branches.id, branch.id))
    const product = await createProduct(tenant)
    await db().update(products).set({ kitchenCategory: 'meal', addonConfig: { groups: [{ id: 'extras', name: 'Extras', required: false, minSelections: 0, maxSelections: 3, options: [{ id: 'meat', name: 'Extra meat', priceSen: 100, isAvailable: true, kitchenCategory: 'extra_meat' }] }] } }).where(eq(products.id, product))
    const saved = await placeOrder(db(), tenant, { idempotencyKey: 'kitchen-snapshot', customer: { name: 'A', phone: '0128888888' }, items: [{ productId: product, quantity: 3, options: { extras: { meat: 2 } } }] }, branch.id, new Date(`${date}T00:00:00Z`))
    await db().update(products).set({ kitchenCategory: 'drink', name: 'Changed' }).where(eq(products.id, product))
    await db().update(branches).set({ deliveryPeriod: 'dinner' }).where(eq(branches.id, branch.id))
    await db().update(orders).set({ remark: 'Historical kitchen note' }).where(eq(orders.id, saved!.id))
    await db().update(notificationJobs).set({ status: 'sent' }).where(eq(notificationJobs.orderId, saved!.id))
    const report = await getKitchenReport(db(), tenant, { date, period: 'all' })
    expect(report.orderCount).toBe(1)
    expect(report.rows.find((row) => row.key === 'meal')).toMatchObject({ lunch: 3, dinner: 0 })
    expect(report.rows.find((row) => row.key === 'extra_meat')?.total).toBe(6)
    expect(report.lines[0].addons[0].unitPriceSen).toBe(100)
    expect(report.lines[0].branchId).toBe(branch.id)
    expect(report.lines[0]).not.toHaveProperty('remark')
    expect(report.issueCount).toBe(0)
    expect((await getKitchenReport(db(), tenant, { date, period: 'all' })).rows).toEqual(report.rows)
    await db().update(orders).set({ status: 'cancelled' }).where(eq(orders.id, saved!.id))
    expect((await getKitchenReport(db(), tenant, { date, period: 'all' })).orderCount).toBe(0)
  })

  it('uses the service date and meal period, excludes other tenants, and keeps ambiguous legacy records in all-day reports', async () => {
    const tenant = await createTenant('Kitchen legacy', 'kitchen-legacy')
    const other = await createTenant('Other kitchen', 'kitchen-other')
    const customer = await createCustomer(tenant)
    const ownOrder = await createOrder(tenant, customer, 'KITCHEN-OWN')
    const foreignOrder = await createOrder(other, await createCustomer(other), 'KITCHEN-FOREIGN')
    const legacy = await createOrder(tenant, customer, 'KITCHEN-LEGACY')
    await db().update(orders).set({ createdAt: new Date('2026-12-02T17:00:00Z') }).where(eq(orders.id, legacy))
    await db().insert(orderItems).values([
      { id: newId('item'), tenantId: tenant, orderId: ownOrder, productNameSnapshot: 'Dinner', unitPriceSenSnapshot: 100, quantity: 2, serviceDateSnapshot: date, servicePeriodSnapshot: 'dinner' },
      { id: newId('item'), tenantId: other, orderId: foreignOrder, productNameSnapshot: 'Secret', unitPriceSenSnapshot: 100, quantity: 99, preparationDateSnapshot: date, preparationPeriodSnapshot: 'lunch', kitchenCategorySnapshot: 'meal' },
      { id: newId('item'), tenantId: tenant, orderId: legacy, productNameSnapshot: 'Unknown', unitPriceSenSnapshot: 100, quantity: 1 },
    ])
    const report = await getKitchenReport(db(), tenant, { date, period: 'lunch' })
    expect(report.lines).toEqual([])
    expect((await getKitchenReport(db(), tenant, { date, period: 'dinner' })).lines.map((item) => item.productName)).toEqual(['Dinner'])
    const allDay = await getKitchenReport(db(), tenant, { date, period: 'all' })
    expect(allDay.rows.find((r) => r.key === 'meal')?.dinner).toBe(2)
    expect(allDay.lines.find((item) => item.productName === 'Unknown')?.issues).toEqual(expect.arrayContaining(['unknown_period', 'legacy_date']))
  })

  it('classifies legacy UPM add-on snapshots that predate kitchen categories', async () => {
    const tenant = await createTenant('Kitchen add-on fallback', 'kitchen-addon-fallback')
    const customer = await createCustomer(tenant)
    const orderId = await createOrder(tenant, customer, 'KITCHEN-ADDON-FALLBACK')
    await db().insert(orderItems).values({
      id: newId('item'),
      tenantId: tenant,
      orderId,
      productNameSnapshot: 'Monday Lunch Bento',
      unitPriceSenSnapshot: 2050,
      quantity: 2,
      kitchenCategorySnapshot: 'meal',
      serviceDateSnapshot: date,
      servicePeriodSnapshot: 'lunch',
      preparationDateSnapshot: date,
      preparationPeriodSnapshot: 'lunch',
      optionsSnapshot: [
        {
          groupId: 'extras',
          groupName: 'Add-ons',
          options: [
            { optionId: 'meat', optionName: '+ Meat', quantity: 1, unitPriceSen: 400 },
            { optionId: 'veg', optionName: '+ Local Vegetable', quantity: 1, unitPriceSen: 200 },
          ],
        },
        {
          groupId: 'drinks',
          groupName: 'Drinks (max 1)',
          options: [{ optionId: 'coke', optionName: 'Coca-Cola', quantity: 1, unitPriceSen: 300 }],
        },
      ],
    })

    const report = await getKitchenReport(db(), tenant, { date, period: 'all' })

    expect(report.issueCount).toBe(0)
    expect(report.rows.find((row) => row.key === 'extra_meat')?.lunch).toBe(2)
    expect(report.rows.find((row) => row.key === 'extra_vegetable')?.lunch).toBe(2)
    expect(report.rows.find((row) => row.key === 'drink:Coca-Cola')?.lunch).toBe(2)
  })

  it('validates authenticated tenant/region/store scope and requires admin role for sending', async () => {
    const tenant = await createTenant('Kitchen API', 'kitchen-api')
    const other = await createTenant('Foreign scope', 'kitchen-foreign-scope')
    const user = await createUser('kitchenviewer@test.local')
    await addMembership(user, tenant, 'viewer')
    const cookie = await loginAndGetCookie('kitchenviewer@test.local')
    const [branch] = await db().select().from(branches).where(eq(branches.tenantId, tenant))
    const wrongRegion = await createRegion(tenant, 'Elsewhere', 'elsewhere')
    const [foreign] = await db().select().from(branches).where(eq(branches.tenantId, other))
    const endpoint = `https://test.local/api/dashboard/kitchen-summary?date=${date}&period=all`
    expect((await SELF.fetch(endpoint)).status).toBe(401)
    expect((await SELF.fetch(`${endpoint}&branchId=${foreign.id}`, { headers: { cookie } })).status).toBe(404)
    expect((await SELF.fetch(`${endpoint}&branchId=${branch.id}&regionId=${wrongRegion}`, { headers: { cookie } })).status).toBe(404)
    expect((await SELF.fetch(endpoint.replace(date, '2026-02-30'), { headers: { cookie } })).status).toBe(400)
    const response = await SELF.fetch(endpoint, { headers: { cookie } })
    expect(response.status).toBe(200)
    expect((await response.json<KitchenReport>()).organizationName).toBe('Kitchen API')
    expect((await SELF.fetch(endpoint.replace('kitchen-summary?', 'kitchen-summary/send?'), { method: 'POST', headers: { cookie, 'content-type': 'application/json' } })).status).toBe(403)
  })

  it('downloads and explicitly sends the same revision without changing order notifications', async () => {
    const tenant = await createTenant('Kitchen delivery', 'kitchen-delivery')
    const user = await createUser('kitchendelivery@test.local')
    await addMembership(user, tenant, 'owner')
    const cookie = await loginAndGetCookie('kitchendelivery@test.local')
    const orderId = await createOrder(tenant, await createCustomer(tenant), 'KITCHEN-SEND')
    const itemId = newId('item')
    await db().insert(orderItems).values({ id: itemId, tenantId: tenant, orderId, productNameSnapshot: 'Meal', unitPriceSenSnapshot: 100, quantity: 2, kitchenCategorySnapshot: 'meal', preparationDateSnapshot: date, preparationPeriodSnapshot: 'lunch' })
    await db().insert(notificationJobs).values({ id: newId('job'), tenantId: tenant, orderId, idempotencyKey: orderId, status: 'pending' })
    const report = await getKitchenReport(db(), tenant, { date, period: 'all' })
    const before = await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))
    const endpoint = `https://test.local/api/dashboard/kitchen-summary`
    // Transport tests stub only font/PDF/delivery; separate tests exercise the actual renderer and aggregator.
    const fontSpy = vi.spyOn(orderPdf, 'loadOrderPdfFont').mockResolvedValue(new Uint8Array([1]))
    const pdfSpy = vi.spyOn(kitchenPdf, 'renderKitchenPdf').mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    const sendSpy = vi.spyOn(notifications, 'sendKitchenDocument').mockResolvedValue(undefined)
    try {
      const download = await SELF.fetch(`${endpoint}/pdf?date=${date}&revision=${report.revision}`, { headers: { cookie } })
      expect(download.status).toBe(200)
      expect(download.headers.get('content-type')).toBe('application/pdf')
      const send = () => SELF.fetch(`${endpoint}/send?date=${date}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ revision: report.revision }) })
      expect((await send()).status).toBe(200)
      expect(sendSpy).toHaveBeenCalledWith(expect.anything(), tenant, expect.any(Uint8Array), `kitchen-${date}-all-en.pdf`)
      expect(await db().select().from(notificationJobs).where(eq(notificationJobs.orderId, orderId))).toEqual(before)
      await db().update(orderItems).set({ quantity: 3 }).where(eq(orderItems.id, itemId))
      expect((await send()).status).toBe(409)
      expect(sendSpy).toHaveBeenCalledTimes(1)
      fontSpy.mockResolvedValue(undefined)
      expect((await SELF.fetch(`${endpoint}/pdf?date=${date}`, { headers: { cookie } })).status).toBe(503)
    } finally { fontSpy.mockRestore(); pdfSpy.mockRestore(); sendSpy.mockRestore() }
  })

  it('prints one compact sheet per period while omitting historical remarks', async () => {
    const lines = [
      { ...line({ customerName: 'Jes', orderNumber: 'ORD-MY8O47SR-S0DO', productName: 'Wednesday Lunch Bento', addons: [
        { name: '+ Rice', groupName: 'Add-ons', category: 'rice_small', quantity: 1, unitPriceSen: 0 },
        { name: '- Rice', groupName: 'Add-ons', category: 'other', quantity: 1, unitPriceSen: 0 },
        { name: 'x Capsicum', groupName: 'Add-ons', category: 'other', quantity: 1, unitPriceSen: 0 },
      ] }), remark: 'No onion' },
      { ...line({ id: 'pm', orderId: 'pm', period: 'dinner' }), remark: 'Call on arrival' },
      line({ id: 'unknown', orderId: 'unknown', period: null, category: null, issues: ['unknown_period', 'unclassified_product'] }),
    ]
    const report: KitchenReport = { revision: 'a'.repeat(64), organizationName: 'Kitchen test', regionName: 'Main', branchName: null, filters: { date, period: 'all' }, generatedAt: `${date}T00:00:00Z`, orderCount: 3, issueCount: 1, rows: summarizeKitchenLines(lines), lines }
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      const document = await PDFDocument.load(await renderKitchenPdf(report, undefined, 'ms'))
      expect(document.getPageCount()).toBe(3)
      const drawnText = drawSpy.mock.calls.map(([text]) => text).join(' ')
      expect(drawnText).toContain('Jes')
      expect(drawnText).toContain('Nasi besar (tambah)')
      expect(drawnText).toContain('Nasi kecil (tambah)')
      expect(drawnText).toContain('+ Rice x 1')
      expect(drawnText).toContain('Kurang nasi x 1')
      expect(drawnText).toContain('x Capsicum x 1')
      expect(drawnText).not.toContain('Wednesday Lunch Bento')
      expect(drawnText).not.toContain('+ + Rice')
      expect(drawnText).not.toContain('+ - Rice')
      expect(drawnText).not.toContain('+ x Capsicum')
      expect(drawnText).not.toContain('ORD-MY8O47SR-S0DO')
      expect(drawnText).not.toContain('No onion')
      expect(drawnText).not.toContain('Call on arrival')
    } finally {
      drawSpy.mockRestore()
    }
  })

  it('uses saved prices for free/paid totals and keeps named stores and orders distinct', () => {
    const view = prepareKitchenPrintPeriod([
      line({ branchId: 'a', addons: [
        { name: 'Nasi besar (tambah)', groupName: 'Rice', category: 'rice_large', quantity: 3, unitPriceSen: 200 },
        { name: 'Nasi kecil (tambah)', groupName: 'Rice', category: 'rice_small', quantity: 3, unitPriceSen: 0 },
        { name: 'Meat', groupName: 'Extras', category: 'extra_meat', quantity: 6, unitPriceSen: 200 },
        { name: 'Legacy', groupName: 'Extras', category: null, quantity: 1 },
      ] }),
      line({ id: 'drink', branchId: 'a', category: 'drink', productName: 'Cola', quantity: 2, unitPriceSen: 300 }),
      line({ id: 'other-store', orderId: 'other-order', branchId: 'b', addons: [{ name: 'Meat', groupName: 'Extras', category: 'extra_meat', quantity: 1, unitPriceSen: 300 }] }),
    ])
    expect(view.mealCount).toBe(6)
    expect(view.orderCount).toBe(2)
    expect(view.panels[0]).toEqual([expect.objectContaining({ name: 'Nasi kecil (tambah)', quantity: 3, unitPriceSen: 0 })])
    expect(view.panels[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Nasi besar (tambah)', quantity: 3, unitPriceSen: 200 }),
      expect.objectContaining({ name: 'Meat', quantity: 6, unitPriceSen: 200 }),
      expect.objectContaining({ name: 'Meat', quantity: 1, unitPriceSen: 300 }),
    ]))
    expect(view.panels[2]).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Cola', quantity: 2, unitPriceSen: 300 }), expect.objectContaining({ name: 'Legacy', unitPriceSen: null })]))
    expect(view.groups).toHaveLength(2)
    expect(view.groups[0].orders).toHaveLength(1)
    expect(view.groups[0].orders[0]).toMatchObject({ mealCount: 3 })
    expect(view.groups[0].orders[0]).not.toHaveProperty('remark')
    expect(view.groups[0].orders[0].lines).toHaveLength(2)
  })

  it('renders multipage summaries and review details in landscape', async () => {
    const lines = Array.from({ length: 45 }, (_, index) => line({
      id: `item${index}`, orderId: `order${index}`, orderNumber: `ORD-${index}`,
      period: index % 2 ? 'dinner' : 'lunch',
      productName: `Meal with individually packed vegetables ${index}`,
      addons: Array.from({ length: 3 }, (_, addon) => ({
        name: `Extra vegetable portion ${index}-${addon} packed separately`,
        groupName: 'Extras', category: 'extra_vegetable' as const, quantity: 1,
      })),
      issues: index === 0 ? ['unclassified_addon'] : [],
    }))
    const report: KitchenReport = { revision: 'a'.repeat(64), organizationName: 'Kitchen test', regionName: 'Main', branchName: null, filters: { date, period: 'all' }, generatedAt: `${date}T00:00:00Z`, orderCount: 45, issueCount: 1, rows: summarizeKitchenLines(lines), lines }
    const document = await PDFDocument.load(await renderKitchenPdf(report))
    expect(document.getPageCount()).toBeGreaterThan(6)
    expect(document.getPages().every((page) => page.getWidth() === 842 && page.getHeight() === 595)).toBe(true)
  })
})
