import { describe, expect, it, vi } from 'vitest'
import { PDFDocument, PDFPage } from 'pdf-lib'
import { formatMalaysiaDateTime, formatOrderListAddOns, formatOrderPdfAddOns, groupOrderListRows, pdfText, renderOrderListPdf, renderOrderPdf, summarizeOrderListAddOns } from '../src/services/order-pdf'

describe('order PDF formatting', () => {
  it('keeps Chinese text instead of replacing it with question marks', () => {
    expect(pdfText('奶茶 x1, 辣椒酱')).toBe('奶茶 x1, 辣椒酱')
  })

  it('formats timestamps in Malaysia time', () => {
    expect(formatMalaysiaDateTime(new Date('2026-10-19T12:11:25.000Z'))).toBe('2026-10-19 20:11:25 MYT')
  })

  it('groups orders by region and store while retaining unassigned orders', () => {
    const groups = groupOrderListRows([
      { orderNumber: 'ORD-1', regionName: 'Central', branchName: 'K10', items: [] },
      { orderNumber: 'ORD-2', regionName: 'Central', branchName: 'K11', items: [] },
      { orderNumber: 'ORD-3', regionName: null, branchName: null, items: [] },
    ] as any)

    expect(groups).toEqual([
      expect.objectContaining({
        name: 'Central',
        stores: [
          expect.objectContaining({ name: 'K10', orders: [expect.objectContaining({ orderNumber: 'ORD-1' })] }),
          expect.objectContaining({ name: 'K11', orders: [expect.objectContaining({ orderNumber: 'ORD-2' })] }),
        ],
      }),
      expect.objectContaining({
        name: 'Unassigned region',
        stores: [expect.objectContaining({ name: 'General', orders: [expect.objectContaining({ orderNumber: 'ORD-3' })] })],
      }),
    ])
  })

  it('formats only actual add-ons for the Add-Ons cell', () => {
    expect(formatOrderListAddOns({
      items: [{ productNameSnapshot: 'Nasi Lemak', quantity: 2, optionsSnapshot: [{ groupName: 'Drink', options: [{ optionName: '100 Plus', quantity: 1, unitPriceSen: 300 }] }] }],
    } as any)).toBe('100 Plus x2')
  })

  it('shows every add-on without the group prefix', () => {
    const value = formatOrderListAddOns({
      items: [{ productNameSnapshot: 'Nasi Lemak', quantity: 1, optionsSnapshot: [{ groupName: 'Add-ons', options: [
        { optionName: '+ Kuah', quantity: 1, unitPriceSen: 0 },
        { optionName: '+ Rice', quantity: 1, unitPriceSen: 0 },
        { optionName: '- Rice', quantity: 1, unitPriceSen: 0 },
      ] }] }],
    } as any)

    expect(value).toBe('+ Kuah x1; + Rice x1; Kurang nasi x1')
    expect(value).not.toContain('Add-ons:')
  })

  it('shows a dash when an order has no actual add-ons', () => {
    expect(formatOrderListAddOns({
      items: [{ productNameSnapshot: 'Nasi Lemak', quantity: 2 }],
    } as any)).toBe('-')
  })

  it('summarizes actual free and paid add-on quantities per store', () => {
    expect(summarizeOrderListAddOns([
      { productNameSnapshot: 'Noodles', quantity: 2, optionsSnapshot: [{ groupName: 'Topping', options: [{ optionName: 'Egg', quantity: 1, unitPriceSen: 300 }, { optionName: 'Nasi', quantity: 1, unitPriceSen: 0 }] }] },
      { productNameSnapshot: 'Noodles', quantity: 1, optionsSnapshot: [{ groupName: 'Topping', options: [{ optionName: 'Egg', quantity: 2, unitPriceSen: 300 }, { optionName: 'Nasi', quantity: 1, unitPriceSen: 0 }] }] },
    ])).toEqual({
      free: [{ groupName: 'Topping', optionName: 'Nasi', quantity: 3 }],
      paid: [{ groupName: 'Topping', optionName: 'Egg', quantity: 4 }],
    })
  })

  it('multiplies per-meal add-on selections by the ordered meal quantity', () => {
    expect(formatOrderListAddOns({
      items: [{ productNameSnapshot: 'Noodles', quantity: 3, optionsSnapshot: [{ groupName: 'Sauce', options: [{ optionName: 'Chili', quantity: 2, unitPriceSen: 0 }] }] }],
    } as any)).toContain('Chili x6')
  })

  it('formats actual add-on counts on the individual order PDF', () => {
    expect(formatOrderPdfAddOns({
      quantity: 3,
      optionsSnapshot: [{ groupName: 'Sauce', options: [{ optionName: 'Chili', quantity: 2, unitPriceSen: 0 }] }],
    })).toEqual(['  Sauce: Chili x6 (RM 0.00)'])
  })

  it('creates an A4 landscape order-list page', async () => {
    const pdf = await renderOrderListPdf({ organizationName: 'Wonderful', businessDate: '2026-10-24', orders: [] })
    const document = await PDFDocument.load(pdf)
    const [page] = document.getPages()

    expect(page.getWidth()).toBeGreaterThan(page.getHeight())
  })

  it('adds a separate add-on summary page when ordered add-ons exist', async () => {
    const document = await PDFDocument.load(await renderOrderListPdf({
      organizationName: 'Wonderful',
      businessDate: '2026-11-27',
      orders: [{
        orderNumber: 'ORD-ADDON-1',
        createdAt: new Date(),
        customerName: 'Customer',
        customerPhone: '0123456789',
        totalSen: 1600,
        regionName: 'UPM',
        branchName: 'K10 Morning',
        items: [{ productNameSnapshot: 'Noodles', quantity: 2, optionsSnapshot: [{ groupName: 'Topping', options: [
          { optionName: 'Egg', quantity: 1, unitPriceSen: 300 },
          { optionName: 'Sauce', quantity: 1, unitPriceSen: 0 },
        ] }] }],
      }],
    }))

    expect(document.getPageCount()).toBe(2)
  })

  it('draws the complete add-on list without an ellipsis', async () => {
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      const addOns = '+ Kuah x1; + Rice x1; Kurang nasi x1; x Capsicum x1'
      await renderOrderListPdf({
        organizationName: 'Wonderful',
        businessDate: '2026-11-27',
        orders: [{
          orderNumber: 'ORD-ADDON-COMPLETE',
          createdAt: new Date(),
          customerName: 'Customer',
          customerPhone: '0123456789',
          totalSen: 1600,
          regionName: 'UPM',
          branchName: 'K10 Morning',
          items: [{ productNameSnapshot: 'Noodles', quantity: 1, optionsSnapshot: [{ groupName: 'Add-ons', options: [
            { optionName: '+ Kuah', quantity: 1, unitPriceSen: 0 },
            { optionName: '+ Rice', quantity: 1, unitPriceSen: 0 },
            { optionName: '- Rice', quantity: 1, unitPriceSen: 0 },
            { optionName: 'x Capsicum', quantity: 1, unitPriceSen: 0 },
          ] }] }],
        }],
      })
      const drawnText = drawSpy.mock.calls.map(([text]) => String(text))
      expect(drawnText).toContain(addOns)
      expect(drawnText.some((text) => text.includes('...'))).toBe(false)
    } finally {
      drawSpy.mockRestore()
    }
  })

  it('separates downloaded order lists into lunch and dinner sections', async () => {
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      await renderOrderListPdf({
        organizationName: 'Wonderful',
        businessDate: '2026-12-30',
        orders: [{
          orderNumber: 'ORD-MIXED-PERIODS',
          createdAt: new Date(),
          customerName: 'Customer',
          customerPhone: '0123456789',
          totalSen: 1600,
          regionName: 'UPM',
          branchName: 'K10',
          items: [
            { productNameSnapshot: 'Lunch meal', quantity: 1, period: 'lunch' },
            { productNameSnapshot: 'Dinner meal', quantity: 1, period: 'dinner' },
          ],
        }],
      })
      const drawnText = drawSpy.mock.calls.map(([text]) => String(text))
      expect(drawnText.some((text) => text.includes('PERIOD: LUNCH'))).toBe(true)
      expect(drawnText.some((text) => text.includes('PERIOD: DINNER'))).toBe(true)
    } finally {
      drawSpy.mockRestore()
    }
  })

  it('combines add-on totals across stores into one region summary page', async () => {
    const orders = Array.from({ length: 20 }, (_, index) => ({
      orderNumber: `ORD-SUMMARY-${index}`,
      createdAt: new Date(),
      customerName: `Customer ${index}`,
      customerPhone: '0123456789',
      totalSen: 850,
      regionName: 'UPM',
      branchName: `Location ${index}`,
      items: [{ productNameSnapshot: 'Lunch', quantity: 1, optionsSnapshot: [{ groupName: 'Add-ons', options: [{ optionName: '+ Meat', quantity: 1, unitPriceSen: 400 }] }] }],
    }))

    const document = await PDFDocument.load(await renderOrderListPdf({ organizationName: 'Wonderful', businessDate: '2026-12-14', orders }))

    expect(document.getPageCount()).toBe(4)
  })

  it('adds a page when a region has more store cards than the grid holds', async () => {
    const orders = Array.from({ length: 13 }, (_, index) => ({
      orderNumber: `ORD-${index}`,
      createdAt: new Date(),
      customerName: 'Customer',
      customerPhone: '1',
      totalSen: 100,
      regionName: 'Central',
      branchName: `K${index}`,
      items: [],
    }))
    const document = await PDFDocument.load(await renderOrderListPdf({ organizationName: 'Wonderful', businessDate: '2026-10-24', orders }))

    expect(document.getPageCount()).toBeGreaterThan(1)
  })

  it('does not add a remark page for a historical order with a customer remark', async () => {
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      const pdf = await renderOrderListPdf({
        organizationName: 'Wonderful',
        businessDate: '2026-11-09',
        orders: [{
          orderNumber: 'ORD-REMARK-1',
          createdAt: new Date(),
          customerName: 'Alya',
          customerPhone: '0123456789',
          remark: 'Please deliver to the library entrance.',
          totalSen: 850,
          regionName: 'UPM',
          branchName: 'K10 Morning',
          items: [{ productNameSnapshot: 'Chicken rice', quantity: 1 }],
        } as any],
      })
      expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1)
      expect(drawSpy.mock.calls.map(([text]) => text).join(' ')).not.toContain('Please deliver to the library entrance.')
    } finally {
      drawSpy.mockRestore()
    }
  })

  it('omits a historical remark from the individual order PDF', async () => {
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText')
    try {
      await renderOrderPdf({
        organizationName: 'Wonderful',
        orderNumber: 'ORD-REMARK-2',
        status: 'pending',
        totalSen: 850,
        deliveryFeeSenSnapshot: 0,
        pricingRuleNameSnapshot: null,
        createdAt: new Date(),
        customerName: 'Alya',
        customerPhone: '0123456789',
        remark: 'Leave this order at the library entrance.',
        items: [{ productNameSnapshot: 'Chicken rice', unitPriceSenSnapshot: 850, quantity: 1 }],
      } as any)
      expect(drawSpy.mock.calls.map(([text]) => text).join(' ')).not.toContain('Leave this order at the library entrance.')
      expect(drawSpy.mock.calls.map(([text]) => text)).not.toContain('Customer remark')
    } finally {
      drawSpy.mockRestore()
    }
  })
})
