export type AddonSelectionMode = 'single' | 'multiple' | 'quantity'

/** Missing modes preserve the original repeatable-quantity contract. */
export function getAddonSelectionMode(group: { selectionMode?: AddonSelectionMode }): AddonSelectionMode {
  return group.selectionMode ?? 'quantity'
}

import type { AddonKitchenCategory } from './kitchen'


export interface AddonOption {
  id: string
  name: string
  priceSen: number
  isAvailable: boolean
  kitchenCategory?: AddonKitchenCategory | null
}

export interface AddonGroup {
  selectionMode?: AddonSelectionMode
  id: string
  name: string
  required: boolean
  minSelections: number
  maxSelections: number
  options: AddonOption[]
}

export interface ProductAddonConfig {
  groups: AddonGroup[]
}

export interface AddonSelectionSnapshot {
  groupId: string
  groupName: string
  options: Array<{
    optionId: string
    optionName: string
    quantity: number
    unitPriceSen: number
    kitchenCategory?: AddonKitchenCategory
  }>
}

export interface AddonSelection {
  [groupId: string]: {
    [optionId: string]: number
  }
}

export function validateAddonSelection(
  config: ProductAddonConfig | null | undefined,
  selection: AddonSelection | null | undefined,
): { totalSen: number; snapshot: AddonSelectionSnapshot[] } {
  const groups = config?.groups ?? []
  const selected = selection ?? {}
  const knownGroupIds = new Set(groups.map((group) => group.id))

  for (const groupId of Object.keys(selected)) {
    if (!knownGroupIds.has(groupId)) throw new Error('invalid_addon_selection')
  }

  let totalSen = 0
  const snapshot: AddonSelectionSnapshot[] = []
  for (const group of groups) {
    const mode = getAddonSelectionMode(group)
    const groupSelection = selected[group.id] ?? {}
    const knownOptions = new Map(group.options.map((option) => [option.id, option]))
    let count = 0
    const options: AddonSelectionSnapshot['options'] = []

    for (const [optionId, rawQuantity] of Object.entries(groupSelection)) {
      const option = knownOptions.get(optionId)
      const quantity = Number(rawQuantity)
      if (!option || !option.isAvailable || !Number.isInteger(quantity) || quantity < 0 || quantity > 100) {
        throw new Error('invalid_addon_selection')
      }
      if (quantity === 0) continue
      if (mode !== 'quantity' && quantity !== 1) throw new Error('invalid_addon_selection')
      count += quantity
      totalSen += option.priceSen * quantity
      options.push({ optionId, optionName: option.name, quantity, unitPriceSen: option.priceSen,
        ...(option.kitchenCategory ? { kitchenCategory: option.kitchenCategory } : {}),
      })
    }

    const minSelections = Math.max(group.required ? 1 : 0, group.minSelections)
    if (mode === 'single' && count > 1) throw new Error('invalid_addon_selection')
    if (count < minSelections || count > group.maxSelections) throw new Error('invalid_addon_selection')
    if (options.length > 0) snapshot.push({ groupId: group.id, groupName: group.name, options })
  }

  const riceSelections = snapshot.flatMap((group) => group.options)
    .filter((option) => option.kitchenCategory === 'rice_large' || option.kitchenCategory === 'rice_small')
    .reduce((sum, option) => sum + option.quantity, 0)
  if (riceSelections > 1) throw new Error('invalid_rice_size_selection')
  return { totalSen, snapshot }
}
