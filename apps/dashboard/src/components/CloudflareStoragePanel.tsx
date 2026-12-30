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

const referenceLimits = [
  { service: 'R2', title: 'Class A operations', limit: '1 million / month' },
  { service: 'R2', title: 'Class B operations', limit: '10 million / month' },
  { service: 'R2', title: 'Buckets', limit: '1,000 / account' },
  { service: 'D1', title: 'Rows read', limit: '5 million / day' },
  { service: 'D1', title: 'Rows written', limit: '100,000 rows / day' },
  { service: 'D1', title: 'Databases', limit: '10 databases' },
  { service: 'D1', title: 'Maximum database size', limit: '500 MB / database' },
  { service: 'D1', title: 'Total storage', limit: '5 GB / account' },
  { service: 'D1', title: 'Queries per Worker invocation', limit: '1,000 / invocation' },
  { service: 'D1', title: 'Time Travel', limit: '7 days' },
  { service: 'Workers', title: 'Requests', limit: '100,000 requests / day' },
  { service: 'Workers', title: 'CPU time', limit: '10 ms / invocation' },
  { service: 'Workers', title: 'Subrequests', limit: '50 / request' },
  { service: 'Workers', title: 'Workers', limit: '100 / account' },
  { service: 'Workers', title: 'Cron triggers', limit: '5 / account' },
  { service: 'Pages', title: 'Builds', limit: '500 / month · 1 concurrent' },
  { service: 'Pages', title: 'Build timeout', limit: '20 minutes' },
  { service: 'Pages', title: 'Projects', limit: '100 / account' },
]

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
            <p className="mt-1 text-sm text-slate-600">{t('Free tier: {amount} GB-month / month', { amount: usage.r2.freeGbMonth })}</p>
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
            <p className="mt-1 text-sm text-slate-600">{t('Free tier: {amount} total', { amount: formatBytes(usage.d1.freeBytes) })}</p>
            <Meter used={usage.d1.bytes} limit={usage.d1.freeBytes} />
            <p className="mt-3 text-sm">{t('Remaining: {amount}', { amount: formatBytes(usage.d1.remainingBytes) })}</p>
            {usage.d1.overBytes > 0 && <p className="mt-1 text-sm font-medium text-red-700">{t('Above free storage by {amount}', { amount: formatBytes(usage.d1.overBytes) })}</p>}
            <div className="mt-4 rounded-lg bg-slate-50 p-3"><p className="text-sm">{t('D1 storage charge on the Free plan')}: <strong>US$0.00</strong></p><p className="mt-1 text-xs text-slate-600">{t('At the Free plan storage limit, D1 blocks new writes until space is freed or the plan is upgraded.')}</p></div>
            <p className="mt-3 text-xs text-slate-500">{t('{count} databases', { count: usage.d1.databases })}</p>
          </>}
        </section>
      </div>
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold">{t('Other Cloudflare limits')}</h3>
            <p className="mt-1 text-sm text-slate-600">{t('Free plan reference limits. Account plan and live usage are not available from this view.')}</p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">{t('Reference only')}</span>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {referenceLimits.map((item) => <article key={`${item.service}-${item.title}`} className="rounded-lg border border-slate-200 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{item.service}</p>
            <h4 className="mt-1 font-medium">{t(item.title)}</h4>
            <p className="mt-2 text-sm text-slate-700">{t(item.limit)}</p>
            <p className="mt-2 text-xs text-slate-500">{t('Live usage unavailable')}</p>
          </article>)}
        </div>
      </section>
      <p className="text-xs text-slate-500">{t('Checked {date}. This is a storage estimate, not a Cloudflare invoice.', { date: displayDate(usage.checkedAt) })}</p>
    </>}
  </div>
}
