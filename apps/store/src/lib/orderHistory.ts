import type { CreateOrderResponse } from './api'

const MAX_ORDER_HISTORY = 50

export interface OrderHistoryRecord extends CreateOrderResponse {
  tenantSlug: string
  regionSlug: string
  locationSlug: string
  savedAt: string
}

function storageKey(tenantSlug: string) {
  return `order-history:v1:${tenantSlug}`
}

export function getOrderHistory(tenantSlug: string): OrderHistoryRecord[] {
  if (!tenantSlug) return []
  try {
    const raw = localStorage.getItem(storageKey(tenantSlug))
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter((item): item is OrderHistoryRecord => Boolean(item && typeof item.orderId === 'string' && typeof item.orderNumber === 'string'))
      : []
  } catch {
    return []
  }
}

export function saveOrderHistory(tenantSlug: string, order: CreateOrderResponse, location: { regionSlug: string; locationSlug: string }) {
  if (!tenantSlug || !location.regionSlug || !location.locationSlug) return
  const record: OrderHistoryRecord = {
    ...order,
    tenantSlug,
    regionSlug: location.regionSlug,
    locationSlug: location.locationSlug,
    savedAt: new Date().toISOString(),
  }
  const next = [record, ...getOrderHistory(tenantSlug).filter((item) => item.orderId !== order.orderId)].slice(0, MAX_ORDER_HISTORY)
  try {
    localStorage.setItem(storageKey(tenantSlug), JSON.stringify(next))
  } catch {
    // Storage failure must not block an otherwise successful order submission.
  }
}

export function clearOrderHistory(tenantSlug: string) {
  if (!tenantSlug) return
  try { localStorage.removeItem(storageKey(tenantSlug)) } catch { /* storage may be unavailable */ }
}
