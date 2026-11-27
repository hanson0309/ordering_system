import type { AddonSelection, ProductAddonConfig } from './api'

export interface SelectedAddonCount {
  groupName: string
  optionName: string
  quantity: number
}

export function getSelectedAddonCounts(config: ProductAddonConfig | null, selection: AddonSelection, productQuantity = 1): SelectedAddonCount[] {
  return (config?.groups ?? []).flatMap((group) => group.options.flatMap((option) => {
    const quantity = (selection[group.id]?.[option.id] ?? 0) * productQuantity
    return quantity > 0 ? [{ groupName: group.name, optionName: option.name, quantity }] : []
  }))
}


export function addonSelectionTotal(config: ProductAddonConfig | null, selection: AddonSelection): number {
  return (config?.groups ?? []).reduce((groupTotal, group) => groupTotal + group.options.reduce((total, option) => {
    return total + option.priceSen * (selection[group.id]?.[option.id] ?? 0)
  }, 0), 0)
}

export function addonGroupSelectionCount(selection: AddonSelection, groupId: string): number {
  return Object.values(selection[groupId] ?? {}).reduce((sum, quantity) => sum + quantity, 0)
}
