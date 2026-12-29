import { Link, useLocation, useParams } from 'react-router-dom'
import { formatSen, type CreateOrderResponse } from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { getOrderHistory } from '../lib/orderHistory'

export default function OrderConfirmationPage() {
  const { slug, regionSlug, orderId } = useParams<{ slug: string; regionSlug?: string; locationSlug?: string; orderId?: string }>()
  const location = useLocation()
  const regionUrl = slug && regionSlug ? `/${slug}/menu/${regionSlug}${location.search}` : '/'
  const order = (location.state as CreateOrderResponse | null) ?? (slug && orderId ? getOrderHistory(slug).find((item) => item.orderId === orderId) ?? null : null)
  const { t, language } = useLanguage()
  const mealDate = (date: string | null) => date
    ? new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(`${date}T12:00:00+08:00`))
    : t('Not specified')

  return <div className="flex min-h-screen items-center justify-center bg-[#f6f7f4] px-4 py-8 text-slate-950">
    <section className="relative w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 text-center shadow-sm">
      <div className="absolute right-4 top-4"><LanguageToggle /></div>
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-2xl text-emerald-700">✓</div>
      <h1 className="mt-5 text-2xl font-semibold">{t('Order submitted')}</h1>
      {order ? <>
        <p className="mt-3 text-slate-600">{t('Order number')} <span className="font-mono font-semibold text-slate-950">{order.orderNumber}</span></p>
        {order.storeName && <p className="mt-2 text-sm text-slate-600">{t('Store name')}: <span className="font-medium text-slate-950">{order.storeName}</span></p>}
        <div className="mt-5 rounded-xl bg-slate-50 p-4 text-left">
          <h2 className="font-semibold">{t('Order details')}</h2>
          <ul className="mt-3 space-y-3">{order.items?.map((item, index) => <li key={index} className="border-t border-slate-200 pt-3 text-sm">
            <p className="font-medium">{item.name} ×{item.quantity}</p>
            <p className="mt-1 text-slate-600">{item.period ? t(item.period === 'lunch' ? 'Lunch' : 'Dinner') : t('Not specified')} · {mealDate(item.date)}</p>
          </li>)}</ul>
        </div>
        <div className="mt-4 space-y-1 text-sm"><p>{t('Items subtotal')}: {formatSen(order.totalSen - order.deliveryFeeSen)}</p>{order.deliveryFeeSen > 0 && <p>{t('Delivery fee')} · {order.pricingRuleName}: {formatSen(order.deliveryFeeSen)}</p>}<p className="pt-1 text-lg font-semibold">{t('Total')}: {formatSen(order.totalSen)}</p></div>
        <p className="mt-4 text-sm text-emerald-700">{t('Payment receipt uploaded')}</p>
      </> : <p className="mt-4 text-sm text-slate-500">{t('The order has been submitted. Keep the store contact details for confirmation.')}</p>}
      <Link to={regionUrl} className="mt-7 inline-flex rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white">{t('Continue ordering')}</Link>
      {slug && regionSlug && <Link to={`/${slug}/orders?region=${encodeURIComponent(regionSlug)}`} className="mt-3 inline-flex rounded-xl border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-800">{t('My orders')}</Link>}
    </section>
  </div>
}
