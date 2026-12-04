import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AddonSelection, Product } from '../lib/api'
import { addonSelectionTotal } from '../lib/addons'
import { addCartLine, cartLineKey, editCartPortion, type CartLine, type CartServiceContext } from './cartLines'
export { cartLineKey } from './cartLines'
export type { CartLine } from './cartLines'

interface CartState {
  lines: CartLine[]
  addItem: (product: Product, options?: AddonSelection, quantity?: number, context?: CartServiceContext) => void
  editPortion: (key: string, options: AddonSelection) => void
  removeItem: (product: Product, options?: AddonSelection, context?: CartServiceContext) => void
  setQuantity: (product: Product, options: AddonSelection, quantity: number, context?: CartServiceContext) => void
  clear: () => void
  totalSen: number
  subtotalSen: number
  deliveryFeeSen: number
  pricingRuleName: string | null
  totalItems: number
}
const CartContext = createContext<CartState | null>(null)

export function CartProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const key = 'cart:v2:' + slug
  const [lines, setLines] = useState<CartLine[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]') as CartLine[]
      if (!Array.isArray(saved)) return []
      return saved.reduce<CartLine[]>((result, line) => {
        if (!line.product?.id || !Number.isInteger(line.product.priceSen)) throw new Error('invalid_cart')
        return addCartLine(result, line.product, line.options ?? {}, line.quantity, line)
      }, [])
    } catch { return [] }
  })
  // Synchronous ref makes limit errors catchable by click handlers, including rapid clicks.
  const current = useRef(lines)
  const commit = (next: CartLine[]) => { current.current = next; setLines(next) }
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(lines)) } catch { /* ordering works without storage */ } }, [key, lines])

  const value = useMemo<CartState>(() => {
    const subtotalSen = lines.reduce((sum, line) => sum + (line.product.priceSen + addonSelectionTotal(line.product.addonConfig, line.options)) * line.quantity, 0)
    const deliveryFeeSen = lines[0]?.product.deliveryFeeSen ?? 0
    return {
      lines, subtotalSen, deliveryFeeSen, totalSen: subtotalSen + deliveryFeeSen,
      pricingRuleName: lines[0]?.product.pricingRuleName ?? null,
      totalItems: lines.reduce((sum, line) => sum + line.quantity, 0),
      addItem: (product, options = {}, quantity = 1, context) => commit(addCartLine(current.current, product, options, quantity, context)),
      editPortion: (lineKey, options) => commit(editCartPortion(current.current, lineKey, options)),
      removeItem: (product, options = {}, context) => commit(current.current.filter((line) => cartLineKey(line.product, line.options, line) !== cartLineKey(product, options, context))),
      setQuantity: (product, options, quantity, context) => {
        if (!Number.isInteger(quantity) || quantity > 100 || quantity < 0) throw new Error('quantity_limit')
        const lineKey = cartLineKey(product, options, context)
        commit(current.current.flatMap((line) => cartLineKey(line.product, line.options, line) !== lineKey ? [line] : quantity === 0 ? [] : [{ ...line, quantity }]))
      },
      clear: () => commit([]),
    }
  }, [lines])
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}
export function useCart(): CartState {
  const value = useContext(CartContext)
  if (!value) throw new Error('useCart must be used within a CartProvider')
  return value
}
