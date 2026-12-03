import { addonKitchenCategories, productKitchenCategories, kitchenLabels } from '../../../../shared/kitchen'
import { useLanguage } from '../lib/i18n'

export default function KitchenCategorySelect({ value, onChange, addon = false, allowUnclassified = true }: { value: string | null; onChange: (value: string) => void; addon?: boolean; allowUnclassified?: boolean }) {
  const { language } = useLanguage()
  return <label className="block text-xs font-medium text-slate-600">
    {language === 'zh' ? '备餐统计类别' : 'Kitchen category'}
    <select value={value ?? ''} onChange={(event) => onChange(event.target.value)} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900">
      {allowUnclassified && <option value="">{language === 'zh' ? '待归类（不猜测商品名称）' : 'Unclassified'}</option>}
      {(addon ? addonKitchenCategories : productKitchenCategories).map((category) => <option key={category} value={category}>{kitchenLabels[category][language]}</option>)}
    </select>
  </label>
}
