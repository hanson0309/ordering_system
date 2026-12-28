import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getCategories, getProducts, getStore, formatSen } from '../lib/api'
import type { AddonSelection, Category, Product, StoreInfo } from '../lib/api'
import { quantityForProduct, useCart } from '../cart/CartContext'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { getPublicStorePath, getStoreUrlBase } from '../lib/storePath'
import { availableMenuDates, filterMenuProductsByDate, filterMenuProductsByPeriod, groupProductsForMenu } from '../lib/menuGrouping'
import { addonGroupSelectionCount, addonSelectionTotal } from '../lib/addons'

export default function StorePage() {
  const { slug, regionSlug, locationSlug } = useParams<{ slug: string; regionSlug?: string; locationSlug?: string }>()
  const storePath = getPublicStorePath(slug, regionSlug, locationSlug)
  const storeUrlBase = getStoreUrlBase(slug, regionSlug, locationSlug)
  const [store, setStore] = useState<StoreInfo | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [activeCategory, setActiveCategory] = useState('all')
  const [status, setStatus] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading')
  const [addedProduct, setAddedProduct] = useState<string | null>(null)
  const [configuringProduct, setConfiguringProduct] = useState<Product | null>(null)
  const [addonSelection, setAddonSelection] = useState<AddonSelection>({})
  const { addItem, totalItems, totalSen, lines } = useCart()
  const { t, language } = useLanguage()
  const [chosenDate, setChosenDate] = useState<string | null>(null)
  const [chosenPeriod, setChosenPeriod] = useState<'all' | 'lunch' | 'dinner'>('all')

  useEffect(() => {
    setStatus('loading')
    Promise.all([getStore(storePath), getCategories(storePath), getProducts(storePath)])
      .then(([storeRes, categoriesRes, productsRes]) => {
        setStore(storeRes)
        setCategories(categoriesRes.categories)
        setProducts(productsRes.products)
        setStatus('ready')
      })
      .catch((err) => setStatus(err?.status === 404 ? 'not-found' : 'error'))
  }, [storePath])

  const availableServiceDates = useMemo(() => availableMenuDates(products), [products])

  const selectedServiceDate = chosenDate && availableServiceDates.includes(chosenDate)
    ? chosenDate : availableServiceDates[0] ?? null

  const visibleProducts = useMemo(
    () => {
      const periodProducts = filterMenuProductsByPeriod(filterMenuProductsByDate(products, selectedServiceDate), chosenPeriod)
      return activeCategory === 'all' ? periodProducts : periodProducts.filter((product) => product.categoryId === activeCategory)
    },
    [activeCategory, chosenPeriod, products, selectedServiceDate],
  )
  const menuGroups = useMemo(() => groupProductsForMenu(visibleProducts), [visibleProducts])

  function handleAdd(product: Product) {
    if (product.addonConfig?.groups.length) {
      setConfiguringProduct(product)
      setAddonSelection({})
      return
    }
    addConfiguredItem(product, {})
  }

  function addConfiguredItem(product: Product, options: AddonSelection) {
    addItem(product, options)
    setAddedProduct(product.id)
    window.setTimeout(() => setAddedProduct((current) => current === product.id ? null : current), 1400)
  }

  if (status === 'loading') return <StoreLoading />
  if (status === 'not-found') return <StoreMessage title={t('Store not found')} detail={t('Please check that the store link is correct.')} />
  if (status === 'error' || !store) return <StoreMessage title={t('Menu unavailable')} detail={t('Please try again later.')} error />
  const savedDesign = store.businessInfo?.design
  const design = savedDesign === 'midnight' || savedDesign === 'warm' ? savedDesign : 'clean'
  const theme = {
    clean: { page: 'bg-[#f6f7f4]', hero: 'bg-slate-950', accent: 'text-amber-300', button: 'bg-slate-950 hover:bg-slate-800', muted: 'text-slate-300' },
    midnight: { page: 'bg-slate-900', hero: 'bg-indigo-950', accent: 'text-cyan-300', button: 'bg-indigo-700 hover:bg-indigo-600', muted: 'text-indigo-100/70' },
    warm: { page: 'bg-orange-50', hero: 'bg-orange-950', accent: 'text-orange-200', button: 'bg-orange-800 hover:bg-orange-700', muted: 'text-orange-100/75' },
  }[design]
  const tagline = store.businessInfo?.tagline || t('Pick your favorites and order directly.')

  return (
    <div className={`min-h-screen ${theme.page} text-slate-950`}>
      <header className="border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="min-w-0"><Link to={`/${slug}/menu/${regionSlug}`} className="text-[11px] font-semibold uppercase text-amber-700 hover:underline">{language === 'zh' ? '更换店铺' : 'Change store'}</Link><h1 className="truncate text-xl font-semibold sm:text-2xl">{store.name}</h1></div>
          <div className="flex shrink-0 items-center gap-2"><LanguageToggle /><Link to={`${storeUrlBase}/cart`} className={`inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition ${theme.button}`}>{t('Shopping cart')}<span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-slate-950">{totalItems}</span></Link></div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 pb-28 sm:px-6 sm:py-10 lg:pb-12">
        <section className={`mb-8 rounded-2xl px-5 py-7 text-white sm:px-8 sm:py-9 ${theme.hero}`}><p className={`text-sm font-medium ${theme.accent}`}>{t('Welcome')}</p><h2 className="mt-2 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">{tagline}</h2><p className={`mt-3 max-w-xl text-sm leading-6 ${theme.muted}`}>{t('Order online, leave your contact details, and submit. The store will contact you to confirm.')}</p></section>
        {store.deliveryFeeSen > 0 && <p className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">{t('Delivery fee for this location: {fee} ({rule}), charged once per order.', { fee: formatSen(store.deliveryFeeSen), rule: store.pricingRuleName ?? t('Delivery fee') })}</p>}
        {selectedServiceDate && (
          <div className="mb-6 flex flex-wrap items-end gap-4"><label className="flex w-full max-w-sm flex-col gap-2 text-sm font-semibold text-slate-800">
            {t('Choose a meal date')}
            <select
              value={selectedServiceDate}
              onChange={(event) => {
                setChosenDate(event.target.value)
                setActiveCategory('all')
                setAddedProduct(null)
              }}
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base font-medium shadow-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
            >
              {availableServiceDates.map((date) => (
                <option key={date} value={date}>{formatServiceDate(date, language)}</option>
              ))}
            </select>
          </label><div className="flex flex-col gap-2 text-sm font-semibold text-slate-800"><span>{t('Meal period')}</span><div className="flex gap-2">{(['all', 'lunch', 'dinner'] as const).map((period) => <CategoryButton key={period} active={chosenPeriod === period} onClick={() => setChosenPeriod(period)} theme={theme}>{t(period === 'all' ? 'All' : period === 'lunch' ? 'Lunch' : 'Dinner')}</CategoryButton>)}</div></div></div>
        )}
        {categories.length > 0 && <nav aria-label={t('Product category')} className="mb-6 flex gap-2 overflow-x-auto pb-1"><CategoryButton active={activeCategory === 'all'} onClick={() => setActiveCategory('all')} theme={theme}>{t('All')}</CategoryButton>{categories.map((category) => <CategoryButton key={category.id} active={activeCategory === category.id} onClick={() => setActiveCategory(category.id)} theme={theme}>{category.name}</CategoryButton>)}</nav>}
        {visibleProducts.length === 0 ? <section className="rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-16 text-center"><p className="font-medium text-slate-900">{t('Menu is being prepared')}</p><p className="mt-2 text-sm text-slate-500">{t('No products are currently available for purchase.')}</p></section> : <div className="space-y-8">{menuGroups.map((group) => <section key={group.key} aria-label={group.label}><h2 className="mb-3 text-base font-semibold text-slate-800">{group.key === 'add-ons' ? t('Add-ons') : group.label.replace('Lunch', t('Lunch')).replace('Dinner', t('Dinner'))}</h2><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{group.products.map((product) => <ProductCard key={product.id} product={product} quantity={quantityForProduct(lines, product)} added={addedProduct === product.id} onAdd={() => handleAdd(product)} theme={theme} />)}</div></section>)}</div>}
      </main>
      {totalItems > 0 && <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 p-3 shadow-[0_-8px_30px_rgba(15,23,42,0.08)] backdrop-blur sm:hidden"><Link to={`${storeUrlBase}/cart`} className={`mx-auto flex max-w-md items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-white ${theme.button}`}><span>{t('{count} items', { count: totalItems })}</span><span>{formatSen(totalSen)} · {t('View cart')}</span></Link></div>}
      {configuringProduct && <AddonPicker product={configuringProduct} selection={addonSelection} onChange={setAddonSelection} onCancel={() => setConfiguringProduct(null)} onConfirm={() => { addConfiguredItem(configuringProduct, addonSelection); setConfiguringProduct(null) }} theme={theme} />}
    </div>
  )
}

function formatServiceDate(date: string, language: 'zh' | 'en') {
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur',
  }).format(new Date(`${date}T12:00:00+08:00`))
}

type StoreTheme = { page: string; hero: string; accent: string; button: string; muted: string }
function CategoryButton({ active, onClick, children, theme }: { active: boolean; onClick: () => void; children: string; theme: StoreTheme }) { return <button type="button" onClick={onClick} className={`whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium transition ${active ? `${theme.button} text-white` : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-400'}`}>{children}</button> }

function ProductCard({ product, quantity, added, onAdd, theme }: { product: Product; quantity: number; added: boolean; onAdd: () => void; theme: StoreTheme }) { const { t } = useLanguage(); const cutoff = product.orderCutoffAt ? new Intl.DateTimeFormat('en-MY', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(product.orderCutoffAt)) : null; return <article className="flex min-h-36 flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-200/40">{product.imageUrl && <img src={product.imageUrl} alt="" loading="lazy" className="h-44 w-full object-cover" />}<div className="p-5"><div className="flex items-start justify-between gap-3"><h3 className="font-semibold text-slate-950">{product.name}</h3>{quantity > 0 && <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">{t('Selected {count}', { count: quantity })}</span>}</div><p className="mt-3 text-lg font-semibold text-slate-950">{formatSen(product.priceSen)}</p>{cutoff && <p className="mt-1 text-xs text-slate-500">{t('Order by {time} (Malaysia time)', { time: cutoff })}</p>}<button type="button" onClick={onAdd} className={`mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition focus:outline-none focus:ring-2 focus:ring-amber-400 focus:ring-offset-2 ${theme.button}`}>{added ? t('Added to cart') : product.addonConfig?.groups.length ? t('Customize and add') : t('Add to cart')}<span aria-hidden="true" className="text-lg leading-none">+</span></button></div></article> }

function AddonPicker({ product, selection, onChange, onCancel, onConfirm, theme }: { product: Product; selection: AddonSelection; onChange: (selection: AddonSelection) => void; onCancel: () => void; onConfirm: () => void; theme: StoreTheme }) {
  const { t } = useLanguage()
  const groups = product.addonConfig?.groups ?? []
  const totalAddonSen = addonSelectionTotal(product.addonConfig, selection)
  const valid = groups.every((group) => {
    const count = addonGroupSelectionCount(selection, group.id)
    return count >= Math.max(group.required ? 1 : 0, group.minSelections) && count <= group.maxSelections
  })
  function changeQuantity(groupId: string, optionId: string, amount: number, max: number) {
    const current = selection[groupId]?.[optionId] ?? 0
    const next = Math.max(0, Math.min(100, current + amount))
    const currentGroupCount = addonGroupSelectionCount(selection, groupId)
    if (amount > 0 && currentGroupCount >= max) return
    onChange({ ...selection, [groupId]: { ...(selection[groupId] ?? {}), [optionId]: next } })
  }
  return <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel() }} className="fixed inset-0 z-40 flex items-end justify-center bg-slate-950/50 p-0 sm:items-center sm:p-4"><section role="dialog" aria-modal="true" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl"><div className="flex items-start justify-between gap-4"><div><h2 className="text-lg font-semibold">{product.name}</h2><p className="mt-1 text-sm text-slate-500">{t('Customize your add-ons')}</p></div><button type="button" onClick={onCancel} className="text-2xl leading-none text-slate-400" aria-label={t('Close')}>×</button></div><div className="mt-5 space-y-5">{groups.map((group) => <div key={group.id}><div className="flex items-baseline justify-between gap-3"><h3 className="font-semibold">{group.name}</h3><span className="text-xs text-slate-500">{group.required || group.minSelections > 0 ? t('Required') : t('Optional')} · {t('{count} selected', { count: addonGroupSelectionCount(selection, group.id) })}</span></div><div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">{group.options.filter((option) => option.isAvailable).map((option) => { const quantity = selection[group.id]?.[option.id] ?? 0; return <div key={option.id} className="flex items-center justify-between gap-3 px-3 py-3"><div><p className="font-medium">{option.name}</p><p className="text-xs text-slate-500">{formatSen(option.priceSen)}</p></div><div className="flex items-center gap-2"><button type="button" onClick={() => changeQuantity(group.id, option.id, -1, group.maxSelections)} disabled={quantity === 0} className="h-8 w-8 rounded-lg border border-slate-300 disabled:opacity-40">−</button><span className="w-5 text-center text-sm font-semibold">{quantity}</span><button type="button" onClick={() => changeQuantity(group.id, option.id, 1, group.maxSelections)} disabled={addonGroupSelectionCount(selection, group.id) >= group.maxSelections} className="h-8 w-8 rounded-lg border border-slate-300 disabled:opacity-40">+</button></div></div> })}</div></div>)}</div><div className="mt-5 flex items-center justify-between border-t border-slate-200 pt-4"><div><p className="text-xs text-slate-500">{t('Add-ons')}</p><p className="font-semibold">{formatSen(totalAddonSen)}</p></div><button type="button" disabled={!valid} onClick={onConfirm} className={`rounded-xl px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40 ${theme.button}`}>{t('Add to cart')} · {formatSen(product.priceSen + totalAddonSen)}</button></div></section></div>
}

function StoreLoading() { return <div className="min-h-screen bg-[#f6f7f4] px-4 py-8"><div className="mx-auto max-w-6xl animate-pulse space-y-6"><div className="h-10 w-48 rounded bg-slate-200" /><div className="h-44 rounded-2xl bg-slate-200" /><div className="grid gap-4 sm:grid-cols-3"><div className="h-36 rounded-2xl bg-slate-200" /><div className="h-36 rounded-2xl bg-slate-200" /><div className="h-36 rounded-2xl bg-slate-200" /></div></div></div> }
function StoreMessage({ title, detail, error = false }: { title: string; detail: string; error?: boolean }) { return <div className="flex min-h-screen items-center justify-center bg-[#f6f7f4] px-4 text-center"><div><h1 className={`text-xl font-semibold ${error ? 'text-red-700' : 'text-slate-950'}`}>{title}</h1><p className="mt-2 text-sm text-slate-500">{detail}</p></div></div> }
