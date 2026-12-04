import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useCart, cartLineKey, type CartLine } from '../cart/CartContext'
import { ApiError, formatSen, submitOrder, type AddonSelection, type OrderSummaryItem } from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { getPublicStorePath, getStoreUrlBase } from '../lib/storePath'
import { addonSelectionTotal } from '../lib/addons'
import { normalizePhone } from '../../../../shared/contact'
import { readContact, saveContact, saveConfirmation } from '../lib/orderStorage'
import { useStore } from '../lib/StoreContext'
import AddonPicker from '../components/AddonPicker'
import OrderContext from '../components/OrderContext'
import OrderSummary from '../components/OrderSummary'

export default function CartPage() {
  const { slug, regionSlug, locationSlug } = useParams<{ slug: string; regionSlug?: string; locationSlug?: string }>()
  const path = getPublicStorePath(slug, regionSlug, locationSlug)
  const base = getStoreUrlBase(slug, regionSlug, locationSlug)
  const navigate = useNavigate()
  const { lines, addItem, editPortion, setQuantity, removeItem, totalSen, deliveryFeeSen, clear } = useCart()
  const { store, status } = useStore()
  const { t } = useLanguage()
  const [savedContact] = useState(() => readContact(slug ?? ''))
  const [name, setName] = useState(savedContact?.name ?? '')
  const [phone, setPhone] = useState(savedContact?.phone ?? '')
  const [remember, setRemember] = useState(!!savedContact)
  const [remark, setRemark] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [configuring, setConfiguring] = useState<{ line: CartLine; editing: boolean } | null>(null)
  const phoneValid = normalizePhone(phone)
  const summaryItems: OrderSummaryItem[] = lines.map((line) => ({
    name: line.product.name, quantity: line.quantity,
    basePriceSen: line.product.priceSen,
    unitPriceSen: line.product.priceSen + addonSelectionTotal(line.product.addonConfig, line.options),
    serviceDate: line.product.serviceDate ?? line.serviceDate ?? null,
    servicePeriod: line.product.servicePeriod ?? line.servicePeriod ?? null,
    addons: (line.product.addonConfig?.groups ?? []).flatMap((group) => group.options.flatMap((option) => {
      const quantity = line.options[group.id]?.[option.id] ?? 0
      return quantity ? [{ groupName: group.name, name: option.name, quantity, unitPriceSen: option.priceSen }] : []
    })),
  }))
  function addSame(line: CartLine) {
    try { addItem(line.product, line.options, 1, { serviceDate: line.serviceDate ?? null, servicePeriod: line.servicePeriod ?? null }); setError(null) }
    catch { setError(t('The cart limit has been reached. Reduce the quantity or remove an item.')) }
  }
  function confirmChoices(selection: AddonSelection) {
    if (!configuring) return
    if (configuring.editing) editPortion(cartLineKey(configuring.line.product, configuring.line.options, configuring.line), selection)
    else addItem(configuring.line.product, selection, 1, { serviceDate: configuring.line.serviceDate ?? null, servicePeriod: configuring.line.servicePeriod ?? null })
    setConfiguring(null); setError(null)
  }
  async function handleCheckout() {
    if (submitting || !lines.length || !store || !name.trim() || !phoneValid) return
    setSubmitting(true); setError(null)
    try {
      const contact = { name: name.trim(), phone: phoneValid }
      const order = await submitOrder(path, { idempotencyKey, customer: contact, remark: remark.trim() || undefined,
        items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity, serviceDate: line.product.serviceDate ?? undefined, options: line.options })) })
      saveContact(slug ?? '', remember ? contact : null)
      saveConfirmation(path, order)
      clear()
      navigate(base + '/order/' + order.orderId, { state: order })
    } catch (reason) {
      setError(reason instanceof ApiError && reason.code === 'invalid_order' ? t('A meal or choice in your cart has changed or closed. Please return to the menu.')
        : reason instanceof ApiError && reason.code === 'invalid_input' ? t('Please check your name and phone number.') : t('Order submission failed. Please try again later.'))
    } finally { setSubmitting(false) }
  }
  return <div className="min-h-screen bg-[#f6f7f4] text-slate-950">
    <header className="border-b border-slate-200 bg-white"><div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6"><div><Link to={base} className="text-sm text-slate-600">{t('Back to menu')}</Link><h1 className="mt-1 text-xl font-semibold">{t('Confirm order')}</h1></div><LanguageToggle /></div></header>
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
      {store && <OrderContext location={store.location?.name ?? store.name} region={store.region} slots={summaryItems.length ? summaryItems : [{ serviceDate: store.malaysiaDate, servicePeriod: store.deliveryPeriod }]} />}
      {status === 'loading' && <p role="status" className="text-sm text-slate-600">{t('Loading delivery details...')}</p>}
      {(status === 'error' || status === 'not-found') && <p role="alert" className="text-sm text-red-700">{t('Delivery details could not be loaded. Please return to the menu and try again.')}</p>}
      {!lines.length ? <section className="rounded-xl bg-white px-5 py-12 text-center"><p>{t('Your cart is empty')}</p><Link to={base} className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-slate-950 px-5 text-sm font-semibold text-white">{t('Choose products')}</Link></section> : <>
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold">{t('Portions and requirements')}</h2>
          <div className="divide-y divide-slate-200">{lines.map((line) => <article key={cartLineKey(line.product, line.options, line)} className="p-5">
            <div className="flex items-start justify-between gap-3"><h3 className="min-w-0 break-words font-semibold">{line.product.name}</h3><span className="shrink-0 rounded bg-amber-50 px-2 py-1 text-sm font-semibold">{line.quantity === 1 ? t('1 portion') : t('{count} portions', { count: line.quantity })}</span></div>
            <p className="mt-2 text-sm text-slate-600">{t('Each portion')}: {(line.product.addonConfig?.groups ?? []).flatMap((group) => group.options.filter((option) => (line.options[group.id]?.[option.id] ?? 0) > 0).map((option) => option.name + ((line.options[group.id]?.[option.id] ?? 0) > 1 ? ' ×' + line.options[group.id][option.id] : ''))).join(' / ') || t('Standard preparation')}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={submitting || line.quantity >= 100} onClick={() => addSame(line)} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm disabled:opacity-40">{t('Same choices, one more')}</button>
              {!!line.product.addonConfig?.groups.length && <>
                <button type="button" disabled={submitting} onClick={() => setConfiguring({ line, editing: false })} className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm disabled:opacity-40">{t('Add with different choices')}</button>
                <button type="button" disabled={submitting} onClick={() => setConfiguring({ line, editing: true })} className="min-h-11 rounded-lg px-3 text-sm font-medium text-amber-800 underline underline-offset-4 disabled:opacity-40">{t('Edit one portion')}</button>
              </>}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4">
              <button type="button" disabled={submitting} onClick={() => setQuantity(line.product, line.options, line.quantity - 1, { serviceDate: line.serviceDate ?? null, servicePeriod: line.servicePeriod ?? null })} className="min-h-11 text-sm text-slate-600">{t('Remove one portion')}</button>
              {line.quantity > 1 && <button type="button" disabled={submitting} onClick={() => removeItem(line.product, line.options, { serviceDate: line.serviceDate ?? null, servicePeriod: line.servicePeriod ?? null })} className="min-h-11 text-sm text-red-700">{t('Remove all these portions')}</button>}
            </div>
          </article>)}</div>
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-5"><OrderSummary items={summaryItems} deliveryFeeSen={deliveryFeeSen} totalSen={totalSen} /></section>
        <form onSubmit={(event) => { event.preventDefault(); void handleCheckout() }} className="space-y-5">
          <fieldset disabled={submitting} className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold">{t('Contact details')}</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium">{t('Name')}<input required autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 px-3 font-normal" /></label>
              <label className="text-sm font-medium">{t('Phone number')}<input required type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={40} aria-invalid={!!phone && !phoneValid} aria-describedby="phone-hint" placeholder={t('e.g. 0123456789')} className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 px-3 font-normal" /></label>
            </div>
            <p id="phone-hint" className={phone && !phoneValid ? 'mt-2 text-sm text-red-700' : 'mt-2 text-xs text-slate-500'}>{t('Use 7–15 digits, with an optional country code. Spaces and hyphens are accepted.')}</p>
            <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 text-sm"><input type="checkbox" checked={remember} onChange={(event) => { setRemember(event.target.checked); if (!event.target.checked) saveContact(slug ?? '', null) }} className="h-5 w-5 accent-slate-950" />{t('Remember my name and phone on this device')}</label>
            <label className="mt-4 block text-sm font-medium">{t('Order remark')}<textarea value={remark} onChange={(event) => setRemark(event.target.value)} maxLength={500} rows={2} placeholder={t('Delivery instructions or other notes')} className="mt-2 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" /></label>
          </fieldset>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <p className="text-sm text-slate-600">{t('Check the date, delivery location and each portion before submitting.')}</p>
          <button type="submit" disabled={submitting || !store || !name.trim() || !phoneValid} className="min-h-12 w-full rounded-xl bg-slate-950 px-4 py-3.5 text-sm font-semibold text-white disabled:opacity-40">{submitting ? t('Submitting...') : t('Submit order') + ' · ' + formatSen(totalSen)}</button>
        </form>
      </>}
    </main>
    {configuring && <AddonPicker product={configuring.line.product} initialSelection={configuring.editing ? configuring.line.options : {}} editing={configuring.editing} onCancel={() => setConfiguring(null)} onConfirm={confirmChoices} />}
  </div>
}
