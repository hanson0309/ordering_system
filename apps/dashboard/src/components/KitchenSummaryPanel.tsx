import { useEffect, useState } from 'react'
import { ApiError, downloadKitchenSummary, getKitchenSummary, sendKitchenSummary, type DashboardBranch, type DashboardRegion } from '../lib/api'
import { useLanguage } from '../lib/i18n'
import { kitchenIssueLabels, kitchenLabels, type KitchenFilters, type KitchenPeriodFilter, type KitchenReport, type KitchenReportLanguage } from '../../../../shared/kitchen'

function malaysiaToday() {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export default function KitchenSummaryPanel({ regions, branches, initialRegionId, canSend, canDownload }: {
  regions: DashboardRegion[]; branches: DashboardBranch[]; initialRegionId: string | null; canSend: boolean; canDownload: boolean
}) {
  const { language } = useLanguage()
  const tx = (zh: string, en: string) => language === 'zh' ? zh : en
  const reportText = (en: string, zh: string, ms: string) => reportLanguage === 'zh' ? zh : reportLanguage === 'ms' ? ms : en
  const [open, setOpen] = useState(false)
  const [filters, setFilters] = useState<KitchenFilters>({ date: malaysiaToday(), period: 'all', regionId: initialRegionId, branchId: null })
  const [reportLanguage, setReportLanguage] = useState<KitchenReportLanguage>('ms')
  const [result, setResult] = useState<{ key: string; report: KitchenReport } | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<'download' | 'send' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const key = JSON.stringify(filters)
  const report = result?.key === key ? result.report : null

  function explain(error: unknown) {
    const code = error instanceof ApiError ? error.code : ''
    if (code === 'report_changed') return tx('订单已有变化，请刷新汇总后再操作。', 'Orders changed. Refresh the report and try again.')
    if (code === 'pdf_font_not_configured') return tx('PDF 中文字体尚未配置，请联系管理员。', 'The PDF font is not configured. Contact the administrator.')
    if (code === 'whatsapp_not_configured') return tx('当前账号未配置 WhatsApp，请联系平台管理员。', 'WhatsApp is not configured for this account.')
    if (code === 'whatsapp_rejected') return tx('WhatsApp 拒绝发送，请检查当前账号的号码 ID、模板和接收人设置。', 'WhatsApp rejected delivery. Check this account’s phone number ID, template, and recipient.')
    if (code === 'whatsapp_unreachable') return tx('暂时无法连接 WhatsApp。请先检查是否已收到报告，再决定是否重试。', 'WhatsApp could not be reached. Check whether the report arrived before retrying.')
    if (code === 'no_orders') return tx('当前范围没有可发送的订单。', 'There are no orders in this report.')
    if (code === 'invalid_input') return tx('请选择有效日期和统计范围。', 'Choose a valid date and scope.')
    return tx('操作失败，请刷新后重试。', 'The request failed. Refresh and try again.')
  }

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true); setError(null); setMessage(null); setResult(null)
    void getKitchenSummary(JSON.parse(key) as KitchenFilters, controller.signal)
      .then((report) => { if (!controller.signal.aborted) setResult({ key, report }) })
      .catch((error) => { if (!controller.signal.aborted) setError(error instanceof ApiError && error.code === 'invalid_input' ? tx('请选择有效日期。', 'Choose a valid date.') : tx('无法读取备餐汇总，请重试。', 'Unable to load the kitchen report.')) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [key, open, refresh])

  async function act(action: 'download' | 'send') {
    if (!report || busy || loading) return
    if (action === 'send' && !window.confirm(tx('将当前完整备餐汇总发送到本账号的 WhatsApp？重复发送会再收到一份完整报告。', 'Send this complete kitchen report to this account’s WhatsApp? Repeating sends another complete copy.'))) return
    setBusy(action); setError(null); setMessage(null)
    try {
      if (action === 'download') {
        const blob = await downloadKitchenSummary(report, reportLanguage)
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url; link.download = `kitchen-${report.filters.date}-${report.filters.period}.pdf`
        document.body.appendChild(link); link.click(); link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      } else {
        await sendKitchenSummary(report, reportLanguage)
        setMessage(tx('WhatsApp 已接收备餐汇总。', 'WhatsApp accepted the kitchen report.'))
      }
    } catch (error) { setError(explain(error)) } finally { setBusy(null) }
  }

  const periodLabel = (period: string | null) => period === 'lunch' ? reportText('Morning / Lunch', '上午／午餐', 'Pagi / Makan tengah hari') : period === 'dinner' ? reportText('Afternoon / Dinner', '下午／晚餐', 'Petang / Makan malam') : reportText('Unassigned', '待分时段', 'Belum ditetapkan')
  const remarks = report ? [...new Map(report.lines.filter((line) => line.remark?.trim()).map((line) => [`${line.orderId}:${line.period}`, line])).values()] : []
  const hasUnknownPeriod = report?.lines.some((line) => !line.period)
  const control = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900'

  return <section className="rounded-xl border border-slate-200 bg-white">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 px-4 py-4 text-left">
      <span><span className="block font-semibold">{tx('备餐汇总', 'Kitchen preparation')}</span><span className="mt-1 block text-sm text-slate-500">{tx('按供餐日期和上午／下午统计餐盒、加料、配菜及饮料。', 'Meal boxes, extras, side boxes and drinks by service date and period.')}</span></span>
      <span aria-hidden="true" className="text-slate-500">{open ? '−' : '+'}</span>
    </button>
    {open && <div className="space-y-4 border-t border-slate-200 p-4">
      <fieldset disabled={busy !== null} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs font-medium text-slate-600">{tx('供餐日期（马来西亚）', 'Service date (Malaysia)')}<input type="date" value={filters.date} onChange={(event) => setFilters({ ...filters, date: event.target.value })} className={control} /></label>
        <label className="text-xs font-medium text-slate-600">{tx('供餐时段', 'Service period')}<select value={filters.period} onChange={(event) => setFilters({ ...filters, period: event.target.value as KitchenPeriodFilter })} className={control}><option value="all">{tx('全天', 'All day')}</option><option value="lunch">{periodLabel('lunch')}</option><option value="dinner">{periodLabel('dinner')}</option></select></label>
        <label className="text-xs font-medium text-slate-600">{tx('区域', 'Region')}<select value={filters.regionId ?? ''} onChange={(event) => setFilters({ ...filters, regionId: event.target.value || null, branchId: null })} className={control}><option value="">{tx('全部区域', 'All regions')}</option>{regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></label>
        <label className="text-xs font-medium text-slate-600">{tx('店铺／配送点', 'Store / delivery point')}<select value={filters.branchId ?? ''} onChange={(event) => setFilters({ ...filters, branchId: event.target.value || null })} className={control}><option value="">{tx('全部店铺', 'All stores')}</option>{branches.filter((branch) => !filters.regionId || branch.regionId === filters.regionId).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
      </fieldset>
      <p className="text-xs leading-5 text-slate-500">{tx('统计所有未取消订单（包括待确认和已发送通知的订单）。大饭、小饭属于餐盒份数，不能再加进总餐数；饮料按件统计。', 'Includes all non-cancelled orders, including pending and already notified orders. Rice sizes are included in meal counts; drinks are counted as units.')}</p>
      <label className="block max-w-xs text-xs font-medium text-slate-600">Report language<select value={reportLanguage} onChange={(event) => setReportLanguage(event.target.value as KitchenReportLanguage)} className={control}><option value="en">English</option><option value="zh">中文</option><option value="ms">Bahasa Melayu</option></select></label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={loading || !!busy} onClick={() => setRefresh(refresh + 1)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">{tx('刷新汇总', 'Refresh')}</button>
        {canDownload && <button type="button" disabled={!report || loading || !!busy} onClick={() => void act('download')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">{busy === 'download' ? tx('生成中…', 'Generating…') : tx('下载 PDF', 'Download PDF')}</button>}
        {canSend && <button type="button" disabled={!report?.lines.length || loading || !!busy} onClick={() => void act('send')} className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{busy === 'send' ? tx('发送中…', 'Sending…') : tx('发送备餐汇总到 WhatsApp', 'Send kitchen report to WhatsApp')}</button>}
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
      {loading && <p role="status" className="py-6 text-center text-sm text-slate-500">{tx('正在统计…', 'Loading report…')}</p>}
      {report && !loading && <>
        <p className="text-xs text-slate-500">{report.organizationName} · {report.filters.date} · {report.orderCount} {reportText('orders', '张订单', 'pesanan')} · {reportText('Generated', '生成于', 'Dijana')} {new Intl.DateTimeFormat(reportLanguage === 'zh' ? 'zh-CN' : reportLanguage === 'ms' ? 'ms-MY' : 'en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(report.generatedAt))} MYT</p>
        {report.issueCount > 0 && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{reportText(`${report.issueCount} lines require review. Classified meal counts may be incomplete; unassigned units are not allocated to either period.`, `有 ${report.issueCount} 条明细需要核对。已分类餐数可能不完整；待分时段的数量不会自动算入上午或下午。`, `${report.issueCount} baris perlu disemak. Jumlah makanan mengikut kategori mungkin tidak lengkap; unit belum ditetapkan tidak dikira dalam pagi atau petang.`)}</div>}
        {!report.lines.length && <p className="py-5 text-sm text-slate-500">{reportText('No orders for this date and scope.', '当前日期和范围没有订单。', 'Tiada pesanan untuk tarikh dan skop ini.')}</p>}
        <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-left text-sm"><thead className="bg-slate-50 text-slate-600"><tr><th className="p-3">{reportText('Item', '统计项目', 'Perkara')}</th><th className="p-3 text-right">{reportText('Morning', '上午', 'Pagi')}</th><th className="p-3 text-right">{reportText('Afternoon', '下午', 'Petang')}</th>{hasUnknownPeriod && <th className="p-3 text-right">{reportText('Unassigned', '待分时段', 'Belum ditetapkan')}</th>}<th className="p-3 text-right">{hasUnknownPeriod ? reportText('Total (incl. unassigned)', '合计（含待分时段）', 'Jumlah termasuk belum ditetapkan') : reportText('Total', '合计', 'Jumlah')}</th></tr></thead><tbody className="divide-y divide-slate-100">{report.rows.map((row) => <tr key={row.key} className={row.category === 'meal' ? 'bg-slate-50 font-semibold' : row.category === 'unclassified' ? 'text-amber-800' : ''}><td className="p-3">{kitchenLabels[row.category][reportLanguage]}{row.name && ` · ${row.name}`}<span className="ml-1 text-xs text-slate-400">{reportLanguage === 'zh' ? `（${kitchenLabels[row.category].unit}）` : ''}</span></td><td className="p-3 text-right tabular-nums">{row.lunch}</td><td className="p-3 text-right tabular-nums">{row.dinner}</td>{hasUnknownPeriod && <td className="p-3 text-right tabular-nums">{row.unassigned}</td>}<td className="p-3 text-right font-semibold tabular-nums">{row.total}</td></tr>)}</tbody></table></div>
        <div className="border-t border-slate-200 pt-4"><h3 className="font-semibold">{reportText('Customer remarks', '特殊备注', 'Catatan pelanggan')}</h3>{remarks.length ? <ul className="mt-2 space-y-3">{remarks.map((line) => <li key={`${line.orderId}:${line.period}`} className="rounded-lg bg-slate-50 p-3 text-sm"><p className="text-xs text-slate-500">{periodLabel(line.period)} · {line.regionName ?? '-'} / {line.branchName ?? '-'} · {line.customerName} · {line.orderNumber}</p><p className="mt-1 whitespace-pre-wrap break-words">{line.remark}</p></li>)}</ul> : <p className="mt-2 text-sm text-slate-500">{reportText('No customer remarks.', '没有特殊备注。', 'Tiada catatan pelanggan.')}</p>}</div>
        {report.issueCount > 0 && <details className="rounded-lg border border-amber-200 p-3"><summary className="cursor-pointer text-sm font-medium text-amber-900">{reportText('Review unclassified / legacy lines', '查看待核对明细', 'Semak baris belum dikelaskan / lama')}</summary><ul className="mt-3 space-y-3 text-sm">{report.lines.filter((line) => line.issues.length).map((line) => <li key={line.id}><p>{line.branchName ?? '-'} · {line.customerName} · {line.orderNumber} · {line.productName} × {line.quantity}</p><p className="text-xs text-amber-800">{line.issues.map((issue) => kitchenIssueLabels[issue]?.[reportLanguage] ?? issue).join('；')}</p></li>)}</ul></details>}
      </>}
    </div>}
  </section>
}
