import { useState } from 'react'
import type { DashboardAddonGroup, DashboardAddonOption } from '../lib/api'
import { useLanguage } from '../lib/i18n'
import KitchenCategorySelect from './KitchenCategorySelect'
import type { AddonKitchenCategory } from '../../../../shared/kitchen'

type Props = {
  group: DashboardAddonGroup
  onChange: (group: DashboardAddonGroup) => void
  onDelete?: () => void
  onSaveAsTemplate?: (name: string, group: DashboardAddonGroup) => Promise<void>
  saving?: boolean
}

export default function AddonGroupEditor({ group, onChange, onDelete, onSaveAsTemplate, saving = false }: Props) {
  const { t } = useLanguage()
  const [showTemplateName, setShowTemplateName] = useState(false)
  const [templateName, setTemplateName] = useState('')

  function updateOption(optionId: string, update: (option: DashboardAddonOption) => DashboardAddonOption) {
    onChange({ ...group, options: group.options.map((option) => option.id === optionId ? update(option) : option) })
  }

  async function saveTemplate() {
    if (!templateName.trim() || !onSaveAsTemplate) return
    try {
      await onSaveAsTemplate(templateName.trim(), group)
      setTemplateName('')
      setShowTemplateName(false)
    } catch {
      // The parent displays the API validation or network error.
    }
  }

  return <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
    <label className="block text-sm font-medium">{t('Choice style')}
      <select value={group.selectionMode ?? 'quantity'} onChange={(event) => onChange({
        ...group,
        selectionMode: event.target.value as DashboardAddonGroup['selectionMode'],
        ...(event.target.value === 'single' ? { minSelections: group.required || group.minSelections > 0 ? 1 : 0, maxSelections: 1 } : {}),
      })} className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm">
        <option value="single">{t('Single choice — rice size')}</option>
        <option value="multiple">{t('Checkboxes — preferences')}</option>
        <option value="quantity">{t('Quantities — extra toppings')}</option>
      </select>
      <span className="mt-1 block text-xs font-normal text-slate-500">{t('Choices apply to each portion. Use separate groups for rice, preferences and paid extras.')}</span>
    </label>
    <div className="grid gap-3 sm:grid-cols-[1fr_100px_100px_auto]">
      <label className="text-xs font-medium text-slate-600">{t('Group name')}<input value={group.name} onChange={(event) => onChange({ ...group, name: event.target.value })} placeholder={t('Toppings')} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label>
      <label className="text-xs font-medium text-slate-600">{t('Min')}<input type="number" min="0" max={group.selectionMode === 'single' ? 1 : 100} value={group.minSelections} onChange={(event) => { const next = Math.min(group.selectionMode === 'single' ? 1 : 100, Math.max(0, Number(event.target.value))); onChange({ ...group, minSelections: next, maxSelections: Math.max(group.maxSelections, next), required: next > 0 }) }} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label>
      <label className="text-xs font-medium text-slate-600">{t('Max')}<input type="number" min="0" max="100" disabled={group.selectionMode === 'single'} value={group.maxSelections} onChange={(event) => onChange({ ...group, maxSelections: Math.max(group.minSelections, Number(event.target.value)) })} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900 disabled:bg-slate-100" /></label>
      {onDelete && <button type="button" onClick={onDelete} aria-label={t('Delete group')} className="self-end px-2 py-1.5 text-sm text-red-700">{t('Delete')}</button>}
    </div>
    <label className="inline-flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={group.required} onChange={(event) => onChange({ ...group, required: event.target.checked, minSelections: event.target.checked ? Math.max(1, group.minSelections) : 0, maxSelections: event.target.checked ? Math.max(1, group.maxSelections) : group.maxSelections })} />{t('Required')}</label>
    <div className="space-y-2">{group.options.map((option) => <div key={option.id} className="grid items-center gap-2 sm:grid-cols-[1fr_130px_180px_auto_auto]">
      <input value={option.name} onChange={(event) => updateOption(option.id, (item) => ({ ...item, name: event.target.value }))} placeholder={t('Extra egg')} aria-label={t('Add-on name')} className="min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm" />
      <label className="text-xs text-slate-500">{t('Price (RM)')}<input type="number" min="0" step="0.01" value={(option.priceSen / 100).toFixed(2)} onChange={(event) => updateOption(option.id, (item) => ({ ...item, priceSen: Math.max(0, Math.round(Number(event.target.value || 0) * 100)) }))} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label>
      <KitchenCategorySelect addon value={option.kitchenCategory ?? null} onChange={(value) => updateOption(option.id, (item) => ({ ...item, kitchenCategory: (value || null) as AddonKitchenCategory | null }))} />
      <label className="flex items-center gap-1 text-xs text-slate-600"><input type="checkbox" checked={option.isAvailable} onChange={(event) => updateOption(option.id, (item) => ({ ...item, isAvailable: event.target.checked }))} />{t('Available')}</label>
      <button type="button" aria-label={t('Delete option')} onClick={() => onChange({ ...group, options: group.options.filter((entry) => entry.id !== option.id) })} className="px-2 py-1.5 text-sm text-red-700">×</button>
    </div>)}</div>
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => onChange({ ...group, options: [...group.options, { id: crypto.randomUUID(), name: '', priceSen: 0, isAvailable: true }] })} className="rounded border border-slate-300 px-2 py-1.5 text-xs">{t('Add option')}</button>
      {onSaveAsTemplate && <button type="button" onClick={() => setShowTemplateName((current) => !current)} className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-900">{t('Save as template')}</button>}
    </div>
    {showTemplateName && <div className="flex flex-col gap-2 rounded-md bg-amber-50 p-2 sm:flex-row"><input autoFocus value={templateName} onChange={(event) => setTemplateName(event.target.value)} maxLength={120} placeholder={t('Template name')} aria-label={t('Template name')} className="min-w-0 flex-1 rounded border border-amber-300 bg-white px-2 py-1.5 text-sm" /><button type="button" disabled={saving || !templateName.trim()} onClick={() => void saveTemplate()} className="rounded bg-slate-950 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save template')}</button><button type="button" onClick={() => setShowTemplateName(false)} className="px-2 py-1.5 text-xs text-slate-600">{t('Cancel')}</button></div>}
  </div>
}
