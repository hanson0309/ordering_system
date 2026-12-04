import { useLanguage } from '../lib/i18n'

export type ServiceSlot = { serviceDate: string | null; servicePeriod: 'lunch' | 'dinner' | null }
export function formatServiceDate(date: string, language: 'zh' | 'en'): string {
  const parsed = new Date(`${date}T12:00:00+08:00`)
  return Number.isNaN(parsed.getTime()) ? date : new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-MY', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', timeZone: 'Asia/Kuala_Lumpur',
  }).format(parsed)
}
export default function OrderContext({ location, region, slots }: { location: string; region?: string | null; slots: ServiceSlot[] }) {
  const { language, t } = useLanguage()
  const unique = [...new Map(slots.map((slot) => [`${slot.serviceDate}:${slot.servicePeriod}`, slot])).values()]
  return <section aria-label={t('Delivery and service date')} className="border-l-4 border-amber-500 bg-amber-50 px-4 py-4 text-slate-950">
    <p className="text-sm text-slate-600">{t('Delivery location')}</p><p className="mt-1 text-lg font-semibold">{region ? `${region} / ` : ''}{location}</p>
    <div className="mt-3 space-y-1">{unique.map((slot) => <p key={`${slot.serviceDate}:${slot.servicePeriod}`} className="text-sm font-medium">
      {slot.serviceDate ? formatServiceDate(slot.serviceDate, language) : t('Service date not specified')}
      {slot.servicePeriod && ` · ${t(slot.servicePeriod === 'lunch' ? 'Lunch' : 'Dinner')}`}
    </p>)}</div><p className="mt-2 text-xs text-slate-500">{t('All dates and cutoff times use Malaysia time.')}</p>
  </section>
}
