import { formatSen, type OrderSummaryItem } from '../lib/api'
import { useLanguage } from '../lib/i18n'
import { formatServiceDate } from './OrderContext'

export default function OrderSummary({ items, deliveryFeeSen, totalSen }: { items: OrderSummaryItem[]; deliveryFeeSen: number; totalSen: number }) {
  const { t, language } = useLanguage()
  const base = items.reduce((sum, item) => sum + item.basePriceSen * item.quantity, 0)
  const extras = items.reduce((sum, item) => sum + (item.unitPriceSen - item.basePriceSen) * item.quantity, 0)
  return <section className="text-left" aria-label={t('Order details')}>
    <h2 className="font-semibold">{t('Order details')}</h2>
    <div className="mt-2 divide-y divide-slate-200">{items.map((item, index) => <div key={index} className="py-4">
      <div className="flex items-start justify-between gap-3"><p className="min-w-0 break-words font-medium">{item.name} × {item.quantity}</p><p className="shrink-0 font-semibold">{formatSen(item.unitPriceSen * item.quantity)}</p></div>
      {item.serviceDate && <p className="mt-1 text-xs text-slate-500">{formatServiceDate(item.serviceDate, language)}{item.servicePeriod && ` · ${t(item.servicePeriod === 'lunch' ? 'Lunch' : 'Dinner')}`}</p>}
      <p className="mt-2 text-xs font-medium text-slate-600">{t('Each portion')}</p>
      {item.addons.length ? item.addons.map((addon, addonIndex) => <p key={addonIndex} className="mt-1 text-sm text-slate-600">{addon.groupName}: {addon.name} ×{addon.quantity}{addon.unitPriceSen > 0 && ` (+ ${formatSen(addon.unitPriceSen * addon.quantity)})`}</p>) : <p className="mt-1 text-sm text-slate-600">{t('Standard preparation')}</p>}
    </div>)}</div>
    <dl className="space-y-2 border-t border-slate-200 pt-4 text-sm">
      <div className="flex justify-between gap-4"><dt>{t('Base items')}</dt><dd>{formatSen(base)}</dd></div>
      <div className="flex justify-between gap-4"><dt>{t('Paid extras')}</dt><dd>{formatSen(extras)}</dd></div>
      <div className="flex justify-between gap-4"><dt>{t('Delivery fee')}</dt><dd>{formatSen(deliveryFeeSen)}</dd></div>
      <div className="flex justify-between gap-4 pt-2 text-lg font-semibold"><dt>{t('Total')}</dt><dd>{formatSen(totalSen)}</dd></div>
    </dl>
  </section>
}
