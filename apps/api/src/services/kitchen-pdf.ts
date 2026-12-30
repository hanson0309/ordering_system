import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import { formatMalaysiaDateTime } from './order-pdf'
import { prepareKitchenPrintPeriod } from './kitchen-print-layout'
import { formatKitchenAddonDisplayName, kitchenIssueLabels, type KitchenLine, type KitchenReport, type KitchenReportLanguage } from '../../../../shared/kitchen'

/** Compact monochrome preparation sheet: period summary above three columns of store tables. */
export async function renderKitchenPdf(
  report: KitchenReport,
  fontBytes?: Uint8Array,
  language: KitchenReportLanguage = fontBytes ? 'zh' : 'en',
): Promise<Uint8Array> {
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const font = fontBytes ? await document.embedFont(fontBytes, { subset: true }) : await document.embedFont(StandardFonts.Helvetica)
  const boldFont = fontBytes ? font : await document.embedFont(StandardFonts.HelveticaBold)
  const syntheticBold = Boolean(fontBytes)
  const text = (zh: string, en: string, ms: string) => language === 'zh' ? zh : language === 'ms' ? ms : en
  const safe = (value: string) => fontBytes ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '') : value.replace(/[^\x20-\x7e\n]/g, '?')
  const width = 842, height = 595, margin = 20, bottom = 30
  const gap = 10, columnWidth = (width - margin * 2 - gap * 2) / 3
  const ink = rgb(0.12, 0.12, 0.12), gray = rgb(0.91, 0.91, 0.91), pale = rgb(0.97, 0.97, 0.97)
  const rule = rgb(0.7, 0.7, 0.7), white = rgb(1, 1, 1)
  let page = document.addPage([width, height])
  let firstPage = true
  const wrap = (value: string, maxWidth: number, size: number): string[] => {
    const result: string[] = []
    for (const paragraph of safe(value).split(/\r?\n/)) {
      let current = ''
      for (const char of paragraph) {
        if (current && boldFont.widthOfTextAtSize(current + char, size) > maxWidth) { result.push(current); current = '' }
        current += char
      }
      result.push(current)
    }
    return result
  }
  const draw = (value: string, x: number, y: number, size = 8.3, color = ink) => {
    const textValue = safe(value)
    const textFont = color === ink ? boldFont : font
    page.drawText(textValue, { x, y, size, font: textFont, color })
    if (syntheticBold && color === ink) page.drawText(textValue, { x: x + 0.22, y, size, font: textFont, color })
  }
  const box = (x: number, top: number, w: number, h: number, fill = pale) => page.drawRectangle({ x, y: top - h, width: w, height: h, color: fill })
  const line = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.35, color: rule })
  const right = (value: string, x: number, y: number, size = 8.3) => draw(value, x - boldFont.widthOfTextAtSize(safe(value), size), y, size)
  const weekdays = language === 'ms'
    ? ['AHAD', 'ISNIN', 'SELASA', 'RABU', 'KHAMIS', 'JUMAAT', 'SABTU']
    : ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']
  const weekday = weekdays[new Date(report.filters.date + 'T00:00:00Z').getUTCDay()]
  const periodTitle = (period: KitchenLine['period']) => period === 'lunch'
    ? text('LUNCH | 上午 / 午餐', 'LUNCH / MORNING', 'MAKAN TENGAH HARI / PAGI') : period === 'dinner'
      ? text('DINNER | 下午 / 晚餐', 'DINNER / AFTERNOON', 'MAKAN MALAM / PETANG') : text('UNASSIGNED | 待分时段', 'UNASSIGNED', 'BELUM DITETAPKAN')
  const periods: KitchenLine['period'][] = report.filters.period === 'all' ? ['lunch', 'dinner'] : [report.filters.period]
  if (report.lines.some((item) => !item.period)) periods.push(null)

  for (const period of periods) {
    const view = prepareKitchenPrintPeriod(report.lines.filter((item) => item.period === period), period)
    const startPage = document.getPageCount() + (firstPage ? 0 : 1)
    const newSheet = (continued = false) => {
      if (!firstPage) page = document.addPage([width, height])
      firstPage = false
      let y = height - margin
      box(margin, y, 320, 25, ink)
      draw(weekday + ' - ' + periodTitle(period), margin + 8, y - 17, 10.5, white)
      draw(formatMalaysiaDateTime(new Date(report.generatedAt)), margin + 332, y - 16, 8.4)
      const totalX = width - margin - 205
      box(totalX, y, 151, 25, ink)
      draw(text('总份数 / TOTAL PACKETS', 'TOTAL PACKETS', 'JUMLAH PEK'), totalX + 8, y - 16, 8.5, white)
      box(totalX + 151, y, 54, 25, gray)
      right(String(view.mealCount), width - margin - 9, y - 18, 15)
      y -= 38
      const scope = report.organizationName + ' / ' + (report.regionName ?? text('全部区域', 'All regions', 'Semua kawasan')) + ' / ' + (report.branchName ?? text('全部店铺', 'All stores', 'Semua kedai'))
      for (const label of wrap(report.filters.date + ' | ' + scope + ' | ' + view.orderCount + text(' 张订单', ' orders', ' pesanan') + (continued ? text(' | 续页', ' | continued', ' | sambungan') : ''), width - margin * 2, 8.4)) { draw(label, margin, y, 8.4); y -= 12 }
      const metrics = [
        ['rice_large', text('加大饭', 'Large rice (extra)', 'Nasi besar (tambah)')], ['rice_small', text('加小饭', 'Small rice (extra)', 'Nasi kecil (tambah)')],
        ['extra_meat', text('加肉', 'Extra meat', 'Daging tambahan')], ['extra_vegetable', text('加菜', 'Extra veg', 'Sayur tambahan')],
        ['meat_box', text('肉盒', 'Meat boxes', 'Kotak daging')], ['vegetable_box', text('菜盒', 'Veg boxes', 'Kotak sayur')], ['tofu_box', text('豆腐盒', 'Tofu boxes', 'Kotak tauhu')],
      ].map(([key, label]) => label + ': ' + (view.rows.find((row) => row.key === key)?.total ?? 0)).join('     |     ')
      const metricLines = wrap(metrics, width - margin * 2 - 12, 8.4)
      box(margin, y + 8, width - margin * 2, metricLines.length * 12 + 7, gray)
      metricLines.forEach((label) => { draw(label, margin + 6, y - 3, 8.4); y -= 12 })
      y -= 12
      const note = text('仅统计未取消订单；大饭、小饭已含在总份数内；加料数量为实际合计。', 'Non-cancelled orders only. Rice sizes are included in packet totals; add-on quantities are actual units.', 'Hanya pesanan yang tidak dibatalkan. Saiz nasi termasuk dalam jumlah pek; kuantiti tambahan ialah unit sebenar.')
      for (const label of wrap(note, width - margin * 2, 7.4)) { draw(label, margin, y, 7.4); y -= 10 }
      if (view.issueCount) {
        for (const label of wrap(text('注意：有 ' + view.issueCount + ' 条明细需核对，已分类总份数可能不完整。请查看带 * 的待核对明细。', 'REVIEW: ' + view.issueCount + ' lines need checking; classified packet totals may be incomplete. See * review details below.', 'SEMAK: ' + view.issueCount + ' baris perlu disemak; jumlah pek mengikut kategori mungkin tidak lengkap. Lihat butiran semakan * di bawah.'), width - margin * 2, 8)) { draw(label, margin, y, 8); y -= 11 }
      }
      return y - 3
    }

    // Unknown saved prices stay in the third panel instead of being guessed as free.
    const panelTitles = [
      text('FREE ADD-ONS / 免费加料', 'FREE ADD-ONS', 'TAMBAHAN PERCUMA'),
      text('PAID ADD-ONS / 付费加料', 'PAID ADD-ONS', 'TAMBAHAN BERBAYAR'),
      text('DRINKS & BOXES / 饮料、配菜及其他', 'DRINKS, BOXES & OTHER', 'MINUMAN, KOTAK & LAIN-LAIN'),
    ]
    const panelRows = view.panels.map((entries) => entries.length ? entries.flatMap((entry) => {
      const price = entry.unitPriceSen === null ? text(' / 价格未记录', ' / price unknown', ' / harga tidak diketahui') : entry.unitPriceSen > 0 ? ' -> RM' + (entry.unitPriceSen / 100).toFixed(2) : ''
      const label = (entry.category === 'other' ? formatKitchenAddonDisplayName(entry.name, language) : entry.name) + price + (entry.category === null ? text(' *待归类', ' *unclassified', ' *belum dikelaskan') : '')
      return wrap(label, columnWidth - 40, 8.3).map((value, index) => ({ label: value, quantity: index === 0 ? String(entry.quantity) : '' }))
    }) : [{ label: text('无', 'None', 'Tiada'), quantity: '0' }])
    const perSummaryPage = 22
    const summaryPages = Math.max(...panelRows.map((rows) => Math.ceil(rows.length / perSummaryPage)))
    let y = 0
    for (let summaryPage = 0; summaryPage < summaryPages; summaryPage++) {
      y = newSheet(summaryPage > 0)
      if (summaryPages > 1) { draw(text('汇总部分 ', 'Summary part ', 'Bahagian ringkasan ') + (summaryPage + 1) + ' / ' + summaryPages, margin, y, 8); y -= 13 }
      const chunks = panelRows.map((rows) => rows.slice(summaryPage * perSummaryPage, (summaryPage + 1) * perSummaryPage))
      const rowCount = Math.max(1, ...chunks.map((rows) => rows.length))
      const tableHeight = 17 + rowCount * 12
      chunks.forEach((rows, column) => {
        const x = margin + column * (columnWidth + gap)
        box(x, y, columnWidth, tableHeight, pale)
        box(x, y, columnWidth, 17, ink)
        draw(panelTitles[column], x + 5, y - 12, 8.2, white)
        rows.forEach((row, index) => {
          const baseline = y - 17 - (index + 1) * 12 + 3
          draw(row.label, x + 5, baseline, 8.3)
          right(row.quantity, x + columnWidth - 6, baseline, 8.3)
          line(x, baseline - 4, x + columnWidth, baseline - 4)
        })
        page.drawRectangle({ x, y: y - tableHeight, width: columnWidth, height: tableHeight, borderWidth: 0.35, borderColor: rule })
      })
      y -= tableHeight + 15
      if (summaryPage < summaryPages - 1) draw(text('汇总接下页；店铺明细在本时段汇总之后。', 'Summary continues on the next page; store details follow the summary.', 'Ringkasan bersambung di halaman seterusnya; butiran kedai menyusul.'), margin, y, 8)
    }

    let column = 0
    let columnTop = y
    let cursor = y
    let columnCursors = [y, y, y]
    const advanceColumn = () => {
      columnCursors[column] = bottom
      if (Math.max(...columnCursors) - bottom < 45) {
        columnTop = newSheet(true)
        draw(text('完整加料汇总见本时段第 ', 'Complete add-on summary starts on page ', 'Ringkasan tambahan lengkap bermula di halaman ') + startPage + text(' 页。续页总份数不重复相加。', '. Do not add repeated period totals.', '. Jangan tambah semula jumlah pada halaman sambungan.'), margin, columnTop, 7.5)
        columnTop -= 17
        columnCursors = [columnTop, columnTop, columnTop]
      }
      column = columnCursors.indexOf(Math.max(...columnCursors))
      cursor = columnCursors[column]
    }
    if (!view.groups.length) draw(text('本时段没有订单。', 'No orders for this period.', 'Tiada pesanan untuk waktu ini.'), margin, cursor - 8, 9)

    for (const group of view.groups) {
      column = columnCursors.indexOf(Math.max(...columnCursors))
      cursor = columnCursors[column]
      const rail = 14, nameWidth = 53, quantityWidth = 29, detailsWidth = columnWidth - rail - nameWidth - quantityWidth
      const fontSize = 8.2, lineHeight = 10.7, padding = 4
      const rows = group.orders.map((order) => {
        const details: string[] = []
        for (const item of order.lines) {
          for (const addon of item.addons) details.push(formatKitchenAddonDisplayName(addon.name, language) + ' x ' + addon.quantity)
          if (item.issues.length) details.push('* ' + item.issues.map((issue) => kitchenIssueLabels[issue]?.[language] ?? issue).join('; '))
        }
        return {
          quantity: String(order.mealCount),
          names: wrap(order.customerName, nameWidth - padding * 2, fontSize),
          details: details.flatMap((value) => wrap(value, detailsWidth - padding * 2, fontSize)),
        }
      })
      let rowIndex = 0, offset = 0, part = 0
      while (rowIndex < rows.length) {
        const title = (group.regionName ?? '-') + ' / ' + (group.branchName ?? '-') + (part ? text('（续）', ' (cont.)', ' (samb.)') : '')
        const titleLines = wrap(title, columnWidth - 10, 8.5)
        const titleHeight = titleLines.length * 11 + 6
        const headerHeight = titleHeight + 16
        if (cursor - bottom < headerHeight + 45) { advanceColumn(); continue }
        const x = margin + column * (columnWidth + gap)
        box(x, cursor, columnWidth, titleHeight, gray)
        titleLines.forEach((label, index) => draw(label, x + 5, cursor - 11 - index * 11, 8.5))
        cursor -= titleHeight
        const gridX = x + rail
        box(gridX, cursor, columnWidth - rail, 16, ink)
        draw(text('姓名 Name', 'Name', 'Nama'), gridX + padding, cursor - 11, 7.8, white)
        draw(text('份数', 'Packet', 'Pek'), gridX + nameWidth + 3, cursor - 11, 7.2, white)
        draw(text('Add-Ons / 加料', 'Add-Ons', 'Tambahan'), gridX + nameWidth + quantityWidth + padding, cursor - 11, 7.8, white)
        cursor -= 16
        const bodyTop = cursor
        let rowNumber = 0
        while (rowIndex < rows.length) {
          const row = rows[rowIndex]
          const length = Math.max(row.names.length, row.details.length, 1)
          const available = Math.floor((cursor - bottom - padding * 2) / lineHeight)
          if (available < 1) break
          const remaining = length - offset
          // Keep a short row together; split long order details with visible continuation markers.
          if (offset === 0 && available < remaining && available < 3) break
          const take = Math.min(remaining, available)
          const rowHeight = take * lineHeight + padding * 2
          box(gridX, cursor, columnWidth - rail, rowHeight, rowNumber % 2 ? white : pale)
          const nameLines = offset < row.names.length ? row.names.slice(offset, offset + take) : row.names.slice(0, take)
          nameLines.forEach((value, index) => draw(value, gridX + padding, cursor - padding - fontSize - index * lineHeight, fontSize))
          const qty = offset === 0 ? row.quantity : text('续', 'cont.', 'samb.')
          const qtyX = gridX + nameWidth + (quantityWidth - font.widthOfTextAtSize(safe(qty), 8)) / 2
          draw(qty, qtyX, cursor - padding - fontSize, 8)
          row.details.slice(offset, offset + take).forEach((value, index) => draw(value, gridX + nameWidth + quantityWidth + padding, cursor - padding - fontSize - index * lineHeight, fontSize))
          cursor -= rowHeight
          line(gridX, cursor, x + columnWidth, cursor)
          offset += take
          rowNumber++
          if (offset >= length) { rowIndex++; offset = 0 }
          else break
        }
        const bodyHeight = Math.min(bodyTop - bottom, Math.max(65, bodyTop - cursor))
        cursor = bodyTop - bodyHeight
        box(x, bodyTop, rail, bodyHeight, ink)
        const branch = group.branchName ?? text('未指定', 'Unknown', 'Tidak diketahui')
        const verticalLabel = font.widthOfTextAtSize(safe(branch), 8) <= bodyHeight - 8 ? branch : text('店铺', 'STORE', 'KEDAI')
        page.drawText(safe(verticalLabel), { x: x + 10.5, y: cursor + 4, size: 8, font, color: white, rotate: degrees(90) })
        for (const edge of [gridX, gridX + nameWidth, gridX + nameWidth + quantityWidth, x + columnWidth]) line(edge, bodyTop, edge, cursor)
        line(gridX, cursor, x + columnWidth, cursor)
        cursor -= 10
        part++
        if (rowIndex < rows.length) advanceColumn()
      }
      columnCursors[column] = cursor
    }
  }
  const pages = document.getPages()
  pages.forEach((p, index) => {
    const footer = safe(text('备餐单 | 各时段分开统计 | 续页勿重复相加', 'KITCHEN PREPARATION | Separate periods | Do not add repeated totals', 'PERSEDIAAN DAPUR | Asingkan waktu hidangan | Jangan tambah jumlah berulang'))
    p.drawText(footer, { x: margin, y: 14, size: 7, font: boldFont, color: ink })
    if (syntheticBold) p.drawText(footer, { x: margin + 0.22, y: 14, size: 7, font: boldFont, color: ink })
    p.drawText((index + 1) + ' / ' + pages.length, { x: width - 52, y: 14, size: 8, font: boldFont, color: ink })
  })
  return document.save()
}
