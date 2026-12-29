import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useCart } from '../cart/CartContext'
import type { CartLine } from '../cart/CartContext'
import { cartLineKey } from '../cart/CartContext'
import { ApiError, formatSen, getStore, submitOrder, type StoreInfo } from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { getPublicStorePath, getStoreUrlBase } from '../lib/storePath'
import { addonSelectionTotal, getSelectedAddonCounts } from '../lib/addons'
import { saveOrderHistory } from '../lib/orderHistory'
function newIdempotencyKey(): string { return crypto.randomUUID() }

type CustomerProfile = { name: string; phone: string }

function customerProfileStorageKey(tenantSlug: string | undefined) {
  return tenantSlug ? `customer-profile:v1:${tenantSlug}` : null
}

function readCustomerProfile(tenantSlug: string | undefined): CustomerProfile {
  const key = customerProfileStorageKey(tenantSlug)
  if (!key) return { name: '', phone: '' }
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { name: '', phone: '' }
    const parsed = JSON.parse(raw) as Partial<CustomerProfile>
    return {
      name: typeof parsed.name === 'string' ? parsed.name : '',
      phone: typeof parsed.phone === 'string' ? parsed.phone.replace(/\D/g, '').slice(0, 11) : '',
    }
  } catch {
    return { name: '', phone: '' }
  }
}

function saveCustomerProfile(tenantSlug: string | undefined, profile: CustomerProfile) {
  const key = customerProfileStorageKey(tenantSlug)
  if (!key) return
  try { localStorage.setItem(key, JSON.stringify(profile)) } catch { /* storage may be unavailable */ }
}

function isValidMalaysianMobile(phone: string) {
  return /^01[1-9]\d{7,8}$/.test(phone)
}

type CartOrderDetailsProps = Pick<ReturnType<typeof useCart>, 'lines' | 'setQuantity' | 'removeItem' | 'subtotalSen' | 'deliveryFeeSen' | 'pricingRuleName' | 'totalSen'> & {
  t: ReturnType<typeof useLanguage>['t']
}

function CartOrderDetails({ lines, setQuantity, removeItem, subtotalSen, deliveryFeeSen, pricingRuleName, totalSen, t }: CartOrderDetailsProps) {
  return <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
    <div className="border-b border-slate-100 px-5 py-4"><h2 className="font-semibold">{t("Order details")}</h2></div>
    <div className="divide-y divide-slate-100">{lines.map((line: CartLine) => {
      const unitTotal = line.product.priceSen + addonSelectionTotal(line.product.addonConfig, line.options ?? {})
      const addonCounts = getSelectedAddonCounts(line.product.addonConfig, line.options ?? {}, line.quantity)
      return <div key={cartLineKey(line.product, line.options)} className="flex items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0"><p className="truncate font-medium">{line.product.name}</p>
          {line.product.serviceDate && line.product.servicePeriod && <p className="mt-1 text-xs text-amber-700">{line.product.serviceDate} · {t(line.product.servicePeriod === "lunch" ? "Lunch" : "Dinner")}</p>}
          {addonCounts.map((addon) => <p key={addon.groupName + addon.optionName} className="mt-1 text-xs text-slate-500">{addon.groupName}: {addon.optionName} ×{addon.quantity}</p>)}
          <p className="mt-1 text-sm text-slate-500">{formatSen(unitTotal)} {t("per item")} · {line.quantity} ×</p>
        </div>
        <div className="flex shrink-0 items-center gap-2"><button type="button" aria-label={t("Decrease {name}", { name: line.product.name })} onClick={() => setQuantity(line.product, line.options ?? {}, line.quantity - 1)} className="h-8 w-8 rounded-lg border border-slate-300 text-lg leading-none hover:bg-slate-50">−</button><span className="w-6 text-center text-sm font-semibold">{line.quantity}</span><button type="button" aria-label={t("Increase {name}", { name: line.product.name })} onClick={() => setQuantity(line.product, line.options ?? {}, Math.min(100, line.quantity + 1))} className="h-8 w-8 rounded-lg border border-slate-300 text-lg leading-none hover:bg-slate-50">+</button><button type="button" onClick={() => removeItem(line.product, line.options ?? {})} className="ml-2 text-xs font-medium text-slate-400 hover:text-red-600">{t("Remove")}</button></div>
      </div>
    })}</div>
    <div className="space-y-2 border-t border-slate-100 px-5 py-4"><div className="flex items-center justify-between text-sm"><span>{t("Items subtotal")}</span><span>{formatSen(subtotalSen)}</span></div>{deliveryFeeSen > 0 && <div className="flex items-center justify-between text-sm text-slate-600"><span>{t("Delivery fee")} · {pricingRuleName}</span><span>{formatSen(deliveryFeeSen)}</span></div>}<div className="flex items-center justify-between pt-1 text-lg font-semibold"><span>{t("Total")}</span><span>{formatSen(totalSen)}</span></div></div>
  </section>
}


export default function CartPage() {
  const { slug, regionSlug, locationSlug } = useParams<{ slug: string; regionSlug?: string; locationSlug?: string }>()
  const location = useLocation()
  const storePath = getPublicStorePath(slug, regionSlug, locationSlug)
  const storeUrlBase = getStoreUrlBase(slug, regionSlug, locationSlug)
  const navigate = useNavigate()
  const { lines, setQuantity, removeItem, totalSen, subtotalSen, deliveryFeeSen, pricingRuleName, clear } = useCart()
  const { t, language } = useLanguage()
  const [name, setName] = useState(() => readCustomerProfile(slug).name)
  const [phone, setPhone] = useState(() => readCustomerProfile(slug).phone)
  const [receipt, setReceipt] = useState<File | null>(null)
  const [store, setStore] = useState<StoreInfo | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [idempotencyKey] = useState(newIdempotencyKey)
  const storeSlug = storePath
  const validPhone = isValidMalaysianMobile(phone)
  const phoneError = phone.length > 0 && !validPhone
  useEffect(() => { if (storePath) void getStore(storePath).then(setStore).catch(() => setStore(null)) }, [storePath])
  useEffect(() => {
    const profile = readCustomerProfile(slug)
    setName(profile.name)
    setPhone(profile.phone)
  }, [slug])
  const canSubmit = !submitting && lines.length > 0 && name.length > 0 && validPhone && receipt !== null
  const bankInfo = store?.businessInfo
  const hasBankInfo = Boolean(bankInfo?.bankName || bankInfo?.bankAccountNumber || bankInfo?.bankAccountName)

  function chooseReceipt(file: File | undefined) {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(file.type) || file.size === 0) {
      setReceipt(null); setError(t('Choose an image or PDF receipt.')); return
    }
    if (file.size > 5 * 1024 * 1024) {
      setReceipt(null); setError(t('Payment receipt is too large.')); return
    }
    setReceipt(file); setError(null)
  }

  async function handleCheckout() {
    if (!canSubmit) return
    setSubmitting(true); setError(null)
    try {
      const order = await submitOrder(storeSlug, {
        idempotencyKey,
        customer: { name, phone },
        items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity, serviceDate: line.product.serviceDate ?? undefined, options: line.options })),
      }, receipt!)
      if (slug && regionSlug && locationSlug) saveOrderHistory(slug, order, { regionSlug, locationSlug })
      clear(); navigate(`${storeUrlBase}/order/${order.orderId}${location.search}`, { state: order })
    } catch (err) {
      const cutoff = err instanceof ApiError && err.cutoffAt ? new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(err.cutoffAt)) : null
      setError(err instanceof ApiError && err.code === 'order_cutoff_passed' ? cutoff ? t('The order deadline ({cutoff}, Malaysia time) has passed. Please choose another date.', { cutoff }) : t('The order deadline for a meal in your cart has passed. Please choose another date.') : err instanceof ApiError && err.code === 'invalid_order' ? t('A meal in your cart has closed or is no longer available. Please return to the menu.') : err instanceof ApiError && err.code === 'invalid_input' ? t('Please check your name and phone number.') : err instanceof ApiError && err.code === 'file_too_large' ? t('Payment receipt is too large.') : err instanceof ApiError && (err.code === 'invalid_file' || err.code === 'payment_receipt_required') ? t('Choose an image or PDF receipt.') : t('Order submission failed. Please try again later.'))
    } finally { setSubmitting(false) }
  }

  return <div className="min-h-screen bg-[#f6f7f4] text-slate-950">
    <header className="border-b border-slate-200 bg-white"><div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4 sm:px-6"><div className="flex items-center gap-4"><Link to={`${storeUrlBase}${location.search}`} className="text-sm font-medium text-slate-500 hover:text-slate-950">← {t('Back to menu')}</Link><h1 className="text-xl font-semibold">{t('Confirm order')}</h1></div><LanguageToggle /></div></header>
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
      {lines.length > 0 && <CartOrderDetails lines={lines} setQuantity={setQuantity} removeItem={removeItem} subtotalSen={subtotalSen} deliveryFeeSen={deliveryFeeSen} pricingRuleName={pricingRuleName} totalSen={totalSen} t={t} />}
      {lines.length === 0 ? <section className="rounded-2xl border border-slate-200 bg-white px-5 py-16 text-center"><p className="font-medium">{t('Your cart is empty')}</p><Link to={`${storeUrlBase}${location.search}`} className="mt-4 inline-flex rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white">{t('Choose products')}</Link></section> : <>

        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold">{t('Contact details')}</h2>
          <p className="mt-1 text-sm text-slate-500">{t('The store will contact you by phone to confirm your order.')}</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium">
              {t('Name')} <span className="text-xs font-normal text-slate-500">{t('1–3 English letters')}</span>
              <input
                required
                value={name}
                onChange={(event) => {
                  const nextName = event.target.value.replace(/[^A-Za-z]/g, '').slice(0, 3)
                  setName(nextName)
                  saveCustomerProfile(slug, { name: nextName, phone })
                }}
                maxLength={3}
                spellCheck={false}
                className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2.5 font-normal outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                placeholder={t('e.g. Tan')}
              />
            </label>
            <label className="text-sm font-medium">
              {t('Phone number')}
              <input
                required
                type="tel"
                inputMode="numeric"
                pattern="01[1-9][0-9]{7,8}"
                value={phone}
                onChange={(event) => {
                  const nextPhone = event.target.value.replace(/\D/g, '').slice(0, 11)
                  setPhone(nextPhone)
                  saveCustomerProfile(slug, { name, phone: nextPhone })
                }}
                maxLength={11}
                aria-invalid={phoneError}
                aria-describedby={phoneError ? 'phone-error' : undefined}
                className={`mt-2 w-full rounded-xl border px-3 py-2.5 font-normal outline-none focus:ring-2 ${phoneError ? 'border-red-400 focus:border-red-500 focus:ring-red-100' : 'border-slate-300 focus:border-amber-500 focus:ring-amber-100'}`}
                placeholder={t('e.g. 0123456789')}
              />
              {phoneError && <p id="phone-error" role="alert" className="mt-1 text-xs text-red-600">{t('Enter a valid Malaysian mobile number starting with 011 to 019, with 10 or 11 digits.')}</p>}
            </label>
          </div>
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold">{t('Payment details')}</h2>
          {store?.paymentQrUrl && <div className="mt-4 text-center"><p className="text-sm text-slate-600">{t('Pay using this QR code')}</p><img src={store.paymentQrUrl} alt={t('Seller payment QR code')} className="mx-auto mt-3 max-h-56 rounded-lg" /></div>}
          {hasBankInfo && <div className="mt-4 space-y-1 rounded-lg bg-slate-50 p-4 text-sm"><p className="font-semibold">{t('Bank transfer')}</p>{bankInfo?.bankName && <p>{t('Bank')}: {bankInfo.bankName}</p>}{bankInfo?.bankAccountNumber && <p>{t('Account number')}: {bankInfo.bankAccountNumber}</p>}{bankInfo?.bankAccountName && <p>{t('Account name')}: {bankInfo.bankAccountName}</p>}</div>}
          <label className="mt-5 block text-sm font-medium">{t('Payment receipt (required)')}
            <input type="file" required accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(event) => chooseReceipt(event.target.files?.[0])} className="mt-2 block w-full rounded-xl border border-slate-300 px-3 py-3 text-sm" />
          </label>
          <p className="mt-2 text-xs text-slate-500">{t('Upload an image or PDF, up to 5 MB, before submitting.')}</p>
        </section>
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        <button type="button" onClick={() => void handleCheckout()} disabled={!canSubmit} className="w-full rounded-xl bg-slate-950 px-4 py-3.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50">{submitting ? t('Submitting...') : `${t('Submit order')} · ${formatSen(totalSen)}`}</button>
      </>}
    </main>
  </div>
}
