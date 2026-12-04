import { describe, expect, it } from 'vitest'
import { readContact, saveContact, readConfirmation, saveConfirmation } from './orderStorage'
import type { CreateOrderResponse } from './api'

const memory = () => {
  const entries = new Map<string, string>()
  return { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value) }, removeItem: (key: string) => { entries.delete(key) } }
}
const order: CreateOrderResponse = { orderId: 'order-1', orderNumber: 'ORD-1', status: 'pending', totalSen: 850, deliveryFeeSen: 0, pricingRuleName: null, summary: { location: 'K10', region: 'UPM', customer: { name: 'LXM', phone: '0123456789' }, remark: null, items: [{ name: 'Lunch', quantity: 1, basePriceSen: 850, unitPriceSen: 850, serviceDate: '2026-12-04', servicePeriod: 'lunch', addons: [] }] } }
describe('checkout storage', () => {
  it('remembers contact only when supplied and clears it on opt-out, scoped to tenant', () => {
    const storage = memory()
    expect(readContact('a', storage)).toBeNull()
    saveContact('a', { name: 'LXM', phone: '0123456789' }, storage)
    expect(readContact('a', storage)?.name).toBe('LXM')
    expect(readContact('b', storage)).toBeNull()
    saveContact('a', null, storage)
    expect(readContact('a', storage)).toBeNull()
  })
  it('restores a confirmation only for the matching location and order', () => {
    const storage = memory()
    saveConfirmation('a/upm/k10', order, storage)
    expect(readConfirmation('a/upm/k10', 'order-1', storage)).toEqual(order)
    expect(readConfirmation('a/upm/k11', 'order-1', storage)).toBeNull()
    expect(readConfirmation('a/upm/k10', 'order-2', storage)).toBeNull()
  })
  it('does not block ordering when browser storage is denied or malformed', () => {
    const denied = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
    expect(readContact('a', denied)).toBeNull()
    expect(() => saveContact('a', null, denied)).not.toThrow()
    expect(() => saveConfirmation('a', order, denied)).not.toThrow()
    expect(readConfirmation('a', order.orderId, denied)).toBeNull()
    expect(readConfirmation('a', order.orderId, { ...memory(), getItem: () => '{bad' })).toBeNull()
    expect(readConfirmation('a', order.orderId, { ...memory(), getItem: () => JSON.stringify({ ...order, summary: { items: null } }) })).toBeNull()
  })
})
