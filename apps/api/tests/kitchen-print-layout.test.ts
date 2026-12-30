import { describe, expect, it } from 'vitest'
import { prepareKitchenPrintPeriod } from '../src/services/kitchen-print-layout'
import type { KitchenLine } from '../../../shared/kitchen'

function line(branchName: string, period: KitchenLine['period']): KitchenLine {
  return {
    id: `${period}-${branchName}`,
    orderId: `${period}-${branchName}`,
    orderNumber: `ORD-${branchName}`,
    createdAt: '2026-12-30T00:00:00.000Z',
    customerName: 'Customer',
    customerPhone: '0123456789',
    regionId: 'upm',
    branchId: branchName,
    regionName: 'UPM',
    branchName,
    productName: 'Meal',
    quantity: 1,
    unitPriceSen: 850,
    category: 'meal',
    period,
    addons: [],
    issues: [],
  }
}

describe('kitchen print store ordering', () => {
  it('orders afternoon stores in the requested sequence', () => {
    const input = ['kosass', 'K13', 'K10', 'K14', 'Kk17B', 'Kmr', 'kpz下', 'k17A', 'KC', 'k12', 'K17D', 'kpz上', 'k17C']
    const groups = prepareKitchenPrintPeriod(input.map((name) => line(name, 'dinner')), 'dinner').groups
    expect(groups.map((group) => group.branchName)).toEqual(['K10', 'Kmr', 'K17D', 'k17C', 'k17A', 'Kk17B', 'K14', 'k12', 'K13', 'kpz上', 'kpz下', 'KC', 'kosass'])
  })

  it('orders morning stores in the requested sequence and accepts display variants', () => {
    const input = ['kosass', 'kC', 'kpz下', 'kpZ上', 'k12', 'k14', 'K17D', 'k17C', 'k17A', 'k17B', 'UⅤH', 'FPV', '書馆', 'K10']
    const groups = prepareKitchenPrintPeriod(input.map((name) => line(name, 'lunch')), 'lunch').groups
    expect(groups.map((group) => group.branchName)).toEqual(['K10', '書馆', 'FPV', 'UⅤH', 'k17B', 'k17A', 'k17C', 'K17D', 'k14', 'k12', 'kpZ上', 'kpz下', 'kC', 'kosass'])
  })

  it('keeps unlisted stores after the configured sequence', () => {
    const input = ['K99', 'K12', 'K10', 'Another store']
    const groups = prepareKitchenPrintPeriod(input.map((name) => line(name, 'dinner')), 'dinner').groups
    expect(groups.map((group) => group.branchName)).toEqual(['K10', 'K12', 'Another store', 'K99'])
  })
})
