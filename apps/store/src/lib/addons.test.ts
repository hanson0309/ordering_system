import { describe, expect, it } from 'vitest'
import { getSelectedAddonCounts } from './addons'

describe('selected add-on counts', () => {
  it('shows the actual option quantity across all ordered meals', () => {
    expect(getSelectedAddonCounts({ groups: [{
      id: 'topping',
      name: 'Topping',
      required: false,
      minSelections: 0,
      maxSelections: 5,
      options: [
        { id: 'egg', name: 'Egg', priceSen: 300, isAvailable: true },
        { id: 'sauce', name: 'Sauce', priceSen: 0, isAvailable: true },
      ],
    }] }, { topping: { egg: 1, sauce: 2 } }, 3)).toEqual([
      { groupName: 'Topping', optionName: 'Egg', quantity: 3 },
      { groupName: 'Topping', optionName: 'Sauce', quantity: 6 },
    ])
  })
})
