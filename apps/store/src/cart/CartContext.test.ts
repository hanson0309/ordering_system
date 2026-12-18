import { describe, expect, it } from 'vitest'
import type { Product } from '../lib/api'
import { quantityForProduct, type CartLine } from './CartContext'

describe('quantityForProduct', () => {
  it('counts only the selected service-date occurrence', () => {
    const makeProduct = (serviceDate: string): Product => ({
      id: 'friday-bento', categoryId: null, name: 'Friday Bento', imageUrl: null, priceSen: 850,
      serviceDate, servicePeriod: 'lunch', orderCutoffAt: null, addonConfig: null,
    })
    const lines: CartLine[] = [
      { product: makeProduct('2026-12-25'), quantity: 2, options: {} },
      { product: makeProduct('2027-01-01'), quantity: 3, options: {} },
    ]

    expect(quantityForProduct(lines, makeProduct('2026-12-25'))).toBe(2)
    expect(quantityForProduct(lines, makeProduct('2026-12-18'))).toBe(0)
  })
})
