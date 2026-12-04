import { describe, expect, it } from 'vitest'
import { validateAddonSelection, type ProductAddonConfig } from './addons'

const config: ProductAddonConfig = {
  groups: [
    {
      id: 'toppings',
      name: 'Toppings',
      required: false,
      minSelections: 0,
      maxSelections: 3,
      options: [
        { id: 'egg', name: 'Egg', priceSen: 200, isAvailable: true },
        { id: 'noodle', name: 'Extra noodles', priceSen: 150, isAvailable: true },
      ],
    },
    {
      id: 'sauce',
      name: 'Sauce',
      required: true,
      minSelections: 1,
      maxSelections: 1,
      options: [{ id: 'chili', name: 'Chili sauce', priceSen: 0, isAvailable: true }],
    },
  ],
}

describe('addon selection validation', () => {
  it('rejects repeated checkbox options and multiple single choices even if count limits allow them', () => {
    for (const selectionMode of ['single', 'multiple'] as const) {
      const typed = { groups: [{ ...config.groups[0], selectionMode }] }
      expect(() => validateAddonSelection(typed, { toppings: { egg: 2 } })).toThrow('invalid_addon_selection')
      if (selectionMode === 'single') {
        expect(() => validateAddonSelection(typed, { toppings: { egg: 1, noodle: 1 } })).toThrow('invalid_addon_selection')
      } else {
        expect(validateAddonSelection(typed, { toppings: { egg: 1, noodle: 1 } }).totalSen).toBe(350)
      }
    }
  })

  it('allows repeated quantities and calculates the per-item add-on total', () => {
    const result = validateAddonSelection(config, {
      toppings: { egg: 2, noodle: 1 },
      sauce: { chili: 1 },
    })

    expect(result.totalSen).toBe(550)
    expect(result.snapshot).toEqual([
      {
        groupId: 'toppings',
        groupName: 'Toppings',
        options: [
          { optionId: 'egg', optionName: 'Egg', quantity: 2, unitPriceSen: 200 },
          { optionId: 'noodle', optionName: 'Extra noodles', quantity: 1, unitPriceSen: 150 },
        ],
      },
      {
        groupId: 'sauce',
        groupName: 'Sauce',
        options: [{ optionId: 'chili', optionName: 'Chili sauce', quantity: 1, unitPriceSen: 0 }],
      },
    ])
  })

  it('rejects selections outside the seller-defined bounds', () => {
    expect(() => validateAddonSelection(config, { toppings: {}, sauce: {} })).toThrow('invalid_addon_selection')
    expect(() => validateAddonSelection(config, { toppings: { egg: 4 }, sauce: { chili: 1 } })).toThrow('invalid_addon_selection')
  })

  it('rejects unavailable or unknown options instead of trusting client prices', () => {
    expect(() => validateAddonSelection(config, { toppings: { egg: 1, unknown: 1 }, sauce: { chili: 1 } })).toThrow('invalid_addon_selection')
    expect(() => validateAddonSelection({ ...config, groups: [{ ...config.groups[0], options: [{ ...config.groups[0].options[0], isAvailable: false }] }] }, { toppings: { egg: 1 }, sauce: { chili: 1 } })).toThrow('invalid_addon_selection')
  })
})
