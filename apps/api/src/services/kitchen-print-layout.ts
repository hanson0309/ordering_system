import type { KitchenCategory, KitchenLine } from '../../../../shared/kitchen'
import { summarizeKitchenLines } from './kitchen-summary'

export interface KitchenPrintEntry {
  name: string
  category: KitchenCategory | null
  quantity: number
  unitPriceSen: number | null
}

export interface KitchenPrintOrder {
  orderId: string
  orderNumber: string
  customerName: string
  mealCount: number
  lines: KitchenLine[]
  remark: string | null
}

export interface KitchenPrintGroup {
  regionName: string | null
  branchName: string | null
  orders: KitchenPrintOrder[]
}

/** Build the print sheet from the same immutable snapshots as the dashboard. */
export function prepareKitchenPrintPeriod(lines: KitchenLine[]) {
  const panels = [new Map<string, KitchenPrintEntry>(), new Map<string, KitchenPrintEntry>(), new Map<string, KitchenPrintEntry>()]
  const groups = new Map<string, KitchenPrintGroup>()
  const orderMaps = new Map<string, Map<string, KitchenPrintOrder>>()
  const count = (panel: number, entry: KitchenPrintEntry) => {
    const key = JSON.stringify([entry.name, entry.category, entry.unitPriceSen])
    const previous = panels[panel].get(key)
    if (previous) previous.quantity += entry.quantity
    else panels[panel].set(key, { ...entry })
  }
  const validPrice = (price: number | null | undefined) => Number.isInteger(price) && price! >= 0 ? price! : null

  for (const line of lines) {
    if (line.category !== 'meal') count(2, { name: line.productName, category: line.category, quantity: line.quantity, unitPriceSen: validPrice(line.unitPriceSen) })
    for (const addon of line.addons) {
      const price = validPrice(addon.unitPriceSen)
      const boxedOrDrink = ['drink', 'meat_box', 'vegetable_box', 'tofu_box'].includes(addon.category ?? '')
      const panel = boxedOrDrink || price === null ? 2 : price === 0 ? 0 : 1
      count(panel, { name: addon.name, category: addon.category, quantity: addon.quantity, unitPriceSen: price })
    }
    // IDs keep identically named stores separate; names support older direct callers.
    const key = JSON.stringify([line.regionId ?? line.regionName, line.branchId ?? line.branchName])
    if (!groups.has(key)) {
      groups.set(key, { regionName: line.regionName, branchName: line.branchName, orders: [] })
      orderMaps.set(key, new Map())
    }
    const orders = orderMaps.get(key)!
    let order = orders.get(line.orderId)
    if (!order) {
      order = { orderId: line.orderId, orderNumber: line.orderNumber, customerName: line.customerName, mealCount: 0, lines: [], remark: line.remark }
      orders.set(line.orderId, order)
      groups.get(key)!.orders.push(order)
    }
    order.lines.push(line)
    if (line.category === 'meal') order.mealCount += line.quantity
    if (!order.remark && line.remark) order.remark = line.remark
  }
  const rows = summarizeKitchenLines(lines)
  return {
    mealCount: rows.find((row) => row.key === 'meal')?.total ?? 0,
    orderCount: new Set(lines.map((line) => line.orderId)).size,
    issueCount: lines.filter((line) => line.issues.length > 0).length,
    rows,
    panels: panels.map((panel) => [...panel.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.unitPriceSen ?? -1) - (b.unitPriceSen ?? -1))),
    groups: [...groups.values()].sort((a, b) => (a.regionName ?? '').localeCompare(b.regionName ?? '') || (a.branchName ?? '').localeCompare(b.branchName ?? '')),
  }
}
