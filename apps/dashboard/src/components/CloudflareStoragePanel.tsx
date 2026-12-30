import { useEffect, useState } from 'react'
import { ApiError, getCloudflareStorageUsage, type CloudflareStorageUsage } from '../lib/api'
import { useLanguage } from '../lib/i18n'

const GB = 1_000_000_000

function formatBytes(bytes: number) {
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} kB`
  if (bytes < GB) return `${(bytes / 1_000_000).toFixed(2)} MB`
  return `${(bytes / GB).toFixed(4)} GB`
}

function formatUsd(amount: number) {
  return `US$${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(amount)}`
}

function Meter({ used, limit }: { used: number; limit: number }) {
  return <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.min(used, limit)} aria-valuemin={0} aria-valuemax={limit}><div className={`h-full ${used > limit ? 'bg-red-500' : 'bg-amber-500'}`} style={{ width: `${Math.min((used / limit) * 100, 100)}%` }} /></div>
}

export default function CloudflareStoragePanel() {
  const { t, language } = useLanguage()
  const [usage, setUsage] = useState<CloudflareStorageUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function refresh() {
    setLoading(true)
    setError(null)
    try {
      setUsage(await getCloudflareStorageUsage())
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'cloudflare_usage_not_configured'
        ? t('Cloudflare usage API is not configured. Ask the platform administrator to add a read-only token.')
        : t('Could not load Cloudflare usage. Try again.'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void refresh() }, [])
  const displayDate = (value: string) => new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(value))

  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">{t('Cloudflare storage')}</h2><p className="mt-1 text-sm text-slate-500">{t('Usage across the entire Cloudflare account, including development and production.')}</p></div>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50">{t('Refresh usage')}</button>
    </div>
    {loading && !usage && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">{t('Loading storage usage...')}</p>}
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>}
    {usage && <>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-semibold">R2 {t('File storage')}</h3>
          {usage.r2.status === 'error' ? <p className="mt-3 text-sm text-red-700">{t('R2 usage is unavailable. Check token permissions and try again.')}</p> : <>
            <p className="mt-4 text-3xl font-semibold">{formatBytes(usage.r2.bytes)}</p>
            <p className="mt-1 text-sm text-slate-600">{t('{a} Class A and {b} Class B operations this period', { a: usage.r2.classA.toLocaleString(), b: usage.r2.classB.toLocaleString() })}</p>
            <Meter used={usage.r2.bytes} limit={usage.r2.freeGbMonth * GB} />
            <p className="mt-3 text-sm">{t('Remaining at current size: {amount}', { amount: formatBytes(Math.max(0, usage.r2.freeGbMonth * GB - usage.r2.bytes)) })}</p>
            {usage.r2.bytes > usage.r2.freeGbMonth * GB && <p className="mt-1 text-sm font-medium text-red-700">{t('Above free storage by {amount}', { amount: formatBytes(usage.r2.bytes - usage.r2.freeGbMonth * GB) })}</p>}
            <div className="mt-4 rounded-lg bg-amber-50 p-3"><p className="text-sm text-amber-950">{t('Estimated R2 storage charge if held for one month')}: <strong>{formatUsd(usage.r2.monthlyStorageEstimateUsd)}</strong></p><p className="mt-1 text-xs text-amber-900">{t('Estimate uses Standard storage at US${rate}/GB-month for existing subscriptions. Actual billing uses daily peaks and rounding; operations and other Cloudflare charges are excluded.', { rate: usage.r2.rateUsdPerGbMonth })}</p></div>
            <p className="mt-3 text-xs text-slate-500">{t('{buckets} buckets · {objects} objects · measured {date}', { buckets: usage.r2.buckets, objects: usage.r2.objects, date: displayDate(usage.r2.measuredAt) })}</p>
          </>}
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-semibold">D1 {t('Database storage')}</h3>
          {usage.d1.status === 'error' ? <p className="mt-3 text-sm text-red-700">{t('D1 usage is unavailable. Check token permissions and try again.')}</p> : <>
            <p className="mt-4 text-3xl font-semibold">{formatBytes(usage.d1.bytes)}</p>
            <p className="mt-1 text-sm text-slate-600">{t('Plan: {plan} · {count} / {limit} databases', { plan: usage.plans.workers, count: usage.d1.databases.toLocaleString(), limit: usage.d1.databaseLimit.toLocaleString() })}</p>
            <Meter used={usage.d1.bytes} limit={usage.d1.storageLimitBytes} />
            <p className="mt-3 text-sm">{t('{used} / {limit} storage', { used: formatBytes(usage.d1.bytes), limit: formatBytes(usage.d1.storageLimitBytes) })}</p>
            <p className="mt-2 text-sm">{t('{used} / {limit} rows read this billing period', { used: usage.d1.rowsRead.toLocaleString(), limit: usage.d1.rowsReadLimit.toLocaleString() })}</p>
            <Meter used={usage.d1.rowsRead} limit={usage.d1.rowsReadLimit} />
            <p className="mt-3 text-sm">{t('{used} / {limit} rows written this billing period', { used: usage.d1.rowsWritten.toLocaleString(), limit: usage.d1.rowsWrittenLimit.toLocaleString() })}</p>
            <Meter used={usage.d1.rowsWritten} limit={usage.d1.rowsWrittenLimit} />
            <p className="mt-3 text-xs text-slate-500">{t('{count} databases', { count: usage.d1.databases })}</p>
          </>}
        </section>
      </div>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold">Workers {t('usage this billing period')}</h3>
            <p className="mt-1 text-sm text-slate-600">{t('Plan: {plan}', { plan: usage.plans.workers })}</p>
          </div>
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700">{t('Live Cloudflare data')}</span>
        </div>
        {usage.workers.status === 'ok' ? <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div><p className="text-sm">{t('{used} / {limit} requests', { used: usage.workers.requests.toLocaleString(), limit: usage.workers.requestLimit.toLocaleString() })}</p><Meter used={usage.workers.requests} limit={usage.workers.requestLimit} /></div>
          <div><p className="text-sm">{t('{used} / {limit} CPU time', { used: `${(usage.workers.cpuTimeMs / 1000).toFixed(2)} s`, limit: `${(usage.workers.cpuTimeLimitMs / 1000).toFixed(0)} s` })}</p><Meter used={usage.workers.cpuTimeMs} limit={usage.workers.cpuTimeLimitMs} /></div>
        </div> : <p className="mt-3 text-sm text-red-700">{t('Workers usage is unavailable. Check token permissions and try again.')}</p>}
        <p className="mt-4 text-xs text-slate-500">{t('Billing period: {start} – {end}', { start: displayDate(usage.period.start), end: displayDate(usage.period.end) })}</p>
      </section>
      <p className="text-xs text-slate-500">{t('Checked {date}. This is a storage estimate, not a Cloudflare invoice.', { date: displayDate(usage.checkedAt) })}</p>
    </>}
  </div>
}
