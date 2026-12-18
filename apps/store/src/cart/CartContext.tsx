import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AddonSelection, Product } from '../lib/api'
import { addonSelectionTotal } from '../lib/addons'

export interface CartLine {
  product: Product
  quantity: number
  options: AddonSelection
}

export function quantityForProduct(lines: CartLine[], product: Product): number {
  return lines.filter((line) => line.product.id === product.id && line.product.serviceDate === product.serviceDate)
    .reduce((sum, line) => sum + line.quantity, 0)
}

export function cartLineKey(product: Product, options: AddonSelection = {}): string {
  return `${product.id}:${product.serviceDate ?? ''}:${JSON.stringify(options)}`
}

interface CartState {
  lines: CartLine[]
  addItem: (product: Product, options?: AddonSelection, quantity?: number) => void
  removeItem: (product: Product, options?: AddonSelection) => void
  setQuantity: (product: Product, options: AddonSelection, quantity: number) => void
  clear: () => void
  totalSen: number
  subtotalSen: number
  deliveryFeeSen: number
  pricingRuleName: string | null
  totalItems: number
}

const CartContext = createContext<CartState | null>(null)

function storageKey(slug: string) {
  return `cart:v2:${slug}`
}

export function CartProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey(slug))
      return raw ? (JSON.parse(raw) as CartLine[]) : []
    } catch {
      return []
    }
  })

  useEffect(() => {
    localStorage.setItem(storageKey(slug), JSON.stringify(lines))
  }, [slug, lines])

  const value = useMemo<CartState>(() => {
    const addItem = (product: Product, options: AddonSelection = {}, quantity = 1) => {
      setLines((prev) => {
        const key = cartLineKey(product, options)
        const existing = prev.find((l) => cartLineKey(l.product, l.options ?? {}) === key)
        if (existing) {
          return prev.map((l) =>
            cartLineKey(l.product, l.options ?? {}) === key ? { ...l, quantity: l.quantity + quantity } : l,
          )
        }
        return [...prev, { product, quantity, options }]
      })
    }
    const removeItem = (product: Product, options: AddonSelection = {}) => {
      const key = cartLineKey(product, options)
      setLines((prev) => prev.filter((l) => cartLineKey(l.product, l.options ?? {}) !== key))
    }
    const setQuantity = (product: Product, options: AddonSelection, quantity: number) => {
      const key = cartLineKey(product, options)
      setLines((prev) =>
        quantity <= 0
          ? prev.filter((l) => cartLineKey(l.product, l.options ?? {}) !== key)
          : prev.map((l) => (cartLineKey(l.product, l.options ?? {}) === key ? { ...l, quantity } : l)),
      )
    }
    const clear = () => setLines([])

    const subtotalSen = lines.reduce((sum, l) => sum + (l.product.priceSen + addonSelectionTotal(l.product.addonConfig, l.options ?? {})) * l.quantity, 0)
    const deliveryFeeSen = lines.length > 0 ? lines[0].product.deliveryFeeSen ?? 0 : 0
    const pricingRuleName = lines.length > 0 ? lines[0].product.pricingRuleName ?? null : null
    const totalSen = subtotalSen + deliveryFeeSen
    const totalItems = lines.reduce((sum, l) => sum + l.quantity, 0)

    return { lines, addItem, removeItem, setQuantity, clear, totalSen, subtotalSen, deliveryFeeSen, pricingRuleName, totalItems }
  }, [lines])

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}

export function useCart(): CartState {
  const ctx = useContext(CartContext)
  if (!ctx) throw new Error('useCart must be used within a CartProvider')
  return ctx
}
