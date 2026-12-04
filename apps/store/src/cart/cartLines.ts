import type { AddonSelection, Product } from '../lib/api'

export interface CartServiceContext {
  serviceDate: string | null
  servicePeriod: 'lunch' | 'dinner' | null
}
export interface CartLine {
  product: Product
  quantity: number
  options: AddonSelection
  serviceDate?: string | null
  servicePeriod?: 'lunch' | 'dinner' | null
}

export function canonicalOptions(options: AddonSelection = {}): AddonSelection {
  return Object.fromEntries(Object.keys(options).sort().flatMap((groupId) => {
    const entries = Object.entries(options[groupId]).filter(([, quantity]) => quantity > 0).sort(([a], [b]) => a.localeCompare(b))
    return entries.length ? [[groupId, Object.fromEntries(entries)]] : []
  }))
}
function serviceContext(product: Product, context?: Partial<CartServiceContext>): CartServiceContext {
  return {
    serviceDate: product.serviceDate ?? context?.serviceDate ?? null,
    servicePeriod: product.servicePeriod ?? context?.servicePeriod ?? null,
  }
}
export function cartLineKey(product: Product, options: AddonSelection = {}, context?: Partial<CartServiceContext>): string {
  const service = serviceContext(product, context)
  return JSON.stringify([product.id, service.serviceDate ?? '', service.servicePeriod ?? '', canonicalOptions(options)])
}
export function addCartLine(lines: CartLine[], product: Product, options: AddonSelection = {}, quantity = 1, context?: Partial<CartServiceContext>): CartLine[] {
  const service = serviceContext(product, context)
  const key = cartLineKey(product, options, service)
  const existing = lines.find((line) => cartLineKey(line.product, line.options, line) === key)
  if (!Number.isInteger(quantity) || quantity < 1 || quantity + (existing?.quantity ?? 0) > 100) throw new Error('quantity_limit')
  if (existing) return lines.map((line) => line === existing ? { ...line, quantity: line.quantity + quantity } : line)
  if (lines.length >= 50) throw new Error('line_limit')
  return [...lines, { product, options: canonicalOptions(options), quantity, ...service }]
}
/** Editing is explicitly scoped to ONE portion, never the entire grouped line. */
export function editCartPortion(lines: CartLine[], key: string, options: AddonSelection): CartLine[] {
  const source = lines.find((line) => cartLineKey(line.product, line.options, line) === key)
  if (!source || key === cartLineKey(source.product, options, source)) return lines
  const remaining = lines.flatMap((line) => line !== source ? [line] : line.quantity > 1 ? [{ ...line, quantity: line.quantity - 1 }] : [])
  return addCartLine(remaining, source.product, options, 1, source)
}
