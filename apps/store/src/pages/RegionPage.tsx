import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getRegion } from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'

type Region = Awaited<ReturnType<typeof getRegion>>

export default function RegionPage() {
  const { slug, regionSlug } = useParams<{ slug: string; regionSlug: string }>()
  const { language } = useLanguage()
  const [region, setRegion] = useState<Region | null>(null)
  const [period, setPeriod] = useState<'lunch' | 'dinner'>(() => new URLSearchParams(window.location.search).get('period') === 'dinner' ? 'dinner' : 'lunch')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    if (!slug || !regionSlug) return
    let active = true
    setStatus('loading')
    getRegion(slug, regionSlug).then((data) => {
      if (active) { setRegion(data); setStatus('ready') }
    }).catch(() => { if (active) setStatus('error') })
    return () => { active = false }
  }, [slug, regionSlug])

  return <div className="min-h-screen bg-[#f6f7f4] text-slate-950">
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-5">
        <div className="min-w-0"><p className="text-sm text-slate-500">{region?.tenantName}</p><h1 className="truncate text-xl font-semibold">{region?.name ?? (status === 'loading' ? '...' : '')}</h1></div>
        <LanguageToggle />
      </div>
    </header>
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h2 className="text-lg font-semibold">{language === 'zh' ? '选择用餐时段和地点' : 'Choose a meal period and store'}</h2>
      {status === 'ready' && <div className="mt-4 flex gap-2" role="group" aria-label={language === 'zh' ? '用餐时段' : 'Meal period'}>{(['lunch', 'dinner'] as const).map((item) => <button key={item} type="button" aria-pressed={period === item} onClick={() => { setPeriod(item); const params = new URLSearchParams(window.location.search); params.set('period', item); window.history.replaceState(null, '', `${window.location.pathname}?${params}`) }} className={`rounded-lg border px-5 py-2.5 text-sm font-semibold ${period === item ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{item === 'lunch' ? (language === 'zh' ? '午餐' : 'Lunch') : (language === 'zh' ? '晚餐' : 'Dinner')}</button>)}</div>}
      {status === 'error' && <p role="alert" className="mt-6 text-red-700">{language === 'zh' ? '区域暂时无法加载，请检查链接。' : 'Region unavailable. Check the link.'}</p>}
      {status === 'ready' && (region?.stores.filter((store) => store.availableMealPeriods.includes(period)).length ?? 0) === 0 && <p className="mt-6 text-slate-600">{language === 'zh' ? '这个时段暂时没有可点餐的地点。' : 'No stores are available for this meal period.'}</p>}
      {status === 'ready' && <div className="mt-5 grid gap-3 sm:grid-cols-2">{region?.stores.filter((store) => store.availableMealPeriods.includes(period)).map((store) =>
        <Link key={store.slug} to={`/${slug}/menu/${regionSlug}/${store.slug}?period=${period}`} className="flex min-h-20 items-center justify-between rounded-lg border border-slate-200 bg-white px-5 py-4 font-medium transition hover:border-slate-500 hover:shadow-sm">
          <span>{store.name}</span><span aria-hidden="true" className="text-slate-400">→</span>
        </Link>,
      )}</div>}
    </main>
  </div>
}
