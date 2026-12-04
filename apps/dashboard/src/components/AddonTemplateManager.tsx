import { useState } from 'react'
import { createDashboardAddonTemplate, deleteDashboardAddonTemplate, updateDashboardAddonTemplate } from '../lib/api'
import type { DashboardAddonGroup, DashboardAddonTemplate } from '../lib/api'
import { useLanguage } from '../lib/i18n'
import AddonGroupEditor from './AddonGroupEditor'

function emptyGroup(): DashboardAddonGroup {
  return { id: crypto.randomUUID(), name: '', selectionMode: 'quantity', required: false, minSelections: 0, maxSelections: 1, options: [] }
}

export default function AddonTemplateManager({ templates, canManage, onChanged }: { templates: DashboardAddonTemplate[]; canManage: boolean; onChanged: () => Promise<void> }) {
  const { t } = useLanguage()
  const [creating, setCreating] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [group, setGroup] = useState<DashboardAddonGroup>(emptyGroup)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function reset() { setCreating(false); setEditingId(null); setName(''); setGroup(emptyGroup()); setError(null) }
  function beginEdit(template: DashboardAddonTemplate) { setCreating(false); setEditingId(template.id); setName(template.name); setGroup(structuredClone(template.group)); setError(null) }
  function valid() { return Boolean(name.trim() && group.name.trim() && group.options.every((option) => option.name.trim())) }

  async function save() {
    if (!valid()) { setError(t('Enter a template name, group name, and option names.')); return }
    setSaving(true); setError(null)
    try {
      if (editingId) await updateDashboardAddonTemplate(editingId, { name: name.trim(), group })
      else await createDashboardAddonTemplate({ name: name.trim(), group })
      await onChanged(); reset()
    } catch { setError(t('Template could not be saved. Check its limits and option names.')) } finally { setSaving(false) }
  }

  async function remove(template: DashboardAddonTemplate) {
    if (!window.confirm(t('Delete template "{name}"? Existing dishes will not change.', { name: template.name }))) return
    setSaving(true); setError(null)
    try { await deleteDashboardAddonTemplate(template.id); if (editingId === template.id) reset(); await onChanged() }
    catch { setError(t('Template deletion failed.')) } finally { setSaving(false) }
  }

  return <section className="rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-semibold">{t('Add-on templates')}</h2><p className="mt-1 text-sm text-slate-500">{t('Save common choices once, then copy them into similar dishes.')}</p></div>{canManage && !creating && !editingId && <button type="button" onClick={() => { setCreating(true); setGroup(emptyGroup()) }} className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-medium text-white">{t('Create template')}</button>}</div>
    {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    {(creating || editingId) && <div className="mt-4 space-y-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3"><label className="block text-sm font-medium">{t('Template name')}<input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder={t('e.g. Standard toppings')} className="mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2" /></label><AddonGroupEditor group={group} onChange={setGroup} /><div className="flex gap-2"><button type="button" disabled={saving} onClick={() => void save()} className="rounded bg-slate-950 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save template')}</button><button type="button" disabled={saving} onClick={reset} className="rounded border border-slate-300 bg-white px-3 py-2 text-sm">{t('Cancel')}</button></div></div>}
    <div className="mt-4 divide-y divide-slate-100">{templates.map((template) => <div key={template.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{template.name}</p><p className="text-xs text-slate-500">{template.group.name} · {template.group.options.length} {t('options')} · {t(template.group.selectionMode === 'single' ? 'Single choice' : template.group.selectionMode === 'multiple' ? 'Checkboxes' : 'Quantities')}</p></div>{canManage && <div className="flex gap-2"><button type="button" disabled={saving} onClick={() => beginEdit(template)} className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium">{t('Edit')}</button><button type="button" disabled={saving} onClick={() => void remove(template)} className="rounded border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700">{t('Delete')}</button></div>}</div>)}{templates.length === 0 && !creating && <p className="py-5 text-sm text-slate-500">{t('No templates yet. Create one before setting up a dish, or save a group from a dish.')}</p>}</div>
  </section>
}
