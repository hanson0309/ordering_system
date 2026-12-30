import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getRegion } from '../lib/api'
import { defaultServiceDate } from '../lib/defaultServiceDate'
import { LanguageToggle, useLanguage } from '../lib/i18n'

type Region = Awaited<ReturnType<typeof getRegion>>

export default function RegionPage() {
  const { slug, regionSlug } = useParams<{ slug: string; regionSlug: string }>()
  const { language } = useLanguage()
  const query = new URLSearchParams(window.location.search)
  const [region, setRegion] = useState<Region | null>(null)
  const [selectedDate, setSelectedDate] = useState<string | null>(() => query.get('date'))
  const [autoSelectDate, setAutoSelectDate] = useState(() => !query.has('date'))
  const [period, setPeriod] = useState<'lunch' | 'dinner'>(() => query.get('period') === 'dinner' ? 'dinner' : 'lunch')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const effectiveDate = selectedDate ?? region?.today ?? ''
  const storesForPeriod = useMemo(() => region?.stores.filter((store) => store.availableMealPeriods.includes(period)) ?? [], [period, region])

  useEffect(() => {
    if (!slug || !regionSlug) return
    let active = true
    setStatus('loading')
    getRegion(slug, regionSlug, selectedDate ?? undefined).then((data) => {
      if (active) {
        if (!selectedDate || selectedDate < data.today) {
          if (selectedDate) setAutoSelectDate(true)
          setSelectedDate(data.today)
          return
        }
        if (autoSelectDate && selectedDate === data.today) {
          const nextDate = defaultServiceDate(data.today, data.availableDates, data.stores.length > 0, new Date())
          if (nextDate !== selectedDate) {
            setAutoSelectDate(false)
            setSelectedDate(nextDate)
            setPeriod('lunch')
            updateUrl(nextDate, 'lunch')
            return
          }
        }
        setRegion(data)
        setStatus('ready')
      }
    }).catch(() => { if (active) setStatus('error') })
    return () => { active = false }
  }, [slug, regionSlug, selectedDate, autoSelectDate])

  useEffect(() => {
    if (status !== 'ready' || !region || storesForPeriod.length > 0) return
    const other: 'lunch' | 'dinner' = period === 'lunch' ? 'dinner' : 'lunch'
    if (region.stores.some((store) => store.availableMealPeriods.includes(other))) {
      setPeriod(other)
      updateUrl(effectiveDate, other)
    }
  }, [effectiveDate, period, region, status, storesForPeriod.length])

  function updateUrl(date: string, nextPeriod: 'lunch' | 'dinner') {
    const params = new URLSearchParams(window.location.search)
    if (date) params.set('date', date)
    params.set('period', nextPeriod)
    window.history.replaceState(null, '', `${window.location.pathname}?${params}`)
  }

  function changeDate(date: string) {
    setAutoSelectDate(false)
    setSelectedDate(date)
    setPeriod('lunch')
    updateUrl(date, 'lunch')
  }

  return <div className="min-h-screen bg-[#f6f7f4] text-slate-950">
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-5">
        <div className="min-w-0"><p className="text-sm text-slate-500">{region?.tenantName}</p><h1 className="truncate text-xl font-semibold">{region?.name ?? (status === 'loading' ? '...' : '')}</h1></div>
        {slug && regionSlug && <Link to={`/${slug}/orders?region=${encodeURIComponent(regionSlug)}`} className="ml-auto rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">{language === 'zh' ? '我的订单' : 'My orders'}</Link>}
        <LanguageToggle />
      </div>
    </header>
    <main className="mx-auto max-w-3xl px-4 py-8">
      <h2 className="text-lg font-semibold">{language === 'zh' ? '选择日期、用餐时段和地点' : 'Choose a date, meal period and store'}</h2>
      {status === 'ready' && region && <>
        <label className="mt-4 flex w-full max-w-sm flex-col gap-2 text-sm font-semibold text-slate-800">
          {language === 'zh' ? '供餐日期' : 'Meal date'}
          <select value={effectiveDate} onChange={(event) => changeDate(event.target.value)} className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base font-medium shadow-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100">
            {(region.availableDates.length ? region.availableDates : [region.today]).map((date) => <option key={date} value={date}>{formatServiceDate(date, language, region.today)}</option>)}
          </select>
        </label>
        <div className="mt-4 flex gap-2" role="group" aria-label={language === 'zh' ? '用餐时段' : 'Meal period'}>{(['lunch', 'dinner'] as const).map((item) => <button key={item} type="button" aria-pressed={period === item} onClick={() => { setPeriod(item); updateUrl(effectiveDate, item) }} className={`rounded-lg border px-5 py-2.5 text-sm font-semibold ${period === item ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{item === 'lunch' ? (language === 'zh' ? '午餐' : 'Lunch') : (language === 'zh' ? '晚餐' : 'Dinner')}</button>)}</div>
      </>}
      {status === 'error' && <p role="alert" className="mt-6 text-red-700">{language === 'zh' ? '区域暂时无法加载，请检查链接。' : 'Region unavailable. Check the link.'}</p>}
      {status === 'ready' && storesForPeriod.length === 0 && <p className="mt-6 text-slate-600">{effectiveDate === region?.today ? (language === 'zh' ? '这个时段已经截止或暂时没有可点餐的地点。' : 'This meal period has closed or no stores are available.') : (language === 'zh' ? '这个日期暂时没有可点餐的地点。' : 'No stores are available for this date.')}</p>}
      {status === 'ready' && storesForPeriod.length > 0 && <div className="mt-5 grid gap-3 sm:grid-cols-2">{storesForPeriod.map((store) =>
        <Link key={store.slug} to={`/${slug}/menu/${regionSlug}/${store.slug}?date=${encodeURIComponent(effectiveDate)}&period=${period}`} className="flex min-h-20 items-center justify-between rounded-lg border border-slate-200 bg-white px-5 py-4 font-medium transition hover:border-slate-500 hover:shadow-sm">
          <span>{store.name}</span><span aria-hidden="true" className="text-slate-400">→</span>
        </Link>,
      )}</div>}
    </main>
  </div>
}

function formatServiceDate(date: string, language: 'zh' | 'en', today: string) {
  const label = new Intl.DateTimeFormat(language === 'zh' ? 'zh-MY' : 'en-MY', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }).format(new Date(`${date}T12:00:00+08:00`))
  return date === today ? `${label} · ${language === 'zh' ? '今天' : 'Today'}` : label
}
