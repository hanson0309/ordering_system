import type { KitchenCategory, KitchenLine } from '../../../../shared/kitchen'
import { summarizeKitchenLines } from './kitchen-summary'

const morningBranchOrder = [
  'k10', '图书馆', 'fpv', 'uvh', 'k17b', 'k17a', 'k17c', 'k17d', 'k14', 'k12', 'kpz上', 'kpz下', 'kc', 'kosass',
]

const afternoonBranchOrder = [
  'k10', 'kmr', 'k17d', 'k17c', 'k17a', 'k17b', 'k14', 'k12', 'k13', 'kpz上', 'kpz下', 'kc', 'kosass',
]

function normalizeBranchName(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, '').toLocaleLowerCase()
}

function branchOrderKey(value: string): string {
  const normalized = normalizeBranchName(value)
  if (['图书馆', '圖書館', '書館', '書馆', '书馆'].includes(normalized)) return '图书馆'
  if (normalized === 'kk17b') return 'k17b'
  if (normalized === 'kossas') return 'kosass'
  return normalized
}

function branchRank(branchName: string | null, period: KitchenLine['period']): number {
  const order = period === 'lunch' ? morningBranchOrder : period === 'dinner' ? afternoonBranchOrder : []
  const rank = order.indexOf(branchOrderKey(branchName ?? ''))
  return rank === -1 ? order.length : rank
}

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
}

export interface KitchenPrintGroup {
  regionName: string | null
  branchName: string | null
  orders: KitchenPrintOrder[]
}

/** Build the print sheet from the same immutable snapshots as the dashboard. */
export function prepareKitchenPrintPeriod(lines: KitchenLine[], period: KitchenLine['period'] = lines[0]?.period ?? null) {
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
      order = { orderId: line.orderId, orderNumber: line.orderNumber, customerName: line.customerName, mealCount: 0, lines: [] }
      orders.set(line.orderId, order)
      groups.get(key)!.orders.push(order)
    }
    order.lines.push(line)
    if (line.category === 'meal') order.mealCount += line.quantity
  }
  const rows = summarizeKitchenLines(lines)
  return {
    mealCount: rows.find((row) => row.key === 'meal')?.total ?? 0,
    orderCount: new Set(lines.map((line) => line.orderId)).size,
    issueCount: lines.filter((line) => line.issues.length > 0).length,
    rows,
    panels: panels.map((panel) => [...panel.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.unitPriceSen ?? -1) - (b.unitPriceSen ?? -1))),
    groups: [...groups.values()].sort((a, b) => {
      const regionOrder = (a.regionName ?? '').localeCompare(b.regionName ?? '')
      if (regionOrder !== 0) return regionOrder
      return branchRank(a.branchName, period) - branchRank(b.branchName, period)
        || (a.branchName ?? '').localeCompare(b.branchName ?? '')
    }),
  }
}
