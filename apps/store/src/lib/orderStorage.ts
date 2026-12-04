import type { CreateOrderResponse } from './api'
import { normalizePhone } from '../../../../shared/contact'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type Contact = { name: string; phone: string }
const contactKey = (tenant: string) => `ordering:contact:v1:${tenant}`
const confirmationKey = (path: string, id: string) => `ordering:confirmation:v1:${path}:${id}`

export function readContact(tenant: string, storage?: StorageLike): Contact | null {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(contactKey(tenant)) ?? 'null')
    return value && typeof value.name === 'string' && value.name.trim() && typeof value.phone === 'string' && normalizePhone(value.phone)
      ? { name: value.name, phone: value.phone } : null
  } catch { return null }
}
/** Pass null on opt-out. Merely typing details never persists them. */
export function saveContact(tenant: string, contact: Contact | null, storage?: StorageLike) {
  try {
    const target = storage ?? localStorage
    if (contact) target.setItem(contactKey(tenant), JSON.stringify(contact))
    else target.removeItem(contactKey(tenant))
  } catch { /* optional convenience; checkout continues */ }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const money = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
const nullableString = (value: unknown) => value === null || typeof value === 'string'
export function isConfirmation(value: unknown, orderId: string): value is CreateOrderResponse {
  if (!record(value) || value.orderId !== orderId || typeof value.orderNumber !== 'string' || typeof value.status !== 'string'
    || !money(value.totalSen) || !money(value.deliveryFeeSen) || !nullableString(value.pricingRuleName) || !record(value.summary)) return false
  const summary = value.summary
  if (typeof summary.location !== 'string' || !nullableString(summary.region) || !nullableString(summary.remark)
    || (summary.customer !== null && (!record(summary.customer) || typeof summary.customer.name !== 'string' || typeof summary.customer.phone !== 'string'))
    || !Array.isArray(summary.items) || !summary.items.length) return false
  return summary.items.every((item) => record(item) && typeof item.name === 'string' && Number.isInteger(item.quantity) && (item.quantity as number) > 0
    && money(item.basePriceSen) && money(item.unitPriceSen) && nullableString(item.serviceDate)
    && (item.servicePeriod === null || item.servicePeriod === 'lunch' || item.servicePeriod === 'dinner')
    && Array.isArray(item.addons) && item.addons.every((addon) => record(addon) && typeof addon.name === 'string' && typeof addon.groupName === 'string'
      && Number.isInteger(addon.quantity) && (addon.quantity as number) > 0 && money(addon.unitPriceSen)))
}
export function saveConfirmation(path: string, order: CreateOrderResponse, storage?: StorageLike) {
  try { (storage ?? sessionStorage).setItem(confirmationKey(path, order.orderId), JSON.stringify(order)) } catch { /* router state still works */ }
}
export function readConfirmation(path: string, orderId: string, storage?: StorageLike): CreateOrderResponse | null {
  try {
    const value: unknown = JSON.parse((storage ?? sessionStorage).getItem(confirmationKey(path, orderId)) ?? 'null')
    return isConfirmation(value, orderId) ? value : null
  } catch { return null }
}
