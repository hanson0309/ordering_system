import { describe, expect, it } from 'vitest'
import { getProductAddonConfig } from './productAddons'
import type { DashboardAddonConfig } from './api'

describe('product add-on payload', () => {
  it('includes add-on groups when creating a menu item', () => {
    const config: DashboardAddonConfig = {
      groups: [{
        id: 'toppings',
        name: 'Toppings',
        required: false,
        minSelections: 0,
        maxSelections: 2,
        options: [{ id: 'egg', name: 'Egg', priceSen: 200, isAvailable: true }],
      }],
    }

    expect(getProductAddonConfig(config)).toEqual(config)
  })

  it('omits an empty add-on configuration', () => {
    expect(getProductAddonConfig({ groups: [] })).toBeUndefined()
  })
})
