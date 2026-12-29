import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { formatSen } from '../lib/api'
import { clearOrderHistory, getOrderHistory, type OrderHistoryRecord } from '../lib/orderHistory'
import { LanguageToggle, useLanguage } from '../lib/i18n'

export default function MyOrdersPage() {
  const { slug } = useParams<{ slug: string }>()
  const location = useLocation()
  const { t, language } = useLanguage()
  const regionFromUrl = new URLSearchParams(location.search).get('region')
  const [orders, setOrders] = useState<OrderHistoryRecord[]>(() => getOrderHistory(slug ?? ''))
  const backUrl = slug && regionFromUrl ? `/${slug}/menu/${regionFromUrl}` : null

  function clearHistory() {
    if (!slug || !window.confirm(t('Clear saved order history on this device?'))) return
    clearOrderHistory(slug)
    setOrders([])
  }

  return <div className="min-h-screen bg-[#f6f7f4] text-slate-950">
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-5">
        <div>
          {backUrl && <Link to={backUrl} className="text-sm font-medium text-slate-500 hover:text-slate-950">← {t('Back to store selection')}</Link>}
          <h1 className="mt-1 text-xl font-semibold">{t('My orders')}</h1>
        </div>
        <LanguageToggle />
      </div>
    </header>
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-8">
      <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">{t('Saved on this device only. Clearing browser data or changing devices will remove these records.')}</p>
      {orders.length === 0 ? <section className="rounded-2xl border border-slate-200 bg-white px-5 py-16 text-center"><p className="font-medium">{t('No saved orders yet.')}</p>{backUrl && <Link to={backUrl} className="mt-4 inline-flex rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white">{t('Choose a store')}</Link>}</section> : <>
        <div className="space-y-3">{orders.map((order) => <OrderCard key={order.orderId} order={order} language={language} t={t} />)}</div>
        <button type="button" onClick={clearHistory} className="text-sm font-medium text-red-600 hover:text-red-800">{t('Clear order history')}</button>
      </>}
    </main>
  </div>
}

function OrderCard({ order, language, t }: { order: OrderHistoryRecord; language: 'zh' | 'en'; t: ReturnType<typeof useLanguage>['t'] }) {
  const firstItem = order.items?.find((item) => item.date || item.period)
  const date = firstItem?.date ? formatDate(firstItem.date, language) : null
  const period = firstItem?.period ? t(firstItem.period === 'lunch' ? 'Lunch' : 'Dinner') : null
  const orderUrl = `/${order.tenantSlug}/menu/${order.regionSlug}/${order.locationSlug}/order/${order.orderId}`
  return <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="font-mono text-sm font-semibold">{order.orderNumber}</p>{order.storeName && <p className="mt-1 text-sm text-slate-600">{t('Store name')}: <span className="font-medium text-slate-950">{order.storeName}</span></p>}</div>
      <p className="text-lg font-semibold">{formatSen(order.totalSen)}</p>
    </div>
    {(date || period) && <p className="mt-3 text-sm text-slate-600">{period}{period && date ? ' · ' : ''}{date}</p>}
    <p className="mt-2 text-xs text-slate-500">{t('Submitted')}: {formatDateTime(order.savedAt, language)}</p>
    <Link to={orderUrl} className="mt-4 inline-flex rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 hover:border-slate-500">{t('View order')}</Link>
  </article>
}

function formatDate(date: string, language: 'zh' | 'en') {
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(`${date}T12:00:00+08:00`))
}

function formatDateTime(date: string, language: 'zh' | 'en') {
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(date))
}
