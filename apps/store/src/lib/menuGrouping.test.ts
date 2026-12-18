import { describe, expect, it } from 'vitest'
import { availableMenuDates, filterMenuProductsByDate, filterMenuProductsByPeriod, groupProductsForMenu } from './menuGrouping'

describe('groupProductsForMenu', () => {
  it('lists service dates in order and keeps add-ons when a customer chooses a date', () => {
    const products = [
      { id: 'friday', name: 'Friday lunch', serviceDate: '2026-12-25', servicePeriod: 'lunch' as const },
      { id: 'coke', name: 'Coke', serviceDate: null, servicePeriod: null },
      { id: 'monday', name: 'Monday lunch', serviceDate: '2026-12-21', servicePeriod: 'lunch' as const },
      { id: 'friday-dinner', name: 'Friday dinner', serviceDate: '2026-12-25', servicePeriod: 'dinner' as const },
    ]

    expect(availableMenuDates(products)).toEqual(['2026-12-21', '2026-12-25'])
    expect(filterMenuProductsByDate(products, '2026-12-25').map((product) => product.id)).toEqual(['friday', 'coke', 'friday-dinner'])
    expect(filterMenuProductsByPeriod(filterMenuProductsByDate(products, '2026-12-25'), 'dinner').map((product) => product.id)).toEqual(['friday-dinner'])
  })

  it('groups scheduled meals by date and service period before add-ons', () => {
    const groups = groupProductsForMenu([
      { id: 'coke', name: 'Coke', serviceDate: null, servicePeriod: null },
      { id: 'thu-lunch', name: 'Thursday lunch', serviceDate: '2025-10-30', servicePeriod: 'lunch' },
      { id: 'wed-dinner', name: 'Wednesday dinner', serviceDate: '2025-10-29', servicePeriod: 'dinner' },
      { id: 'wed-lunch', name: 'Wednesday lunch', serviceDate: '2025-10-29', servicePeriod: 'lunch' },
    ])

    expect(groups.map((group) => group.label)).toEqual([
      'Wed, 29 Oct · Lunch',
      'Wed, 29 Oct · Dinner',
      'Thu, 30 Oct · Lunch',
      'Add-ons',
    ])
    expect(groups.map((group) => group.products.map((product) => product.id))).toEqual([
      ['wed-lunch'],
      ['wed-dinner'],
      ['thu-lunch'],
      ['coke'],
    ])
  })
})
