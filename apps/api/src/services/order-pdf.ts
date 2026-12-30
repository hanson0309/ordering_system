import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import { formatKitchenAddonDisplayName } from '../../../../shared/kitchen'

export const ORDER_PDF_FONT_KEY = 'system/fonts/Deng.ttf'

export interface OrderPdfData {
  organizationName: string
  orderNumber: string
  status: string
  totalSen: number
  deliveryFeeSenSnapshot: number
  pricingRuleNameSnapshot: string | null
  createdAt: Date
  customerName: string
  customerPhone: string
  items: Array<{
    productNameSnapshot: string
    unitPriceSenSnapshot: number
    quantity: number
    optionsSnapshot?: Array<{
      groupName: string
      options: Array<{ optionName: string; quantity: number; unitPriceSen: number }>
    }> | null
  }>
}

export function pdfText(value: string): string {
  return value
}

function fallbackPdfText(value: string): string {
  return value.normalize('NFKD').replace(/[^\x20-\x7e]/g, '?')
}

export function formatMalaysiaDateTime(value: Date): string {
  const local = new Date(value.getTime() + 8 * 60 * 60 * 1000)
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}-${String(local.getUTCDate()).padStart(2, '0')} ${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}:${String(local.getUTCSeconds()).padStart(2, '0')} MYT`
}

export async function loadOrderPdfFont(bucket: R2Bucket): Promise<Uint8Array | undefined> {
  const object = await bucket.get(ORDER_PDF_FONT_KEY)
  return object ? new Uint8Array(await object.arrayBuffer()) : undefined
}

interface PdfRenderOptions {
  fontBytes?: Uint8Array
}

async function createFonts(document: PDFDocument, fontBytes?: Uint8Array) {
  if (fontBytes) {
    document.registerFontkit(fontkit)
    const font = await document.embedFont(fontBytes, { subset: true })
    return { regular: font, bold: font }
  }
  return {
    regular: await document.embedFont(StandardFonts.Helvetica),
    bold: await document.embedFont(StandardFonts.HelveticaBold),
  }
}

function money(sen: number): string {
  return `RM ${(sen / 100).toFixed(2)}`
}

export function formatOrderPdfAddOns(item: OrderPdfData['items'][number]): string[] {
  return (item.optionsSnapshot ?? []).filter((group) => group.options.length > 0).map((group) =>
    `  ${group.groupName}: ${group.options.map((option) => `${option.optionName} x${option.quantity * item.quantity} (${money(option.unitPriceSen)})`).join(', ')}`,
  )
}

export async function renderOrderPdf(data: OrderPdfData, options: PdfRenderOptions = {}): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  const { regular, bold } = await createFonts(document, options.fontBytes)
  const pageWidth = 595
  const pageHeight = 842
  const margin = 44
  let page = document.addPage([pageWidth, pageHeight])
  let y = pageHeight - margin

  const addPageIfNeeded = (height: number) => {
    if (y - height < margin) {
      page = document.addPage([pageWidth, pageHeight])
      y = pageHeight - margin
    }
  }
  const draw = (text: string, x: number, size: number, font = regular, color = rgb(0.12, 0.16, 0.23)) => {
    page.drawText(options.fontBytes ? pdfText(text) : fallbackPdfText(text), { x, y, size, font, color })
  }

  draw(data.organizationName, margin, 20, bold, rgb(0.05, 0.08, 0.14))
  y -= 29
  draw('Order receipt', margin, 11, regular, rgb(0.38, 0.42, 0.5))
  y -= 28
  page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 1, color: rgb(0.85, 0.87, 0.9) })
  y -= 27

  draw(`Order: ${data.orderNumber}`, margin, 11, bold)
  draw(`Status: ${data.status}`, pageWidth - margin - 130, 11, regular)
  y -= 19
  draw(`Created: ${formatMalaysiaDateTime(data.createdAt)}`, margin, 10, regular, rgb(0.38, 0.42, 0.5))
  y -= 29

  draw('Customer', margin, 11, bold)
  y -= 17
  draw(pdfText(data.customerName), margin, 10)
  y -= 15
  draw(pdfText(data.customerPhone), margin, 10, regular, rgb(0.38, 0.42, 0.5))
  y -= 30

  draw('Items', margin, 11, bold)
  y -= 20
  draw('Product', margin, 9, bold, rgb(0.38, 0.42, 0.5))
  draw('Qty', 390, 9, bold, rgb(0.38, 0.42, 0.5))
  draw('Amount', 460, 9, bold, rgb(0.38, 0.42, 0.5))
  y -= 14
  page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.5, color: rgb(0.85, 0.87, 0.9) })
  y -= 18

  for (const item of data.items) {
    const addonRows = item.optionsSnapshot?.reduce((sum, group) => sum + (group.options.length ? 1 : 0), 0) ?? 0
    addPageIfNeeded(30 + addonRows * 13)
    draw(item.productNameSnapshot, margin, 10)
    draw(String(item.quantity), 390, 10)
    draw(money(item.unitPriceSenSnapshot * item.quantity), 460, 10)
    y -= 20
    for (const addonLine of formatOrderPdfAddOns(item)) {
      draw(addonLine, margin, 8, regular, rgb(0.38, 0.42, 0.5))
      y -= 13
    }
  }

  addPageIfNeeded(66)
  y -= 8
  if (data.deliveryFeeSenSnapshot > 0) {
    draw(`Delivery fee${data.pricingRuleNameSnapshot ? ` (${data.pricingRuleNameSnapshot})` : ''}`, 330, 10, regular, rgb(0.38, 0.42, 0.5))
    draw(money(data.deliveryFeeSenSnapshot), 460, 10)
    y -= 18
  }
  page.drawLine({ start: { x: 350, y }, end: { x: pageWidth - margin, y }, thickness: 1, color: rgb(0.75, 0.78, 0.83) })
  y -= 23
  draw('Total', 390, 12, bold)
  draw(money(data.totalSen), 460, 12, bold, rgb(0.05, 0.08, 0.14))
  y -= 45
  draw('Generated by Ordering System', margin, 9, regular, rgb(0.55, 0.58, 0.64))

  return document.save()
}

export interface OrderListPdfRow {
  orderNumber: string
  createdAt: Date
  customerName: string
  customerPhone: string
  totalSen: number
  regionName: string | null
  branchName: string | null
  items: Array<{
    productNameSnapshot: string
    quantity: number
    period?: 'lunch' | 'dinner' | null
    optionsSnapshot?: Array<{ groupName: string; options: Array<{ optionName: string; quantity: number; unitPriceSen: number }> }> | null
  }>
}

export interface OrderListAddonSummaryRow {
  groupName: string
  optionName: string
  quantity: number
}

export function summarizeOrderListAddOns(items: OrderListPdfRow['items']): { free: OrderListAddonSummaryRow[]; paid: OrderListAddonSummaryRow[] } {
  const free = new Map<string, OrderListAddonSummaryRow>()
  const paid = new Map<string, OrderListAddonSummaryRow>()
  for (const item of items) {
    for (const group of item.optionsSnapshot ?? []) {
      for (const option of group.options) {
        const bucket = option.unitPriceSen > 0 ? paid : free
        const key = `${group.groupName}\u0000${option.optionName}`
        const current = bucket.get(key) ?? { groupName: group.groupName, optionName: option.optionName, quantity: 0 }
        current.quantity += option.quantity * item.quantity
        bucket.set(key, current)
      }
    }
  }
  const sort = (rows: Map<string, OrderListAddonSummaryRow>) => [...rows.values()].sort((a, b) => a.groupName.localeCompare(b.groupName) || a.optionName.localeCompare(b.optionName))
  return { free: sort(free), paid: sort(paid) }
}

export interface RegionOrderListGroup {
  name: string
  stores: Array<{
    name: string
    orders: OrderListPdfRow[]
  }>
}

export function groupOrderListRows(rows: OrderListPdfRow[]): RegionOrderListGroup[] {
  const regionsByName = new Map<string, Map<string, OrderListPdfRow[]>>()

  for (const row of rows) {
    const regionName = row.regionName ?? 'Unassigned region'
    const storeName = row.branchName ?? 'General'
    const storesByName = regionsByName.get(regionName) ?? new Map<string, OrderListPdfRow[]>()
    storesByName.set(storeName, [...(storesByName.get(storeName) ?? []), row])
    regionsByName.set(regionName, storesByName)
  }

  return [...regionsByName].map(([name, storesByName]) => ({
    name,
    stores: [...storesByName].map(([storeName, orders]) => ({ name: storeName, orders })),
  }))
}

export function formatOrderListAddOns(order: Pick<OrderListPdfRow, 'items'>): string {
  const addons = order.items.flatMap((item) => item.optionsSnapshot?.flatMap((group) =>
    group.options.map((option) => {
      const optionName = option.optionName.trim().replace(/\s+/g, ' ')
      const displayName = /^(?:[+\-]\s*|x\s+)/i.test(optionName)
        ? formatKitchenAddonDisplayName(optionName, 'ms')
        : optionName
      return `${displayName} x${option.quantity * item.quantity}`
    }),
  ) ?? [])
  return addons.join('; ') || '-'
}

type OrderListPeriod = 'lunch' | 'dinner' | 'unknown'

function orderListPeriodLabel(period: OrderListPeriod): string {
  if (period === 'lunch') return 'LUNCH / 午餐'
  if (period === 'dinner') return 'DINNER / 晚餐'
  return 'UNASSIGNED / 未分时段'
}

function splitOrderListRowsByPeriod(rows: OrderListPdfRow[]): Array<{ period: OrderListPeriod; orders: OrderListPdfRow[] }> {
  const buckets = new Map<OrderListPeriod, OrderListPdfRow[]>()
  for (const order of rows) {
    const itemsByPeriod = new Map<OrderListPeriod, OrderListPdfRow['items']>()
    for (const item of order.items) {
      const period = item.period === 'lunch' || item.period === 'dinner' ? item.period : 'unknown'
      itemsByPeriod.set(period, [...(itemsByPeriod.get(period) ?? []), item])
    }
    if (!itemsByPeriod.size) itemsByPeriod.set('unknown', [])
    for (const [period, items] of itemsByPeriod) {
      const bucket = buckets.get(period) ?? []
      bucket.push({ ...order, items })
      buckets.set(period, bucket)
    }
  }
  return (['lunch', 'dinner', 'unknown'] as OrderListPeriod[])
    .filter((period) => buckets.has(period))
    .map((period) => ({ period, orders: buckets.get(period)! }))
}

export async function renderOrderListPdf(data: { organizationName: string; businessDate: string; orders: OrderListPdfRow[] }, options: PdfRenderOptions = {}): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  const { regular, bold } = await createFonts(document, options.fontBytes)
  const pageWidth = 842
  const pageHeight = 595
  const margin = 28
  const columnCount = 4
  const rowCount = 2
  const cardGap = 10
  const cardHeight = 205
  const cardsPerPage = columnCount * rowCount
  const cardWidth = (pageWidth - margin * 2 - cardGap * (columnCount - 1)) / columnCount
  const muted = rgb(0.38, 0.42, 0.5)
  const dark = rgb(0.12, 0.12, 0.12)
  const cardFill = rgb(1, 0.91, 0.62)
  const gridLine = rgb(0.9, 0.83, 0.59)
  const textColor = rgb(0.08, 0.1, 0.14)
  const syntheticBold = Boolean(options.fontBytes)
  const safeText = (value: string) => options.fontBytes ? pdfText(value) : fallbackPdfText(value)
  const truncate = (value: string, maxWidth: number, size: number, font = regular) => {
    const text = safeText(value)
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return text
    const suffix = '...'
    let end = text.length
    while (end > 0 && font.widthOfTextAtSize(`${text.slice(0, end)}${suffix}`, size) > maxWidth) end -= 1
    return end > 0 ? `${text.slice(0, end)}${suffix}` : suffix
  }
  const draw = (page: ReturnType<PDFDocument['addPage']>, text: string, x: number, y: number, size: number, font = regular, color = textColor, maxWidth?: number) => {
    const value = maxWidth === undefined ? safeText(text) : truncate(text, maxWidth, size, font)
    page.drawText(value, { x, y, size, font, color })
    if (syntheticBold && font === bold) page.drawText(value, { x: x + 0.22, y, size, font, color })
  }
  const drawFitted = (page: ReturnType<PDFDocument['addPage']>, text: string, x: number, y: number, size: number, font = regular, color = textColor, maxWidth?: number) => {
    const value = safeText(text)
    if (maxWidth === undefined || font.widthOfTextAtSize(value, size) <= maxWidth) {
      page.drawText(value, { x, y, size, font, color })
      if (syntheticBold && font === bold) page.drawText(value, { x: x + 0.22, y, size, font, color })
      return
    }
    let fittedSize = size
    while (fittedSize > 2.8 && font.widthOfTextAtSize(value, fittedSize) > maxWidth) fittedSize -= 0.2
    page.drawText(value, { x, y, size: fittedSize, font, color })
    if (syntheticBold && font === bold) page.drawText(value, { x: x + 0.22, y, size: fittedSize, font, color })
  }
  const labelWidth = 17
  const contentWidth = cardWidth - labelWidth
  const headerHeight = 17
  const nameWidth = 46
  const packetWidth = 29
  const addOnsWidth = contentWidth - nameWidth - packetWidth
  const drawPageHeader = (page: ReturnType<PDFDocument['addPage']>, regionName: string, pageNumber: number, period: OrderListPeriod, totalOrders: number) => {
    draw(page, data.organizationName, margin, pageHeight - margin - 2, 18, bold, textColor, 360)
    draw(page, `Order dispatch - ${data.businessDate}`, margin, pageHeight - margin - 24, 10, regular, muted, 330)
    const totalText = `TOTAL ORDERS: ${totalOrders}`
    draw(page, totalText, pageWidth - margin - bold.widthOfTextAtSize(totalText, 11), pageHeight - margin - 15, 11, bold, dark)
    page.drawLine({ start: { x: margin, y: pageHeight - margin - 34 }, end: { x: pageWidth - margin, y: pageHeight - margin - 34 }, thickness: 1, color: rgb(0.73, 0.75, 0.79) })
    draw(page, `REGION: ${regionName}`, margin, pageHeight - margin - 55, 11, bold, dark, pageWidth - margin * 2 - 285)
    draw(page, `PERIOD: ${orderListPeriodLabel(period)}`, margin + 250, pageHeight - margin - 55, 10, bold, dark, 220)
    draw(page, `Page ${pageNumber}`, pageWidth - margin - 44, pageHeight - margin - 55, 9, regular, muted)
  }

  const drawCard = (page: ReturnType<PDFDocument['addPage']>, storeName: string, ordersInCard: OrderListPdfRow[], column: number, row: number) => {
    const x = margin + column * (cardWidth + cardGap)
    const top = pageHeight - margin - 74 - row * (cardHeight + cardGap)
    const y = top - cardHeight
    const contentX = x + labelWidth
    const headerY = y + cardHeight - headerHeight

    page.drawRectangle({ x, y, width: cardWidth, height: cardHeight, color: cardFill, borderColor: gridLine, borderWidth: 0.5 })
    page.drawRectangle({ x, y, width: labelWidth, height: cardHeight, color: dark })
    const verticalName = truncate(storeName, cardHeight - 12, 8, bold)
    page.drawText(verticalName, { x: x + 5, y: y + 6, size: 8, font: bold, color: rgb(1, 1, 1), rotate: degrees(90) })
    page.drawRectangle({ x: contentX, y: headerY, width: contentWidth, height: headerHeight, color: dark })

    draw(page, 'Name', contentX + 3, headerY + 4, 7, bold, rgb(1, 1, 1), nameWidth - 6)
    draw(page, 'Packet', contentX + nameWidth + 2, headerY + 4, 7, bold, rgb(1, 1, 1), packetWidth - 4)
    draw(page, 'Add-Ons', contentX + nameWidth + packetWidth + 3, headerY + 4, 7, bold, rgb(1, 1, 1), addOnsWidth - 6)

    let cursor = headerY
    for (const order of ordersInCard) {
      const rowHeight = 13
      const rowY = cursor - rowHeight
      const packetCount = order.items.reduce((total, item) => total + item.quantity, 0)
      drawFitted(page, order.customerName, contentX + 3, cursor - 10, 7, bold, textColor, nameWidth - 6)
      draw(page, String(packetCount), contentX + nameWidth + 9, cursor - 10, 7, bold, textColor)
      drawFitted(page, formatOrderListAddOns(order), contentX + nameWidth + packetWidth + 3, cursor - 10, 7, bold, textColor, addOnsWidth - 6)
      page.drawLine({ start: { x: contentX, y: rowY }, end: { x: x + cardWidth, y: rowY }, thickness: 0.35, color: gridLine })
      page.drawLine({ start: { x: contentX + nameWidth, y: rowY }, end: { x: contentX + nameWidth, y: cursor }, thickness: 0.35, color: gridLine })
      page.drawLine({ start: { x: contentX + nameWidth + packetWidth, y: rowY }, end: { x: contentX + nameWidth + packetWidth, y: cursor }, thickness: 0.35, color: gridLine })
      cursor = rowY
    }
    for (const edge of [contentX, contentX + nameWidth, contentX + nameWidth + packetWidth, x + cardWidth]) {
      page.drawLine({ start: { x: edge, y: headerY }, end: { x: edge, y }, thickness: 0.35, color: gridLine })
    }
  }

  const drawAddonSummary = (regionName: string, orders: OrderListPdfRow[], period: OrderListPeriod) => {
    const summary = summarizeOrderListAddOns(orders.flatMap((order) => order.items))
    if (!summary.free.length && !summary.paid.length) return
    const rowsPerColumn = 30
    const pageCount = Math.max(Math.ceil(summary.free.length / rowsPerColumn), Math.ceil(summary.paid.length / rowsPerColumn))
    for (let index = 0; index < pageCount; index += 1) {
      pageNumber += 1
      const page = document.addPage([pageWidth, pageHeight])
      drawPageHeader(page, regionName, pageNumber, period, orders.length)
      draw(page, 'ADD-ON SUMMARY - ALL STORES', margin, pageHeight - margin - 82, 11, bold, dark, pageWidth - margin * 2)
      const top = pageHeight - margin - 106
      const gap = 18
      const columnWidth = (pageWidth - margin * 2 - gap) / 2
      const drawColumn = (title: string, rows: OrderListAddonSummaryRow[], columnIndex: number) => {
        const x = margin + columnIndex * (columnWidth + gap)
        const slice = rows.slice(index * rowsPerColumn, (index + 1) * rowsPerColumn)
        page.drawRectangle({ x, y: top - 19, width: columnWidth, height: 19, color: dark })
        draw(page, title, x + 7, top - 13, 9, bold, rgb(1, 1, 1), columnWidth - 14)
        slice.forEach((entry, rowIndex) => {
          const rowY = top - 34 - rowIndex * 13
          const optionName = entry.optionName.trim().replace(/\s+/g, ' ')
          const displayName = /^(?:[+\-]\s*|x\s+)/i.test(optionName)
            ? formatKitchenAddonDisplayName(optionName, 'ms')
            : optionName
          drawFitted(page, displayName, x + 7, rowY, 8, bold, textColor, columnWidth - 45)
          draw(page, String(entry.quantity), x + columnWidth - 30, rowY, 8, bold, textColor, 23)
          page.drawLine({ start: { x, y: rowY - 4 }, end: { x: x + columnWidth, y: rowY - 4 }, thickness: 0.3, color: gridLine })
        })
        if (slice.length === 0) draw(page, '-', x + 7, top - 35, 8, regular, muted)
      }
      drawColumn('FREE ADD-ONS', summary.free, 0)
      drawColumn('PAID ADD-ONS', summary.paid, 1)
    }
  }

  const periodSections = splitOrderListRowsByPeriod(data.orders)
  if (periodSections.length === 0) {
    const page = document.addPage([pageWidth, pageHeight])
    drawPageHeader(page, 'No region', 1, 'unknown', 0)
    draw(page, 'No pending orders', margin, pageHeight - margin - 88, 11, regular, muted)
  }

  let pageNumber = 0
  for (const section of periodSections) {
    const groups = groupOrderListRows(section.orders)
    for (const group of groups) {
      drawAddonSummary(group.name, group.stores.flatMap((store) => store.orders), section.period)
      const cards = group.stores.flatMap((store) => {
        const cardsForStore: Array<{ name: string; orders: OrderListPdfRow[] }> = []
        let current: OrderListPdfRow[] = []
        let usedHeight = 0
        for (const order of store.orders) {
          const height = 13
          if (current.length && usedHeight + height > cardHeight - headerHeight) {
            cardsForStore.push({ name: store.name, orders: current })
            current = []
            usedHeight = 0
          }
          current.push(order)
          usedHeight += height
        }
        if (current.length) cardsForStore.push({ name: store.name, orders: current })
        return cardsForStore
      })

      for (let start = 0; start < cards.length; start += cardsPerPage) {
        pageNumber += 1
        const page = document.addPage([pageWidth, pageHeight])
        drawPageHeader(page, group.name, pageNumber, section.period, section.orders.length)
        for (const [index, card] of cards.slice(start, start + cardsPerPage).entries()) {
          drawCard(page, card.name, card.orders, index % columnCount, Math.floor(index / columnCount))
        }
      }
    }
  }

  return document.save()
}
