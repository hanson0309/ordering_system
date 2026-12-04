import { describe, expect, it } from 'vitest'
import { addCartLine, cartLineKey, editCartPortion, type CartLine } from './cartLines'
import type { Product } from '../lib/api'

const product: Product = { id: 'meal', categoryId: null, name: 'Lunch', imageUrl: null, priceSen: 850, serviceDate: '2026-12-04', servicePeriod: 'lunch', orderCutoffAt: null, addonConfig: null }
describe('portion configuration', () => {
  it('merges equivalent selections regardless of zero values and object key order', () => {
    expect(cartLineKey(product, { b: { y: 1, x: 0 }, a: {} })).toBe(cartLineKey(product, { b: { y: 1 } }))
    const lines = addCartLine([{ product, quantity: 1, options: { b: { y: 1 } } }], product, { a: {}, b: { x: 0, y: 1 } })
    expect(lines).toHaveLength(1)
    expect(lines[0].quantity).toBe(2)
  })
  it('keeps meals for different dates separate', () => {
    expect(addCartLine([{ product, quantity: 1, options: {} }], { ...product, serviceDate: '2026-12-05' }, {})).toHaveLength(2)
  })
  it('keeps ordinary products from different service contexts separate', () => {
    const ordinary = { ...product, serviceDate: null, servicePeriod: null }
    const friday = { serviceDate: '2026-12-04', servicePeriod: 'lunch' } as const
    const saturday = { serviceDate: '2026-12-05', servicePeriod: 'lunch' } as const
    const lines = addCartLine(
      addCartLine([], ordinary, {}, 1, friday),
      ordinary,
      {},
      1,
      saturday,
    )

    expect(lines).toHaveLength(2)
    expect(lines.map((line) => line.serviceDate)).toEqual(['2026-12-04', '2026-12-05'])
  })
  it('edits only one of two portions and leaves the other unchanged', () => {
    const lines = editCartPortion([{ product, quantity: 2, options: {} }], cartLineKey(product), { rice: { small: 1 } })
    expect(lines.map((line) => [line.quantity, line.options])).toEqual([[1, {}], [1, { rice: { small: 1 } }]])
  })
  it('merges an edited portion with an existing configuration', () => {
    const options = { rice: { small: 1 } }
    const lines = editCartPortion([{ product, quantity: 1, options: {} }, { product, quantity: 2, options }], cartLineKey(product), options)
    expect(lines).toHaveLength(1)
    expect(lines[0].quantity).toBe(3)
  })
  it('does not lose a portion or exceed the cap when editing into a full line', () => {
    const lines: CartLine[] = [{ product, quantity: 1, options: {} }, { product, quantity: 100, options: { rice: { small: 1 } } }]
    expect(() => editCartPortion(lines, cartLineKey(product), { rice: { small: 1 } })).toThrow('quantity_limit')
    expect(lines[0].quantity).toBe(1)
    expect(() => addCartLine(lines, product, { rice: { small: 1 } })).toThrow('quantity_limit')
  })
})
