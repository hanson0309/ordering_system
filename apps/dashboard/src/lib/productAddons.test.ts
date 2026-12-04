import { describe, expect, it } from 'vitest'
import { copyAddonTemplateGroup, getProductAddonConfig } from './productAddons'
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

  it('copies a template group with new nested ids and independent values', () => {
    let nextId = 0
    const source: DashboardAddonConfig['groups'][number] = {
      id: 'template-group', name: 'Toppings', selectionMode: 'quantity', required: false, minSelections: 0, maxSelections: 2,
      options: [{ id: 'template-egg', name: 'Egg', priceSen: 200, isAvailable: true, kitchenCategory: 'extra_meat' }],
    }

    const first = copyAddonTemplateGroup(source, () => `new-${++nextId}`)
    const second = copyAddonTemplateGroup(source, () => `new-${++nextId}`)

    expect(first).toEqual({ ...source, id: 'new-1', options: [{ ...source.options[0], id: 'new-2' }] })
    expect(second.id).toBe('new-3')
    expect(second.options[0].id).toBe('new-4')
    first.options[0].name = 'Changed only here'
    expect(source.options[0].name).toBe('Egg')
    expect(second.options[0].name).toBe('Egg')
  })
})
