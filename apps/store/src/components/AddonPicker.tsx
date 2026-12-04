import { useEffect, useId, useRef, useState } from 'react'
import { formatSen, type AddonSelection, type Product } from '../lib/api'
import { useLanguage } from '../lib/i18n'
import { addonGroupSelectionCount, addonSelectionTotal } from '../lib/addons'
import { getAddonSelectionMode, validateAddonSelection } from '../../../../shared/addons'

export default function AddonPicker({ product, initialSelection = {}, editing = false, onCancel, onConfirm, buttonClass = 'bg-slate-950 hover:bg-slate-800' }: {
  product: Product
  initialSelection?: AddonSelection
  editing?: boolean
  onCancel: () => void
  onConfirm: (selection: AddonSelection) => void
  buttonClass?: string
}) {
  const { t } = useLanguage()
  const [selection, setSelection] = useState(initialSelection)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const descriptionId = useId()
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const element = dialog.current!
    element.showModal()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { element.close(); document.body.style.overflow = overflow; previous?.focus() }
  }, [])
  const groups = product.addonConfig?.groups ?? []
  let issue: string | null = null
  try { validateAddonSelection(product.addonConfig, selection) } catch (reason) { issue = reason instanceof Error ? reason.message : 'invalid_addon_selection' }
  function choose(groupId: string, optionId: string, quantity: number, single: boolean) {
    setError(null)
    setSelection((current) => ({ ...current, [groupId]: single ? { [optionId]: quantity } : { ...current[groupId], [optionId]: quantity } }))
  }
  return <dialog ref={dialog} aria-labelledby={headingId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onCancel() }}
    onClick={(event) => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientY < rect.top || event.clientY > rect.bottom || event.clientX < rect.left || event.clientX > rect.right) onCancel() } }}
    className="fixed inset-0 m-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-y-auto rounded-t-2xl bg-white p-0 text-slate-950 shadow-xl backdrop:bg-slate-950/50 sm:m-auto sm:max-w-lg sm:rounded-2xl">
    <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-100 bg-white px-5 py-4">
      <div><h2 id={headingId} className="text-lg font-semibold">{product.name}</h2><p id={descriptionId} className="mt-1 text-sm text-slate-600">{t(editing ? 'Edit the choices for one portion only.' : 'Choose the requirements for one portion.')}</p></div>
      <button type="button" onClick={onCancel} className="min-h-11 min-w-11 rounded-lg text-2xl text-slate-500 hover:bg-slate-100" aria-label={t('Close')}>×</button>
    </div>
    <div className="space-y-6 p-5">{groups.map((group) => {
      const count = addonGroupSelectionCount(selection, group.id)
      const configuredMode = getAddonSelectionMode(group)
      const mode = configuredMode === 'quantity' && group.maxSelections === 1 ? 'single' : configuredMode
      const minimum = Math.max(group.required ? 1 : 0, group.minSelections)
      return <fieldset key={group.id}>
        <legend className="font-semibold">{group.name}</legend>
        <p className="mb-2 mt-1 text-xs text-slate-500">{t(minimum ? 'Required' : 'Optional')} · {t('Choose {min}–{max}', { min: minimum, max: group.maxSelections })}</p>
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {mode === 'single' && minimum === 0 && <label className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-3"><input type="radio" name={headingId + group.id} checked={count === 0} onChange={() => { setError(null); setSelection((current) => ({ ...current, [group.id]: {} })) }} className="h-5 w-5 accent-slate-950" /><span>{t('No changes')}</span></label>}
          {group.options.filter((option) => option.isAvailable).map((option) => {
            const quantity = selection[group.id]?.[option.id] ?? 0
            const label = <span className="min-w-0 flex-1"><span className="block font-medium">{option.name}</span><span className="block text-xs text-slate-500">{option.priceSen === 0 ? t('Free') : `+ ${formatSen(option.priceSen)}`}</span></span>
            if (mode !== 'quantity') return <label key={option.id} className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-3">
              <input type={mode === 'single' ? 'radio' : 'checkbox'} name={headingId + group.id} checked={quantity > 0}
                disabled={!quantity && (group.maxSelections === 0 || (mode === 'multiple' && count >= group.maxSelections))}
                onChange={(event) => choose(group.id, option.id, event.target.checked ? 1 : 0, mode === 'single')} className="h-5 w-5 shrink-0 accent-slate-950" />{label}</label>
            return <div key={option.id} className="flex items-center gap-3 px-3 py-3">{label}<div className="flex items-center gap-1">
              <button type="button" aria-label={t('Decrease {name}', { name: option.name })} disabled={quantity === 0} onClick={() => choose(group.id, option.id, quantity - 1, false)} className="h-11 w-11 rounded-lg border border-slate-300 disabled:opacity-40">−</button>
              <span className="w-6 text-center font-semibold">{quantity}</span>
              <button type="button" aria-label={t('Increase {name}', { name: option.name })} disabled={count >= group.maxSelections || quantity >= 100} onClick={() => choose(group.id, option.id, quantity + 1, false)} className="h-11 w-11 rounded-lg border border-slate-300 disabled:opacity-40">+</button>
            </div></div>
          })}
        </div>
      </fieldset>
    })}
      <button type="button" onClick={() => { setSelection({}); setError(null) }} className="min-h-11 text-sm text-slate-600 underline underline-offset-4">{t('Reset choices')}</button>
    </div>
    <div className="sticky bottom-0 border-t border-slate-200 bg-white p-5">
      {issue && <p className="mb-3 text-sm text-amber-800">{t(issue === 'invalid_rice_size_selection' ? 'Choose only one rice size per portion.' : 'Complete the required choices and check the selection limits.')}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
      <div className="flex items-center justify-between gap-3"><div><p className="text-xs text-slate-500">{t('Per portion')}</p><p className="font-semibold">{formatSen(product.priceSen + addonSelectionTotal(product.addonConfig, selection))}</p></div>
        <button type="button" disabled={!!issue} onClick={() => { try { onConfirm(selection) } catch { setError(t('The cart limit has been reached. Reduce the quantity or remove an item.')) } }} className={`min-h-11 rounded-xl px-5 py-3 text-sm font-semibold text-white disabled:opacity-40 ${buttonClass}`}>{t(editing ? 'Save this portion' : 'Add one portion')}</button>
      </div>
    </div>
  </dialog>
}
