export const productKitchenCategories = ['meal', 'meat_box', 'vegetable_box', 'tofu_box', 'drink', 'other'] as const
export const addonKitchenCategories = ['rice_large', 'rice_small', 'extra_meat', 'extra_vegetable', 'meat_box', 'vegetable_box', 'tofu_box', 'drink', 'other'] as const
export type ProductKitchenCategory = typeof productKitchenCategories[number]
export type AddonKitchenCategory = typeof addonKitchenCategories[number]
export type KitchenCategory = ProductKitchenCategory | AddonKitchenCategory
export type KitchenPeriod = 'lunch' | 'dinner'
export type KitchenPeriodFilter = KitchenPeriod | 'all'
export type KitchenReportLanguage = 'en' | 'zh' | 'ms'

/**
 * Formats an add-on name for kitchen-facing output without duplicating the
 * symbol already present in the option name. The stored order snapshot stays
 * unchanged; this only affects printed/dashboard labels.
 */
export function formatKitchenAddonDisplayName(name: string, language: KitchenReportLanguage = 'en'): string {
  const value = name.trim().replace(/\s+/g, ' ')
  if (/^-\s*rice$/i.test(value)) return language === 'zh' ? '少饭' : language === 'ms' ? 'Kurang nasi' : 'Less rice'
  if (/^\+/.test(value)) return '+ ' + value.replace(/^(?:\+\s*)+/, '')
  if (/^x\s*/i.test(value)) return 'x ' + value.replace(/^(?:x\s*)+/i, '')
  if (/^-\s*/.test(value)) return '- ' + value.replace(/^(?:-\s*)+/, '')
  return '+ ' + value
}

export const kitchenLabels: Record<KitchenCategory | 'unclassified', { zh: string; en: string; ms: string; unit: string }> = {
  meal: { zh: '餐盒总份数', en: 'Meal boxes', ms: 'Kotak makanan', unit: '份' },
  rice_large: { zh: '加大饭', en: 'Large rice (extra)', ms: 'Nasi besar (tambah)', unit: '份' },
  rice_small: { zh: '加小饭', en: 'Small rice (extra)', ms: 'Nasi kecil (tambah)', unit: '份' },
  extra_meat: { zh: '加肉', en: 'Extra meat', ms: 'Daging tambahan', unit: '份' },
  extra_vegetable: { zh: '加菜', en: 'Extra vegetables', ms: 'Sayur tambahan', unit: '份' },
  meat_box: { zh: '独立肉盒', en: 'Meat boxes', ms: 'Kotak daging', unit: '盒' },
  vegetable_box: { zh: '独立菜盒', en: 'Vegetable boxes', ms: 'Kotak sayur', unit: '盒' },
  tofu_box: { zh: '独立豆腐盒', en: 'Tofu boxes', ms: 'Kotak tauhu', unit: '盒' },
  drink: { zh: '饮料', en: 'Drinks', ms: 'Minuman', unit: '件' },
  other: { zh: '其他', en: 'Other', ms: 'Lain-lain', unit: '件' },
  unclassified: { zh: '待归类', en: 'Unclassified', ms: 'Belum dikelaskan', unit: '件' },
}

export interface KitchenFilters {
  date: string
  period: KitchenPeriodFilter
  regionId?: string | null
  branchId?: string | null
}

export interface KitchenAddon {
  name: string
  groupName: string
  category: AddonKitchenCategory | null
  /** Saved per-option price; absent means unknown, never implicitly free. */
  unitPriceSen?: number | null
  /** Actual units across the whole order line, already multiplied by meal quantity. */
  quantity: number
}

export interface KitchenLine {
  id: string
  orderId: string
  orderNumber: string
  createdAt: string
  customerName: string
  customerPhone: string
  regionId?: string | null
  branchId?: string | null
  regionName: string | null
  branchName: string | null
  productName: string
  quantity: number
  /** Saved base price, excluding the add-ons listed separately. */
  unitPriceSen?: number | null
  category: ProductKitchenCategory | null
  period: KitchenPeriod | null
  addons: KitchenAddon[]
  issues: string[]
}

export interface KitchenSummaryRow {
  key: string
  category: KitchenCategory | 'unclassified'
  name: string | null
  lunch: number
  dinner: number
  unassigned: number
  total: number
}

export interface KitchenReport {
  revision: string
  organizationName: string
  regionName: string | null
  branchName: string | null
  filters: KitchenFilters
  generatedAt: string
  orderCount: number
  issueCount: number
  rows: KitchenSummaryRow[]
  lines: KitchenLine[]
}

export const kitchenIssueLabels: Record<string, { zh: string; en: string; ms: string }> = {
  unclassified_product: { zh: '商品待归类', en: 'Unclassified product', ms: 'Produk belum dikelaskan' },
  unclassified_addon: { zh: '加料待归类', en: 'Unclassified add-on', ms: 'Tambahan belum dikelaskan' },
  unknown_period: { zh: '供餐时段未确定', en: 'Unknown service period', ms: 'Waktu hidangan tidak diketahui' },
  legacy_date: { zh: '旧订单日期按马来西亚下单日归入', en: 'Legacy date uses Malaysia order day', ms: 'Tarikh pesanan lama menggunakan tarikh pesanan Malaysia' },
  legacy_period: { zh: '旧订单时段参考当前店铺设置，需核对', en: 'Legacy period uses current store setting; verify', ms: 'Waktu pesanan lama menggunakan tetapan kedai semasa; sila semak' },
}
