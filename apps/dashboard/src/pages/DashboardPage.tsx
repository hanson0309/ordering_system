import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ApiError,
  createDashboardCategory,
  createDashboardBranch,
  createDashboardRegion,
  deleteDashboardRegion,
  renameDashboardRegion,
  renameDashboardBranch,
  createDashboardProduct,
  getDashboardCategories,
  deleteDashboardCategory,
  deleteDashboardBranch,
  getDashboardBranches,
  getDashboardRegions,
  getDashboardOrders,
  deleteDashboardOrder,
  getDashboardOrderListDownloadUrl,
  sendDashboardOrderListNow,
  getDashboardProducts,
  deleteDashboardProduct,
  getDashboardSettings,
  getWhatsAppAccounts,
  getWhatsAppSettings,
  saveWhatsAppSettings,
  testWhatsAppSettings,
  getKitchenAutoSchedule,
  saveKitchenAutoSchedule,
  retryKitchenAutoDelivery,
  getOrderListAutoSchedule,
  saveOrderListAutoSchedule,
  retryOrderListAutoDelivery,
  getDashboardUsers,
  createDashboardUser,
  updateDashboardUser,
  getDashboardSummary,
  getOrganizations,
  logout,
  switchOrganization,
  updateDashboardProduct,
  updateDashboardSettings,
  retryNotification,
  formatSen,
  uploadDashboardPaymentQr,
  deleteDashboardPaymentQr,
  getDashboardPaymentReceipt,
  getDashboardPaymentReceiptDownload,
  getDashboardPricingRules,
  createDashboardPricingRule,
  updateDashboardPricingRule,
  deleteDashboardPricingRule,
  assignDashboardBranchPricingRule,
  updateDashboardBranchMealPeriods,
} from '../lib/api'
import type {
  DashboardCategory,
  DashboardBranch,
  DashboardRegion,
  DashboardProduct,
  DashboardSettings,
  KitchenAutoDelivery,
  OrderListAutoDelivery,
  DashboardSummary,
  DashboardAnalyticsPeriod,
  DashboardOrder,
  Organization,
  DashboardUser,
  DashboardPricingRule,
  DashboardAddonConfig,
  DashboardAddonGroup,
  DashboardAddonOption,
  DashboardOrderDateScope,
  DashboardOrderDateBasis,
  DashboardOrderListMealPeriod,
} from '../lib/api'
import { LanguageToggle, useLanguage } from '../lib/i18n'
import { compressImage } from '../lib/image'
import { buildRegionLink } from '../lib/locationLink'
import { generateStoreQrDataUrl } from '../lib/storeQr'
import { selectBranchId } from '../lib/branchSelection'
import { buildStoreCreationInput, groupStoresForActiveRegion } from '../lib/storeManagement'
import { validateScheduledMealDraft } from '../lib/pricingRules'
import { formatMalaysiaTime, getProductKind, type ProductKind } from '../lib/productSchedule'
import { getProductAddonConfig } from '../lib/productAddons'

import KitchenSummaryPanel from '../components/KitchenSummaryPanel'
import CloudflareStoragePanel from '../components/CloudflareStoragePanel'
import KitchenCategorySelect from '../components/KitchenCategorySelect'
import type { ProductKitchenCategory, AddonKitchenCategory } from '../../../../shared/kitchen'

type Tab = 'overview' | 'orders' | 'catalog' | 'stores' | 'settings' | 'users' | 'storage'
type OrderDateFilter = {
  dateBasis: DashboardOrderDateBasis
  dateScope: DashboardOrderDateScope
  fromDate: string
  toDate: string
}
const ORDER_PAGE_SIZE = 50

function orderQuery(regionId: string | null, filter: OrderDateFilter, page: number) {
  return {
    limit: ORDER_PAGE_SIZE,
    offset: page * ORDER_PAGE_SIZE,
    regionId,
    dateBasis: filter.dateBasis,
    dateScope: filter.dateScope,
    fromDate: filter.dateScope === 'range' ? filter.fromDate : undefined,
    toDate: filter.dateScope === 'range' ? filter.toDate : undefined,
  }
}

function displayOrders(orders: DashboardOrder[]) {
  return orders.map((order) => order.notificationError ? { ...order, notificationStatus: order.notificationError } : order)
}

function malaysiaToday() {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export default function DashboardPage() {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('overview')
  const [organizations, setOrganizations] = useState<Organization[]>([])
  const [activeTenantId, setActiveTenantId] = useState<string | null>(null)
  const [summary, setSummary] = useState<DashboardSummary | null>(null)
  const [analyticsPeriod, setAnalyticsPeriod] = useState<DashboardAnalyticsPeriod>('month')
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [orders, setOrders] = useState<DashboardOrder[]>([])
  const [recentOrders, setRecentOrders] = useState<DashboardOrder[]>([])
  const recentOrdersRef = useRef<DashboardOrder[]>([])
  const [orderTotal, setOrderTotal] = useState(0)
  const [orderPage, setOrderPage] = useState(0)
  const [orderPageLoading, setOrderPageLoading] = useState(false)
  const orderRequestEpoch = useRef(0)
  const [products, setProducts] = useState<DashboardProduct[]>([])
  const [categories, setCategories] = useState<DashboardCategory[]>([])
  const [branches, setBranches] = useState<DashboardBranch[]>([])
  const [allBranches, setAllBranches] = useState<DashboardBranch[]>([])
  const [regions, setRegions] = useState<DashboardRegion[]>([])
  const [pricingRules, setPricingRules] = useState<DashboardPricingRule[]>([])
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null)
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null)
  const [settings, setSettings] = useState<DashboardSettings | null>(null)
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false)
  const [dashboardUsers, setDashboardUsers] = useState<DashboardUser[]>([])
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newOrderCount, setNewOrderCount] = useState(0)
  const [sendingOrderList, setSendingOrderList] = useState(false)
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null)
  const [orderDateFilter, setOrderDateFilter] = useState<OrderDateFilter>(() => {
    const today = malaysiaToday()
    return { dateBasis: 'service', dateScope: 'today', fromDate: today, toDate: today }
  })

  useEffect(() => {
    recentOrdersRef.current = recentOrders
  }, [recentOrders])

  const activeOrganization = useMemo(
    () => organizations.find((organization) => organization.tenantId === activeTenantId) ?? null,
    [organizations, activeTenantId],
  )
  const canManageCatalog = activeOrganization?.role === 'owner' || activeOrganization?.role === 'admin'

  async function loadDashboard(branchOverride?: string | null, regionOverride?: string | null, dateOverride?: OrderDateFilter) {
    setLoading(true)
    setError(null)
    const requestEpoch = ++orderRequestEpoch.current
    setOrderPageLoading(false)
    const dateFilter = dateOverride ?? orderDateFilter
    const page = regionOverride !== undefined || dateOverride ? 0 : orderPage
    try {
      const orgs = await getOrganizations()
      setOrganizations(orgs.organizations)
      setIsPlatformAdmin(orgs.isPlatformAdmin)
      setActiveTenantId(orgs.activeTenantId)
      if (!orgs.activeTenantId && orgs.organizations[0]) {
        await switchOrganization(orgs.organizations[0].tenantId)
        setActiveTenantId(orgs.organizations[0].tenantId)
      }
      if (!orgs.activeTenantId && !orgs.organizations[0]) return

      const regionRes = await getDashboardRegions()
      setRegions(regionRes.regions)
      const selectedRegionId = regionOverride !== undefined
        ? regionOverride
        : activeRegionId && regionRes.regions.some((region) => region.id === activeRegionId)
        ? activeRegionId
        : regionRes.regions.find((region) => region.isDefault)?.id ?? regionRes.regions[0]?.id ?? null
      setActiveRegionId(selectedRegionId)
      const allBranchRes = await getDashboardBranches()
      const branchRes = { branches: allBranchRes.branches.filter((branch) => branch.regionId === selectedRegionId) }
      setAllBranches(allBranchRes.branches)
      setBranches(branchRes.branches)
      const selectedBranchId = selectBranchId(branchRes.branches, activeBranchId, branchOverride)
      setActiveBranchId(selectedBranchId)
      const [summaryRes, ordersRes, recentRes, productsRes, categoriesRes, settingsRes, usersRes, pricingRulesRes] = await Promise.all([
        getDashboardSummary(null, analyticsPeriod, selectedRegionId),
        getDashboardOrders(orderQuery(selectedRegionId, dateFilter, page)),
        getDashboardOrders({ limit: 8, regionId: selectedRegionId, dateScope: 'all' }),
        getDashboardProducts(selectedRegionId),
        getDashboardCategories(selectedRegionId),
        getDashboardSettings(),
        orgs.isPlatformAdmin ? getDashboardUsers() : Promise.resolve({ users: [] as DashboardUser[] }),
        getDashboardPricingRules(),
      ])
      if (requestEpoch !== orderRequestEpoch.current) return
      setSummary(summaryRes)
      setOrders(displayOrders(ordersRes.orders))
      setRecentOrders(displayOrders(recentRes.orders))
      setOrderTotal(ordersRes.pagination.total)
      setOrderPage(page)
      setProducts(productsRes.products)
      setCategories(categoriesRes.categories)
      setSettings(settingsRes)
      setDashboardUsers(usersRes.users)
      setPricingRules(pricingRulesRes.pricingRules)
    } catch (err) {
      if (requestEpoch !== orderRequestEpoch.current) return
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        navigate('/dashboard/login', { replace: true })
      } else {
        setError(t('Dashboard data failed to load. Please try again.'))
      }
    } finally {
      if (requestEpoch === orderRequestEpoch.current) setLoading(false)
    }
  }

  useEffect(() => {
    void loadDashboard()
  }, [])

  useEffect(() => {
    if (!activeOrganization || loading || orderPageLoading) return
    let active = true
    let inFlight = false

    if (tab !== 'overview' && tab !== 'orders') return

    const refresh = async () => {
      if (!active || document.visibilityState === 'hidden' || inFlight) return
      inFlight = true
      const requestEpoch = orderRequestEpoch.current
      try {
        const [summaryRes, ordersRes, recentRes] = await Promise.all([
          tab === 'overview' ? getDashboardSummary(null, analyticsPeriod, activeRegionId) : Promise.resolve(null),
          tab === 'orders' ? getDashboardOrders(orderQuery(activeRegionId, orderDateFilter, orderPage)) : Promise.resolve(null),
          getDashboardOrders({ limit: 8, regionId: activeRegionId, dateScope: 'all' }),
        ])
        if (!active || requestEpoch !== orderRequestEpoch.current) return
        const previousIds = new Set(recentOrdersRef.current.map((order) => order.id))
        const newOrders = recentRes.orders.filter((order) => !previousIds.has(order.id) && order.status === 'pending')
        if (newOrders.length > 0) setNewOrderCount((count) => count + newOrders.length)
        if (summaryRes) setSummary(summaryRes)
        if (ordersRes) {
          setOrders(displayOrders(ordersRes.orders))
          setOrderTotal(ordersRes.pagination.total)
        }
        setRecentOrders(displayOrders(recentRes.orders))
      } catch {
        // The regular dashboard request will surface an auth or server error.
      } finally {
        inFlight = false
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refresh()
    }

    void refresh()
    const interval = window.setInterval(() => void refresh(), 30000)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [activeOrganization, activeRegionId, analyticsPeriod, loading, orderPageLoading, orderPage, orderDateFilter, tab])

  async function handleAnalyticsPeriodChange(period: DashboardAnalyticsPeriod) {
    setAnalyticsPeriod(period)
    setAnalyticsLoading(true)
    setError(null)
    try {
      setSummary(await getDashboardSummary(null, period, activeRegionId))
    } catch {
      setError(t('Analytics data failed to load. Please try again.'))
    } finally {
      setAnalyticsLoading(false)
    }
  }

  async function handleOrganizationChange(tenantId: string) {
    setMessage(null)
    try {
      await switchOrganization(tenantId)
      setActiveTenantId(tenantId)
      setActiveBranchId(null)
      setActiveRegionId(null)
      await loadDashboard(null, null)
    } catch {
      setError(t('Unable to switch organization.'))
    }
  }

  async function handleOrderDateFilterChange(next: OrderDateFilter) {
    if (next.dateScope === 'range' && (!next.fromDate || !next.toDate || next.fromDate > next.toDate)) {
      setError(t('Invalid date range'))
      return
    }
    setOrderDateFilter(next)
    await loadDashboard(undefined, undefined, next)
  }

  async function handleOrderPageChange(nextPage: number) {
    if (nextPage < 0 || nextPage * ORDER_PAGE_SIZE >= orderTotal) return
    const requestEpoch = ++orderRequestEpoch.current
    setOrderPageLoading(true)
    setError(null)
    try {
      const result = await getDashboardOrders(orderQuery(activeRegionId, orderDateFilter, nextPage))
      if (requestEpoch !== orderRequestEpoch.current) return
      setOrders(displayOrders(result.orders))
      setOrderTotal(result.pagination.total)
      setOrderPage(nextPage)
    } catch {
      if (requestEpoch === orderRequestEpoch.current) setError(t('Dashboard data failed to load. Please try again.'))
    } finally {
      if (requestEpoch === orderRequestEpoch.current) setOrderPageLoading(false)
    }
  }

  async function handleLogout() {
    await logout().catch(() => undefined)
    navigate('/dashboard/login', { replace: true })
  }

  async function handleRetryNotification(orderId: string) {
    try {
      await retryNotification(orderId)
      setOrders((current) => current.map((order) => (order.id === orderId ? { ...order, notificationStatus: 'pending' } : order)))
      setMessage(t('Notification queued again.'))
    } catch {
      setError(t('Notification retry failed.'))
    }
  }

  async function handleDeleteOrder(order: DashboardOrder) {
    if (!canManageCatalog || deletingOrderId) return
    if (!window.confirm(t('Delete order "{number}"? This permanently removes its order data, payment receipt, PDF files, notification history, and kitchen report data.', { number: order.orderNumber }))) return
    setDeletingOrderId(order.id)
    setError(null)
    setMessage(null)
    try {
      await deleteDashboardOrder(order.id, activeRegionId)
      setOrders((current) => current.filter((item) => item.id !== order.id))
      setRecentOrders((current) => current.filter((item) => item.id !== order.id))
      setOrderTotal((current) => Math.max(0, current - 1))
      setMessage(t('Order deleted.'))
      await loadDashboard(undefined, undefined, orderDateFilter)
    } catch {
      setError(t('Order deletion failed.'))
    } finally {
      setDeletingOrderId(null)
    }
  }

  async function handleSendOrderListNow() {
    setSendingOrderList(true)
    setError(null)
    setMessage(null)
    try {
      const result = await sendDashboardOrderListNow(activeRegionId)
      setMessage(t('WhatsApp accepted the order list ({count} orders).', { count: result.orderCount }))
      await loadDashboard()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'no_pending_orders') setError(t('There are no new orders to summarize.'))
      else if (err instanceof ApiError && err.code === 'whatsapp_not_configured') setError(t('WhatsApp is not configured for this account. Ask the platform administrator to add its access token and phone number.'))
      else if (err instanceof ApiError && err.code === 'whatsapp_rejected') setError(t('WhatsApp rejected the order list. Check this account’s Cloud API settings and template.'))
      else if (err instanceof ApiError && err.code === 'whatsapp_unreachable') setError(t('Could not connect to WhatsApp. Please try again.'))
      else setError(t('Order list could not be sent.'))
    } finally {
      setSendingOrderList(false)
    }
  }

  if (loading) return <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm text-slate-500">{t('Loading dashboard...')}</div>
  if (!activeOrganization) {
    return <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 text-center text-slate-600">{t('This account has no manageable organization.')}</div>
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-100 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-600">Operations</p>
            <h1 className="mt-1 text-xl font-semibold">{activeOrganization.name}</h1>
            {isPlatformAdmin && <p className="mt-1 text-xs font-medium text-slate-500">{t('Viewing account data for {name}', { name: activeOrganization.name })}</p>}
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <label htmlFor="organization" className="sr-only">{t('Current organization')}</label>
            <select
              id="organization"
              value={activeTenantId ?? ''}
              onChange={(event) => void handleOrganizationChange(event.target.value)}
              className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:max-w-52"
            >
              {organizations.map((organization) => <option key={organization.tenantId} value={organization.tenantId}>{organization.name}</option>)}
            </select>
            {regions.length > 0 && <><label htmlFor="region" className="sr-only">{t('Current region')}</label><select id="region" value={activeRegionId ?? ''} onChange={(event) => { const next = event.target.value || null; setActiveRegionId(next); void loadDashboard(null, next) }} className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:max-w-52">{regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></>}
            {branches.length > 0 && <><label htmlFor="branch" className="sr-only">{t('Current store')}</label><select id="branch" value={activeBranchId ?? ''} onChange={(event) => { const next = event.target.value || null; setActiveBranchId(next); void loadDashboard(next) }} className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:max-w-52">{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></>}
            <LanguageToggle />
            <button type="button" onClick={() => void handleLogout()} className="rounded-lg px-3 py-2 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900">{t('Log out')}</button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
        <nav aria-label={t('Dashboard navigation')} className="flex gap-2 overflow-x-auto lg:w-44 lg:flex-col">
          {([['overview', 'Overview'], ['orders', 'Orders'], ['catalog', 'Product catalog'], ['stores', 'Regions and stores'], ['settings', 'Organization settings'], ...(isPlatformAdmin ? [['users', 'User management'] as const, ['storage', 'Cloudflare storage'] as const] : [])] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setTab(key)} className={`whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm font-medium ${tab === key ? 'bg-slate-950 text-white' : 'text-slate-600 hover:bg-white'}`}>
              {t(label)}
            </button>
          ))}
        </nav>

        <main className="min-w-0 flex-1">
          {error && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
          {message && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
          {newOrderCount > 0 && <button type="button" onClick={() => { setNewOrderCount(0); setTab('orders') }} className="mb-4 w-full rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm font-medium text-amber-900">{t('There are {count} new orders. Click to view.', { count: newOrderCount })}</button>}
          {tab === 'overview' && <Overview summary={summary} period={analyticsPeriod} analyticsLoading={analyticsLoading} onPeriodChange={handleAnalyticsPeriodChange} orders={recentOrders} canDelete={canManageCatalog} deletingOrderId={deletingOrderId} onDeleteOrder={handleDeleteOrder} onRetryNotification={handleRetryNotification} />}
          {tab === 'orders' && <div className="space-y-6"><KitchenSummaryPanel key={`${activeTenantId}:${activeRegionId}`} regions={regions} branches={allBranches} initialRegionId={activeRegionId} canSend={canManageCatalog} canDownload={activeOrganization.role !== 'viewer'} /><Orders orders={orders} regionId={activeRegionId} canManage={canManageCatalog} deletingOrderId={deletingOrderId} onDeleteOrder={handleDeleteOrder} sendingOrderList={sendingOrderList} onSendOrderListNow={handleSendOrderListNow} onRetryNotification={handleRetryNotification} dateFilter={orderDateFilter} onDateFilterChange={handleOrderDateFilterChange} page={orderPage} total={orderTotal} pageLoading={orderPageLoading} onPageChange={handleOrderPageChange} /></div>}
          {tab === 'catalog' && <Catalog key={activeRegionId} regionName={regions.find((region) => region.id === activeRegionId)?.name ?? ''} products={products} categories={categories} pricingRules={pricingRules} regionId={activeRegionId} canManage={canManageCatalog && Boolean(activeRegionId)} onCreated={loadDashboard} />}
          {tab === 'stores' && <Stores tenantSlug={activeOrganization.slug} regions={regions} activeRegionId={activeRegionId} allBranches={allBranches} pricingRules={pricingRules} canManage={canManageCatalog} onBranchesChanged={loadDashboard} />}
          {tab === 'settings' && <div className="space-y-6"><Settings settings={settings} canManage={canManageCatalog} onSaved={loadDashboard} />{isPlatformAdmin && <WhatsAppSettings />}</div>}
          {tab === 'users' && isPlatformAdmin && <Users users={dashboardUsers} onCreated={loadDashboard} />}
          {tab === 'storage' && isPlatformAdmin && <CloudflareStoragePanel />}
        </main>
      </div>
    </div>
  )
}

function Overview({ summary, period, analyticsLoading, onPeriodChange, orders, canDelete, deletingOrderId, onDeleteOrder, onRetryNotification }: { summary: DashboardSummary | null; period: DashboardAnalyticsPeriod; analyticsLoading: boolean; onPeriodChange: (period: DashboardAnalyticsPeriod) => Promise<void>; orders: DashboardOrder[]; canDelete: boolean; deletingOrderId: string | null; onDeleteOrder: (order: DashboardOrder) => Promise<void>; onRetryNotification: (orderId: string) => Promise<void> }) {
  const { t } = useLanguage()
  const periods: [DashboardAnalyticsPeriod, string][] = [['today', t('Today')], ['week', t('This week')], ['month', t('This month')]]
  const maxTrendValue = Math.max(...(summary?.trend.map((point) => point.totalSen) ?? [0]), 1)
  return <div className="space-y-6"><section className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">{t('Data analysis')}</h2><p className="mt-1 text-sm text-slate-500">{t('Track orders, revenue, and product performance.')}</p></div><div className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">{periods.map(([key, label]) => <button key={key} type="button" onClick={() => void onPeriodChange(key)} disabled={analyticsLoading} className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium ${period === key ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}>{label}</button>)}</div></div></section><div className="grid gap-3 sm:grid-cols-3"><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">{t('Orders')}</p><p className="mt-2 text-2xl font-semibold">{summary?.orderCount ?? 0}</p></div><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">{t('Sales')}</p><p className="mt-2 text-2xl font-semibold">{formatSen(summary?.totalSen ?? 0)}</p></div><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">{t('Average order value')}</p><p className="mt-2 text-2xl font-semibold">{formatSen(summary?.averageOrderValueSen ?? 0)}</p></div></div><div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]"><section className="rounded-xl border border-slate-200 bg-white"><div className="border-b border-slate-200 px-4 py-4"><h2 className="font-semibold">{t('Order and sales trend')}</h2></div>{summary?.trend.length ? <div className="space-y-3 p-4">{summary.trend.map((point) => <div key={point.label} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-sm"><span className="text-slate-500">{point.label}</span><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max((point.totalSen / maxTrendValue) * 100, 3)}%` }} /></div><span className="text-right font-medium">{formatSen(point.totalSen)}</span></div>)}</div> : <p className="px-4 py-10 text-center text-sm text-slate-500">{t('No data for this period.')}</p>}</section><section className="rounded-xl border border-slate-200 bg-white"><div className="border-b border-slate-200 px-4 py-4"><h2 className="font-semibold">{t('Top products')}</h2></div>{summary?.topProducts.length ? <div className="divide-y divide-slate-100">{summary.topProducts.map((product, index) => <div key={product.name} className="flex items-center justify-between gap-3 px-4 py-3"><div className="flex min-w-0 items-center gap-3"><span className="text-sm font-semibold text-slate-400">{index + 1}</span><span className="truncate font-medium">{product.name}</span></div><div className="shrink-0 text-right"><p className="text-sm font-medium">{product.quantity} {t('sold')}</p><p className="text-xs text-slate-400">{formatSen(product.totalSen)}</p></div></div>)}</div> : <p className="px-4 py-10 text-center text-sm text-slate-500">{t('No data for this period.')}</p>}</section></div><section className="rounded-xl border border-slate-200 bg-white"><div className="border-b border-slate-200 px-4 py-4"><h2 className="font-semibold">{t('Recent orders')}</h2></div><OrdersTable orders={orders.slice(0, 8)} canDelete={canDelete} deletingOrderId={deletingOrderId} onDeleteOrder={onDeleteOrder} onRetryNotification={onRetryNotification} /></section></div>
}

function Orders({ orders, regionId, canManage, deletingOrderId, onDeleteOrder, sendingOrderList, onSendOrderListNow, onRetryNotification, dateFilter, onDateFilterChange, page, total, pageLoading, onPageChange }: {
  orders: DashboardOrder[]
  regionId: string | null
  canManage: boolean
  deletingOrderId: string | null
  onDeleteOrder: (order: DashboardOrder) => Promise<void>
  sendingOrderList: boolean
  onSendOrderListNow: () => Promise<void>
  onRetryNotification: (orderId: string) => Promise<void>
  dateFilter: OrderDateFilter
  onDateFilterChange: (filter: OrderDateFilter) => Promise<void>
  page: number
  total: number
  pageLoading: boolean
  onPageChange: (page: number) => Promise<void>
}) {
  const { t } = useLanguage()
  const [draftBasis, setDraftBasis] = useState(dateFilter.dateBasis)
  const [draftScope, setDraftScope] = useState(dateFilter.dateScope)
  const [draftFromDate, setDraftFromDate] = useState(dateFilter.fromDate)
  const [draftToDate, setDraftToDate] = useState(dateFilter.toDate)
  const [downloadPeriod, setDownloadPeriod] = useState<DashboardOrderListMealPeriod>('all')
  useEffect(() => {
    setDraftBasis(dateFilter.dateBasis)
    setDraftScope(dateFilter.dateScope)
    setDraftFromDate(dateFilter.fromDate)
    setDraftToDate(dateFilter.toDate)
  }, [dateFilter.dateBasis, dateFilter.dateScope, dateFilter.fromDate, dateFilter.toDate])
  const rangeIsValid = draftFromDate.length > 0 && draftToDate.length > 0 && draftFromDate <= draftToDate
  const changeScope = (scope: DashboardOrderDateScope) => {
    setDraftScope(scope)
    if (scope === 'range') return
    const today = malaysiaToday()
    void onDateFilterChange({ dateBasis: draftBasis, dateScope: scope, fromDate: today, toDate: today })
  }
  const changeBasis = (basis: DashboardOrderDateBasis) => {
    setDraftBasis(basis)
    void onDateFilterChange({ dateBasis: basis, dateScope: draftScope, fromDate: draftFromDate, toDate: draftToDate })
  }
  return <section className="rounded-xl border border-slate-200 bg-white">
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-4 py-4">
      <div><h2 className="font-semibold">{t('Order list')}</h2><p className="mt-1 text-sm text-slate-500">{t('Only orders from the selected region are shown.')}</p></div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-medium text-slate-600">{t('Date basis')}
          <select value={draftBasis} onChange={(event) => changeBasis(event.target.value as DashboardOrderDateBasis)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900">
            <option value="service">{t('Meal date')}</option>
            <option value="order">{t('Order date (Malaysia time)')}</option>
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">{draftBasis === 'service' ? t('Meal date') : t('Order date (Malaysia time)')}
          <select value={draftScope} onChange={(event) => changeScope(event.target.value as DashboardOrderDateScope)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900">
            <option value="today">{t('Today')}</option>
            <option value="all">{t('All dates')}</option>
            <option value="range">{t('Custom range')}</option>
          </select>
        </label>
        {draftScope === 'range' && <>
          <label className="text-xs font-medium text-slate-600">{t('Start date')}<input type="date" value={draftFromDate} onChange={(event) => setDraftFromDate(event.target.value)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" /></label>
          <label className="text-xs font-medium text-slate-600">{t('End date')}<input type="date" value={draftToDate} onChange={(event) => setDraftToDate(event.target.value)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900" /></label>
          <button type="button" disabled={!rangeIsValid} onClick={() => void onDateFilterChange({ dateBasis: draftBasis, dateScope: 'range', fromDate: draftFromDate, toDate: draftToDate })} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{t('Apply filter')}</button>
        </>}
        <label className="text-xs font-medium text-slate-600">{t('Order meal period')}
          <select value={downloadPeriod} onChange={(event) => setDownloadPeriod(event.target.value as DashboardOrderListMealPeriod)} className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900">
            <option value="all">{t('All meals')}</option>
            <option value="lunch">{t('Lunch')}</option>
            <option value="dinner">{t('Dinner')}</option>
          </select>
        </label>
        <a href={getDashboardOrderListDownloadUrl(regionId, downloadPeriod)} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">{t('Download PDF')}</a>
        {canManage && <button type="button" onClick={() => void onSendOrderListNow()} disabled={sendingOrderList} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{sendingOrderList ? t('Sending order list...') : t('Summarize and send now')}</button>}
      </div>
    </div>
    <OrdersTable orders={orders} canDelete={canManage} deletingOrderId={deletingOrderId} onDeleteOrder={onDeleteOrder} onRetryNotification={onRetryNotification} />
    {total > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-sm">
      <span className="text-slate-600">{t('Showing {from}–{to} of {total} orders', { from: page * ORDER_PAGE_SIZE + 1, to: page * ORDER_PAGE_SIZE + orders.length, total })}</span>
      <div className="flex gap-2">
        <button type="button" disabled={pageLoading || page === 0} onClick={() => void onPageChange(page - 1)} className="rounded-lg border border-slate-300 px-3 py-2 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">{t('Previous page')}</button>
        <button type="button" disabled={pageLoading || (page + 1) * ORDER_PAGE_SIZE >= total} onClick={() => void onPageChange(page + 1)} className="rounded-lg border border-slate-300 px-3 py-2 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">{pageLoading ? t('Loading orders...') : t('Next page')}</button>
      </div>
    </div>}
  </section>
}

function OrdersTable({ orders, canDelete, deletingOrderId, onDeleteOrder, onRetryNotification }: { orders: DashboardOrder[]; canDelete: boolean; deletingOrderId: string | null; onDeleteOrder: (order: DashboardOrder) => Promise<void>; onRetryNotification: (orderId: string) => Promise<void> }) {
  const { t, language } = useLanguage()
  const [hoveredReceipt, setHoveredReceipt] = useState<{ orderId: string; orderNumber: string; url: string; contentType: string | null } | null>(null)
  const receiptHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (receiptHideTimer.current) clearTimeout(receiptHideTimer.current)
  }, [])

  const showReceiptPreview = (order: DashboardOrder) => {
    if (receiptHideTimer.current) clearTimeout(receiptHideTimer.current)
    setHoveredReceipt({ orderId: order.id, orderNumber: order.orderNumber, url: getDashboardPaymentReceipt(order.id), contentType: order.paymentReceiptContentType })
  }

  const scheduleReceiptPreviewHide = () => {
    if (receiptHideTimer.current) clearTimeout(receiptHideTimer.current)
    receiptHideTimer.current = setTimeout(() => setHoveredReceipt(null), 180)
  }

  const keepReceiptPreview = () => {
    if (receiptHideTimer.current) clearTimeout(receiptHideTimer.current)
  }

  if (orders.length === 0) return <p className="px-4 py-12 text-center text-sm text-slate-500">{t('No orders yet.')}</p>
  const notificationLabel = (status: string | null, error: string | null = null) => error === 'whatsapp_not_configured' ? (language === 'en' ? 'WhatsApp not configured' : 'WhatsApp 未配置') : error === 'whatsapp_rejected' ? (language === 'en' ? 'WhatsApp rejected' : 'WhatsApp 拒绝发送') : error === 'whatsapp_unreachable' ? (language === 'en' ? 'WhatsApp unavailable' : 'WhatsApp 暂时无法连接') : status === 'sent' ? (language === 'en' ? 'Accepted by WhatsApp' : 'WhatsApp 已接收') : status === 'failed' ? t('Failed') : status === 'retry_scheduled' ? t('Retry scheduled') : t('Pending')
  return <>
  <div className="overflow-x-auto"><table className="w-full min-w-[1100px] text-left text-sm">
    <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr>
      <th className="px-4 py-3 font-medium">{t('Order')}</th>
      <th className="px-4 py-3 font-medium">{t('Order date (Malaysia time)')}</th>
      <th className="px-4 py-3 font-medium">{t('Region')}</th>
      <th className="px-4 py-3 font-medium">{t('Store')}</th>
      <th className="px-4 py-3 font-medium">{t('Customer')}</th>
      <th className="px-4 py-3 font-medium">{t('Amount')}</th>
      <th className="px-4 py-3 font-medium">{t('Meal date')}</th>
      <th className="px-4 py-3 font-medium">{t('Notification')}</th>
      <th className="px-4 py-3 font-medium">{t('Payment')}</th>
      <th className="px-4 py-3 font-medium">{t('File')}</th>
      {canDelete && <th className="px-4 py-3 font-medium">{t('Delete')}</th>}
    </tr></thead>
    <tbody className="divide-y divide-slate-100">{orders.map((order) => <tr key={order.id}>
      <td className="px-4 py-3 font-medium">{order.orderNumber}</td>
      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(order.createdAt))}</td>
      <td className="px-4 py-3 text-slate-600">{order.regionName ?? t('Unassigned')}</td>
      <td className="px-4 py-3 text-slate-600">{order.branchName ?? t('General')}</td>
      <td className="px-4 py-3"><div>{order.customerName}</div><div className="text-xs text-slate-400">{order.customerPhone}</div></td>
      <td className="px-4 py-3">{formatSen(order.totalSen)}</td>
      <td className="px-4 py-3 text-xs text-slate-500">{order.serviceSlots.length ? <div className="space-y-1">{order.serviceSlots.map(({ date, period }) => <div key={`${date}-${period ?? ''}`} className="whitespace-nowrap">{date.replaceAll('-', '/')} {period ? `· ${t(period === 'lunch' ? 'Lunch' : 'Dinner')}` : null}</div>)}</div> : t('Not specified')}</td>
      <td className="px-4 py-3"><div className="flex items-center gap-2"><span className={`rounded-full px-2 py-1 text-xs font-medium ${order.notificationStatus === 'sent' ? 'bg-emerald-50 text-emerald-700' : order.notificationStatus === 'failed' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600'}`}>{notificationLabel(order.notificationStatus, order.notificationError)}</span>{order.notificationStatus === 'failed' && <button type="button" onClick={() => void onRetryNotification(order.id)} className="text-xs font-medium text-amber-700 hover:text-amber-900">{t('Retry')}</button>}</div></td>
      <td className="px-4 py-3">{order.hasPaymentReceipt ? <div className="flex flex-wrap items-center gap-2"><a href={getDashboardPaymentReceipt(order.id)} target="_blank" rel="noreferrer" onMouseEnter={() => showReceiptPreview(order)} onMouseLeave={scheduleReceiptPreviewHide} className="text-sm font-medium text-emerald-700 hover:text-emerald-900">{t('Preview receipt')}</a><a href={getDashboardPaymentReceiptDownload(order.id)} className="text-sm font-medium text-amber-700 hover:text-amber-900">{t('Download receipt')}</a></div> : order.paymentReceiptCleanupStatus === 'deleted' ? <span className="text-xs text-slate-400">{language === 'zh' ? '保留期后已删除' : 'Deleted after retention'}</span> : <span className="text-xs text-slate-400">{t('No receipt')}</span>}</td>
      <td className="px-4 py-3"><a href={`/api/dashboard/orders/${order.id}/pdf`} target="_blank" rel="noreferrer" className="text-sm font-medium text-amber-700 hover:text-amber-900">{t('Download PDF')}</a></td>
      {canDelete && <td className="px-4 py-3"><button type="button" disabled={deletingOrderId !== null} onClick={() => void onDeleteOrder(order)} className="text-sm font-medium text-red-700 hover:text-red-900 disabled:opacity-50">{deletingOrderId === order.id ? t('Deleting...') : t('Delete')}</button></td>}
    </tr>)}</tbody>
  </table></div>
  {hoveredReceipt && <div role="presentation" onMouseEnter={keepReceiptPreview} onMouseLeave={scheduleReceiptPreviewHide} className="pointer-events-none fixed inset-0 z-[60]"><section role="dialog" aria-modal="true" aria-labelledby="receipt-preview-title" className="pointer-events-auto fixed right-6 top-24 flex h-[35vh] w-[35vw] min-h-[260px] min-w-[300px] max-h-[620px] max-w-[560px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"><div className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3"><h2 id="receipt-preview-title" className="min-w-0 truncate text-sm font-semibold text-slate-900">{t('Preview receipt')} · {hoveredReceipt.orderNumber}</h2><button type="button" onClick={() => setHoveredReceipt(null)} aria-label={t('Close')} className="rounded border border-slate-300 px-2 py-1 text-sm text-slate-600 hover:bg-slate-50">×</button></div><div className="flex min-h-0 flex-1 items-center justify-center bg-slate-100 p-3">{hoveredReceipt.contentType?.startsWith('image/') ? <img src={hoveredReceipt.url} alt={`${t('Preview receipt')} ${hoveredReceipt.orderNumber}`} className="max-h-full max-w-full object-contain" /> : <iframe title={`${t('Preview receipt')} ${hoveredReceipt.orderNumber}`} src={hoveredReceipt.url} className="h-full w-full rounded border border-slate-200 bg-white" />}</div></section></div>}
  </>
}

function Stores({ tenantSlug, regions, activeRegionId, allBranches, pricingRules, canManage, onBranchesChanged }: { tenantSlug: string; regions: DashboardRegion[]; activeRegionId: string | null; allBranches: DashboardBranch[]; pricingRules: DashboardPricingRule[]; canManage: boolean; onBranchesChanged: (branchId?: string | null, regionId?: string | null) => Promise<void> }) {
  const { t } = useLanguage()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [branchDrafts, setBranchDrafts] = useState<Record<string, string>>({})
  const [regionName, setRegionName] = useState('')
  const [regionSlug, setRegionSlug] = useState('')
  const [editingName, setEditingName] = useState<{ type: 'region' | 'branch'; id: string } | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [copiedRegionId, setCopiedRegionId] = useState<string | null>(null)
  const [qrStore, setQrStore] = useState<{ name: string; url: string } | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null)
  const [qrLoading, setQrLoading] = useState(false)
  const [newRuleName, setNewRuleName] = useState('')
  const [deliveryFeeDrafts, setDeliveryFeeDrafts] = useState<Record<string, string>>({})

  useEffect(() => {
    setDeliveryFeeDrafts(Object.fromEntries(pricingRules.map((rule) => [rule.id, (rule.deliveryFeeSen / 100).toFixed(2)])))
  }, [pricingRules])

  useEffect(() => {
    if (!qrStore) {
      setQrDataUrl(null)
      setQrLoading(false)
      return
    }
    let cancelled = false
    setQrDataUrl(null)
    setQrLoading(true)
    generateStoreQrDataUrl(qrStore.url, qrStore.name)
      .then((dataUrl) => { if (!cancelled) setQrDataUrl(dataUrl) })
      .catch(() => { if (!cancelled) setError(t('Could not generate QR code.')) })
      .finally(() => { if (!cancelled) setQrLoading(false) })
    return () => { cancelled = true }
  }, [qrStore, t])

  useEffect(() => {
    if (!qrStore) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setQrStore(null) }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [qrStore])

  async function createBranch(event: FormEvent, regionId: string, regionStoreCount: number) {
    event.preventDefault(); setSaving(true); setError(null)
    const name = branchDrafts[regionId]?.trim() ?? ''
    try { await createDashboardBranch(buildStoreCreationInput(regionId, name, false, regionStoreCount === 0)); setBranchDrafts((current) => ({ ...current, [regionId]: '' })); await onBranchesChanged() } catch { setError(t('Store creation failed.')) } finally { setSaving(false) }
  }

  async function createRegion(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(null)
    try { const result = await createDashboardRegion({ name: regionName.trim(), slug: regionSlug.trim().toLowerCase() }); setRegionName(''); setRegionSlug(''); await onBranchesChanged(null, result.region.id) }
    catch (err) { setError(err instanceof ApiError && err.code === 'slug_taken' ? 'That region link is already in use.' : 'Region creation failed.') }
    finally { setSaving(false) }
  }

  function beginNameEdit(type: 'region' | 'branch', id: string, name: string) {
    setEditingName({ type, id })
    setNameDraft(name)
    setError(null)
  }

  async function saveName(event: FormEvent) {
    event.preventDefault()
    if (!editingName || !nameDraft.trim()) return
    setSaving(true); setError(null)
    try {
      if (editingName.type === 'region') await renameDashboardRegion(editingName.id, nameDraft.trim())
      else await renameDashboardBranch(editingName.id, nameDraft.trim())
      setEditingName(null)
      setNameDraft('')
      await onBranchesChanged()
    } catch {
      setError(t('Name update failed.'))
    } finally { setSaving(false) }
  }

  async function uploadQr(regionId: string, file: File | undefined) {
    if (!file) return
    setSaving(true); setError(null)
    try { await uploadDashboardPaymentQr(regionId, file); await onBranchesChanged() } catch (err) { setError(err instanceof ApiError && err.code === 'file_too_large' ? t('Payment QR is too large.') : t('Payment QR update failed.')) }
    finally { setSaving(false) }
  }

  async function removeQr(regionId: string) {
    if (!window.confirm(t('Remove payment QR from this region?'))) return
    setSaving(true); setError(null)
    try { await deleteDashboardPaymentQr(regionId); await onBranchesChanged() } catch { setError(t('Payment QR update failed.')) }
    finally { setSaving(false) }
  }

  async function removeRegion(region: DashboardRegion) {
    if (!window.confirm(t('Delete region "{name}"?', { name: region.name }))) return
    setSaving(true); setError(null)
    try {
      await deleteDashboardRegion(region.id)
      await onBranchesChanged(null, regions.find((candidate) => candidate.id !== region.id)?.id ?? null)
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'region_in_use' ? t('Remove stores and menu items before deleting this region.') : t('Region deletion failed.'))
    } finally { setSaving(false) }
  }

  async function removeBranch(branch: DashboardBranch) {
    if (!window.confirm(t('Delete store "{name}"?', { name: branch.name }))) return
    setSaving(true); setError(null)
    try {
      await deleteDashboardBranch(branch.id)
      await onBranchesChanged()
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'branch_in_use' ? t('This store cannot be deleted because it already has orders.') : t('Store deletion failed.'))
    } finally { setSaving(false) }
  }

  async function copyRegionLink(region: DashboardRegion) {
    try {
      await navigator.clipboard.writeText(buildRegionLink(tenantSlug, region.slug))
      setCopiedRegionId(region.id)
      window.setTimeout(() => setCopiedRegionId((current) => current === region.id ? null : current), 1800)
    } catch {
      setError(t('Could not copy link.'))
    }
  }

  function openStoreQr(name: string, url: string) {
    if (url) setQrStore({ name, url })
  }

  async function createRule(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(null)
    try { await createDashboardPricingRule({ name: newRuleName.trim(), sortOrder: pricingRules.length }); setNewRuleName(''); await onBranchesChanged() }
    catch { setError('Price rule could not be created.') } finally { setSaving(false) }
  }

  async function saveDeliveryFee(rule: DashboardPricingRule) {
    const amount = Number(deliveryFeeDrafts[rule.id])
    const deliveryFeeSen = Math.round(amount * 100)
    if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(deliveryFeeSen)) {
      setError('Enter a valid delivery fee.')
      return
    }
    setSaving(true); setError(null)
    try { await updateDashboardPricingRule(rule.id, { deliveryFeeSen }); await onBranchesChanged() }
    catch { setError('Delivery fee could not be updated.') } finally { setSaving(false) }
  }

  async function changeBranchRule(branchId: string, pricingRuleId: string) {
    setSaving(true); setError(null)
    try { await assignDashboardBranchPricingRule(branchId, pricingRuleId || null); await onBranchesChanged() }
    catch { setError('Location price rule could not be updated.') } finally { setSaving(false) }
  }

  async function changeMealPeriods(branchId: string, period: 'lunch' | 'dinner', checked: boolean) {
    const branch = allBranches.find((item) => item.id === branchId)
    if (!branch) return
    const current = branch.availableMealPeriods ?? ['lunch', 'dinner']
    const next = checked ? [...new Set([...current, period])] : current.filter((item) => item !== period)
    setSaving(true); setError(null)
    try { await updateDashboardBranchMealPeriods(branchId, next); await onBranchesChanged() }
    catch { setError('Meal periods could not be updated.') } finally { setSaving(false) }
  }

  const regionViews = groupStoresForActiveRegion(regions, allBranches, activeRegionId)
  return <div className="space-y-6">
    <section className="max-w-3xl rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="font-semibold">{t('Regions and stores')}</h2>
      {canManage && <form onSubmit={createRegion} className="mt-4 grid gap-3 border-b border-slate-100 pb-5 sm:grid-cols-[1fr_1fr_auto]"><input required value={regionName} onChange={(event) => setRegionName(event.target.value)} placeholder={t('Region name')} className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm" /><input required value={regionSlug} onChange={(event) => setRegionSlug(event.target.value)} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder={t('region-link')} className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm" /><button type="submit" disabled={saving || !regionName.trim() || !regionSlug.trim()} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{t('Add region')}</button></form>}
      <div className="mt-5 space-y-4">
        {regionViews.map(({ region, stores, isActive }) => <section key={region.id} className={`rounded-xl border p-4 ${isActive ? 'border-slate-400 bg-slate-50/60' : 'border-slate-200 bg-white'}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2"><div className="flex flex-wrap items-center gap-2">{editingName?.type === 'region' && editingName.id === region.id ? <form onSubmit={(event) => void saveName(event)} className="flex flex-wrap items-center gap-2"><input autoFocus required maxLength={120} value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} aria-label={t('Region name')} className="rounded border border-slate-300 px-2 py-1.5 text-sm" /><button type="submit" disabled={saving || !nameDraft.trim()} className="rounded border border-slate-300 px-2 py-1.5 text-xs disabled:opacity-50">{t('Save changes')}</button><button type="button" disabled={saving} onClick={() => setEditingName(null)} className="rounded border border-slate-300 px-2 py-1.5 text-xs">{t('Cancel')}</button></form> : <><h3 className="font-semibold text-slate-950">{region.name}</h3>{canManage && <button type="button" onClick={() => beginNameEdit('region', region.id, region.name)} className="text-xs font-medium text-slate-600 hover:text-slate-950">{t('Edit')}</button>}</>} </div><div className="flex items-center gap-3"><span className="text-xs text-slate-400">/{region.slug}</span>{canManage && <button type="button" disabled={saving} onClick={() => void removeRegion(region)} className="text-xs text-red-600 hover:text-red-800 disabled:opacity-50">{t('Delete region')}</button>}</div></div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-b border-slate-200 pb-4">
            <span className="min-w-0 flex-1 break-all text-xs text-slate-600">{buildRegionLink(tenantSlug, region.slug)}</span>
            <a href={buildRegionLink(tenantSlug, region.slug)} target="_blank" rel="noreferrer" className="rounded border border-slate-300 px-3 py-2 text-xs">{t('Open store')}</a>
            <button type="button" onClick={() => void copyRegionLink(region)} className="rounded border border-slate-300 px-3 py-2 text-xs">{copiedRegionId === region.id ? t('Copied') : t('Copy link')}</button>
            <button type="button" onClick={() => openStoreQr(region.name, buildRegionLink(tenantSlug, region.slug))} className="rounded border border-slate-300 px-3 py-2 text-xs">{t('QR code')}</button>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 pb-4">
            <span className="text-xs font-medium text-slate-600">{t('Payment QR code')}</span>
            {region.hasPaymentQr && <img src={`/api/dashboard/regions/${region.id}/payment-qr`} alt={t('Payment QR code')} className="h-16 w-16 rounded border border-slate-200 object-contain p-1" />}
            {canManage && <label className={`rounded border border-slate-300 px-3 py-2 text-xs font-medium ${saving ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}>{region.hasPaymentQr ? t('Change payment QR') : t('Upload payment QR')}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={saving} className="sr-only" onChange={(event) => { void uploadQr(region.id, event.target.files?.[0]); event.target.value = '' }} /></label>}
            {canManage && region.hasPaymentQr && <button type="button" disabled={saving} onClick={() => void removeQr(region.id)} className="text-xs text-red-600 disabled:opacity-50">{t('Remove payment QR')}</button>}
          </div>
          <div className="mt-3 space-y-2">
            {stores.length > 0 ? stores.map((branch) => <div key={branch.id} className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {editingName?.type === 'branch' && editingName.id === branch.id ? <form onSubmit={(event) => void saveName(event)} className="flex flex-wrap items-center gap-2"><input autoFocus required maxLength={120} value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} aria-label={t('Store name')} className="min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm" /><button type="submit" disabled={saving || !nameDraft.trim()} className="rounded border border-slate-300 px-2 py-1.5 text-xs disabled:opacity-50">{t('Save changes')}</button><button type="button" disabled={saving} onClick={() => setEditingName(null)} className="rounded border border-slate-300 px-2 py-1.5 text-xs">{t('Cancel')}</button></form> : <div className="flex items-center gap-2"><p className="font-medium text-slate-900">{branch.name}</p>{canManage && <button type="button" onClick={() => beginNameEdit('branch', branch.id, branch.name)} className="text-xs font-medium text-slate-600 hover:text-slate-950">{t('Edit')}</button>}</div>}
                {canManage && <button type="button" disabled={saving} onClick={() => void removeBranch(branch)} className="rounded border border-red-200 px-3 py-2 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50">{t('Delete store')}</button>}
              </div>
              {canManage && <div className="mt-3 flex justify-end"><label className="text-xs font-medium text-slate-600">Price rule <select value={branch.pricingRuleId ?? ''} disabled={saving} onChange={(event) => void changeBranchRule(branch.id, event.target.value)} className="ml-2 rounded border border-slate-300 bg-white px-2 py-1.5"><option value="">Not set</option>{pricingRules.filter((rule) => rule.isActive).map((rule) => <option key={rule.id} value={rule.id}>{rule.name}</option>)}</select></label></div>}
              <div className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600"><span className="font-medium">{t('Meal period')}:</span>{(['lunch', 'dinner'] as const).map((period) => <label key={period} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={(branch.availableMealPeriods ?? ['lunch', 'dinner']).includes(period)} disabled={!canManage || saving} onChange={(event) => void changeMealPeriods(branch.id, period, event.target.checked)} />{t(period === 'lunch' ? 'Lunch' : 'Dinner')}</label>)}</div>
            </div>) : <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-sm text-slate-500">{t('No stores in this region yet.')}</p>}
          </div>
          {canManage && <form onSubmit={(event) => void createBranch(event, region.id, stores.length)} className="mt-4 flex flex-wrap gap-3 border-t border-slate-200 pt-4"><input required value={branchDrafts[region.id] ?? ''} onChange={(event) => setBranchDrafts((current) => ({ ...current, [region.id]: event.target.value }))} placeholder={t('Store name')} className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2.5 text-sm" /><button type="submit" disabled={saving || !branchDrafts[region.id]?.trim()} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{t('Add store')}</button></form>}
        </section>)}
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </section>
    <section className="max-w-3xl rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold">Price rules</h2><p className="mt-1 text-sm text-slate-500">Set the fixed delivery fee charged once per order. Meal prices stay at their listed base price.</p>{canManage && <form onSubmit={createRule} className="mt-4 flex gap-2"><input required value={newRuleName} onChange={(event) => setNewRuleName(event.target.value)} maxLength={80} placeholder="e.g. Klang Valley delivery" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2.5 text-sm" /><button type="submit" disabled={saving || !newRuleName.trim()} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">Add rule</button></form>}<div className="mt-4 divide-y divide-slate-100">{pricingRules.map((rule) => <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><span className="font-medium">{rule.name}</span><label className="ml-4 text-xs text-slate-600">Delivery fee (RM)<input disabled={!canManage || saving} value={deliveryFeeDrafts[rule.id] ?? '0.00'} onChange={(event) => setDeliveryFeeDrafts((current) => ({ ...current, [rule.id]: event.target.value }))} type="number" min="0" step="0.01" className="ml-2 w-28 rounded border border-slate-300 px-2 py-1.5 text-sm" /></label></div>{canManage && <div className="flex items-center gap-2"><button type="button" disabled={saving || deliveryFeeDrafts[rule.id] === (rule.deliveryFeeSen / 100).toFixed(2)} onClick={() => void saveDeliveryFee(rule)} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-50">Save fee</button><button type="button" aria-pressed={rule.isActive} onClick={() => void updateDashboardPricingRule(rule.id, { isActive: !rule.isActive }).then(() => onBranchesChanged())} className={`rounded border px-2 py-1 text-xs font-medium ${rule.isActive ? 'border-cyan-300 bg-cyan-50 text-cyan-800 hover:bg-cyan-100' : 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100'}`}>{rule.isActive ? 'Active' : 'Inactive'}</button><button type="button" onClick={() => void deleteDashboardPricingRule(rule.id).then(() => onBranchesChanged()).catch(() => setError('This price rule is still used by a location or meal.'))} className="text-xs text-red-600">Delete</button></div>}</div>)}{pricingRules.length === 0 && <p className="py-4 text-sm text-slate-500">Add a rule before creating scheduled meals.</p>}</div></section>
    {qrStore && <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setQrStore(null) }} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"><section role="dialog" aria-modal="true" aria-labelledby="store-qr-title" className="w-full max-w-sm rounded-lg bg-white p-5 shadow-xl"><div className="flex items-start justify-between gap-4"><div className="min-w-0"><h2 id="store-qr-title" className="break-words text-lg font-semibold text-slate-950">{qrStore.name}</h2><p className="mt-1 break-all text-xs text-slate-500">{qrStore.url}</p></div><button type="button" autoFocus onClick={() => setQrStore(null)} aria-label={t('Close')} className="rounded border border-slate-300 px-2 py-1 text-sm text-slate-600 hover:bg-slate-50">×</button></div><div className="mt-4 flex min-h-64 items-center justify-center rounded border border-slate-200 bg-white p-3">{qrLoading ? <span className="text-sm text-slate-500">{t('Generating QR code...')}</span> : qrDataUrl ? <img src={qrDataUrl} alt={t('QR code for {name}', { name: qrStore.name })} className="h-auto w-full max-w-[320px]" /> : <span role="alert" className="text-sm text-red-700">{t('Could not generate QR code.')}</span>}</div><div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setQrStore(null)} className="rounded border border-slate-300 px-3 py-2 text-sm">{t('Close')}</button><a href={qrDataUrl ?? undefined} download={`${qrStore.name.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'store'}-qr-code.svg`} aria-disabled={!qrDataUrl} className={`rounded bg-slate-950 px-3 py-2 text-sm font-medium text-white ${qrDataUrl ? '' : 'pointer-events-none opacity-50'}`}>{t('Download QR')}</a></div></section></div>}
  </div>
}

function Catalog({ products, categories, pricingRules, regionId, regionName, canManage, onCreated }: { products: DashboardProduct[]; categories: DashboardCategory[]; pricingRules: DashboardPricingRule[]; regionId: string | null; regionName: string; canManage: boolean; onCreated: () => Promise<void> }) {
  const { t } = useLanguage()
  const [productName, setProductName] = useState('')
  const [price, setPrice] = useState('')
  const [kind, setKind] = useState<'add_on' | 'scheduled_meal' | 'recurring_meal'>('add_on')
  const [serviceDate, setServiceDate] = useState('')
  const [servicePeriod, setServicePeriod] = useState<'lunch' | 'dinner'>('lunch')
  const [cutoffMalaysiaTime, setCutoffMalaysiaTime] = useState('09:00')
  const [weeklyDay, setWeeklyDay] = useState(1)
  const [weeklyCutoffTime, setWeeklyCutoffTime] = useState('09:00')
  const [categoryId, setCategoryId] = useState('')
  const [categoryName, setCategoryName] = useState('')
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [newAddonConfig, setNewAddonConfig] = useState<DashboardAddonConfig>({ groups: [] })
  const [kitchenCategory, setKitchenCategory] = useState<ProductKitchenCategory | ''>('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [editingPrice, setEditingPrice] = useState('')
  const [editingCategoryId, setEditingCategoryId] = useState('')
  const [editingImageUrl, setEditingImageUrl] = useState<string | null>(null)
  const [editingAvailable, setEditingAvailable] = useState(true)
  const [editingKind, setEditingKind] = useState<ProductKind>('add_on')
  const [editingServiceDate, setEditingServiceDate] = useState('')
  const [editingServicePeriod, setEditingServicePeriod] = useState<'lunch' | 'dinner'>('lunch')
  const [editingCutoffMalaysiaTime, setEditingCutoffMalaysiaTime] = useState('09:00')
  const [editingWeeklyDay, setEditingWeeklyDay] = useState(1)
  const [editingWeeklyCutoffTime, setEditingWeeklyCutoffTime] = useState('09:00')
  const [editingAddonConfig, setEditingAddonConfig] = useState<DashboardAddonConfig>({ groups: [] })
  const [editingKitchenCategory, setEditingKitchenCategory] = useState<ProductKitchenCategory | ''>('')
  const [imageLoading, setImageLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function addCategory(event: FormEvent) {
    event.preventDefault()
    setSaving(true); setError(null)
    try { await createDashboardCategory({ name: categoryName.trim(), regionId }); setCategoryName(''); await onCreated() } catch { setError(t('Category creation failed.')) } finally { setSaving(false) }
  }

  async function deleteCategory(category: DashboardCategory) {
    if (!window.confirm(t('Delete category "{name}"? Its products will be kept as uncategorized.', { name: category.name }))) return
    setSaving(true)
    setError(null)
    try {
      await deleteDashboardCategory(category.id, regionId)
      await onCreated()
    } catch {
      setError(t('Category deletion failed.'))
    } finally {
      setSaving(false)
    }
  }

  async function addProduct() {
    const priceSen = Math.round(Number(price) * 100)
    if (!productName.trim() || !Number.isFinite(priceSen) || priceSen < 0) { setError(t('Enter a valid product name and price.')); return }
    const scheduleError = validateScheduledMealDraft({ kind, serviceDate, servicePeriod, cutoffMalaysiaTime, weeklyDay, weeklyCutoffTime })
    if (scheduleError) { setError(scheduleError); return }
    setSaving(true); setError(null)
    try { await createDashboardProduct({ name: productName.trim(), imageUrl, priceSen, kitchenCategory: kitchenCategory || (kind === 'add_on' ? null : 'meal'), categoryId: categoryId || null, isPublic: true, isAvailable: true, kind, serviceDate: kind === 'scheduled_meal' ? serviceDate : undefined, servicePeriod, cutoffMalaysiaTime, weeklyDay: kind === 'recurring_meal' ? weeklyDay : undefined, weeklyCutoffTime: kind === 'recurring_meal' ? weeklyCutoffTime : undefined, addonConfig: kind === 'add_on' ? undefined : getProductAddonConfig(newAddonConfig), regionId }); setProductName(''); setPrice(''); setCategoryId(''); setImageUrl(null); setServiceDate(''); setNewAddonConfig({ groups: [] }); setKitchenCategory(''); await onCreated() } catch (err) { setError(err instanceof ApiError && err.code === 'invalid_scheduled_meal' ? 'Assign an active price rule to a store in this region before publishing a meal.' : t('Product creation failed.')) } finally { setSaving(false) }
  }

  async function toggleAvailability(product: DashboardProduct) {
    try { await updateDashboardProduct(product.id, { isAvailable: !product.isAvailable }, regionId); await onCreated() } catch { setError(t('Product status update failed.')) }
  }

  async function deleteProduct(product: DashboardProduct) {
    if (!window.confirm(t('Delete this product? This cannot be undone.'))) return
    setError(null)
    try {
      await deleteDashboardProduct(product.id, regionId)
      await onCreated()
    } catch {
      setError(t('Product deletion failed.'))
    }
  }

  function startEditing(product: DashboardProduct) {
    const nextKind = getProductKind(product)
    setEditingId(product.id)
    setEditingName(product.name)
    setEditingKitchenCategory(product.kitchenCategory ?? (nextKind === 'add_on' ? '' : 'meal'))
    setEditingPrice((product.priceSen / 100).toFixed(2))
    setEditingCategoryId(product.categoryId ?? '')
    setEditingImageUrl(product.imageUrl)
    setEditingAvailable(product.isAvailable)
    setEditingKind(nextKind)
    setEditingServiceDate(product.serviceDate ?? '')
    setEditingServicePeriod(product.servicePeriod ?? 'lunch')
    setEditingCutoffMalaysiaTime(formatMalaysiaTime(product.orderCutoffAt) || (product.servicePeriod === 'dinner' ? '13:00' : '09:00'))
    setEditingWeeklyDay(product.weeklyDay ?? 1)
    setEditingWeeklyCutoffTime(product.weeklyCutoffTime ?? (product.servicePeriod === 'dinner' ? '13:00' : '09:00'))
    setEditingAddonConfig(product.addonConfig ? structuredClone(product.addonConfig) : { groups: [] })
    setError(null)
  }

  function cancelEditing() {
    setEditingId(null)
    setEditingName('')
    setEditingKitchenCategory('')
    setEditingPrice('')
    setEditingCategoryId('')
    setEditingImageUrl(null)
    setEditingKind('add_on')
    setEditingServiceDate('')
    setEditingServicePeriod('lunch')
    setEditingCutoffMalaysiaTime('09:00')
    setEditingWeeklyDay(1)
    setEditingWeeklyCutoffTime('09:00')
    setEditingAddonConfig({ groups: [] })
  }

  async function saveProduct(productId: string) {
    const priceSen = Math.round(Number(editingPrice) * 100)
    if (!editingName.trim() || !Number.isFinite(priceSen) || priceSen < 0) { setError(t('Enter a valid product name and price.')); return }
    const scheduleError = validateScheduledMealDraft({
      kind: editingKind,
      serviceDate: editingServiceDate,
      servicePeriod: editingServicePeriod,
      cutoffMalaysiaTime: editingCutoffMalaysiaTime,
      weeklyDay: editingWeeklyDay,
      weeklyCutoffTime: editingWeeklyCutoffTime,
    })
    if (scheduleError) { setError(scheduleError); return }
    setSaving(true); setError(null)
    try {
      await updateDashboardProduct(productId, {
        name: editingName.trim(), priceSen, categoryId: editingCategoryId || null, imageUrl: editingImageUrl, isAvailable: editingAvailable,
        kitchenCategory: editingKitchenCategory || (editingKind === 'add_on' ? null : 'meal'),
        kind: editingKind,
        serviceDate: editingKind === 'scheduled_meal' ? editingServiceDate : undefined,
        servicePeriod: editingKind === 'add_on' ? undefined : editingServicePeriod,
        cutoffMalaysiaTime: editingKind === 'scheduled_meal' ? editingCutoffMalaysiaTime : undefined,
        weeklyDay: editingKind === 'recurring_meal' ? editingWeeklyDay : undefined,
        weeklyCutoffTime: editingKind === 'recurring_meal' ? editingWeeklyCutoffTime : undefined,
        addonConfig: editingAddonConfig.groups.length ? editingAddonConfig : null,
      }, regionId)
      cancelEditing()
      await onCreated()
    } catch { setError(t('Product update failed.')) } finally { setSaving(false) }
  }

  async function handleImage(event: ChangeEvent<HTMLInputElement>, target: 'new' | 'edit') {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImageLoading(true); setError(null)
    try {
      const compressed = await compressImage(file)
      if (target === 'new') setImageUrl(compressed)
      else setEditingImageUrl(compressed)
    } catch (imageError) { setError((imageError as Error).message === 'image_too_large' ? t('Image is too large after compression.') : t('Please choose an image file.')) } finally { setImageLoading(false) }
  }

  return <div className="space-y-6">
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">{t('Product catalog')} · {regionName}</h2><p className="mt-1 text-sm text-slate-500">{t('Region menu')}</p></div>{!canManage && <span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-500">{t('Read only')}</span>}</div>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {canManage && <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3"><div className="flex gap-1 rounded-md bg-slate-200/70 p-1"><button type="button" onClick={() => setKind('add_on')} className={`rounded px-3 py-1.5 text-sm ${kind === 'add_on' ? 'bg-white shadow-sm' : 'text-slate-600'}`}>Add-on</button><button type="button" onClick={() => setKind('scheduled_meal')} className={`rounded px-3 py-1.5 text-sm ${kind === 'scheduled_meal' ? 'bg-white shadow-sm' : 'text-slate-600'}`}>One-time meal</button><button type="button" onClick={() => setKind('recurring_meal')} className={`rounded px-3 py-1.5 text-sm ${kind === 'recurring_meal' ? 'bg-white shadow-sm' : 'text-slate-600'}`}>Weekly meal</button></div>{kind !== 'add_on' && <div className="mt-3 grid gap-3 md:grid-cols-3">{kind === 'recurring_meal' ? <><label className="text-sm font-medium">Repeat every week<select value={weeklyDay} onChange={(event) => setWeeklyDay(Number(event.target.value))} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value={1}>Monday</option><option value={2}>Tuesday</option><option value={3}>Wednesday</option><option value={4}>Thursday</option><option value={5}>Friday</option></select></label><label className="text-sm font-medium">Meal period<select value={servicePeriod} onChange={(event) => { const next = event.target.value as 'lunch' | 'dinner'; setServicePeriod(next); setWeeklyCutoffTime(next === 'lunch' ? '09:00' : '13:00') }} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value="lunch">Lunch</option><option value="dinner">Dinner</option></select></label><label className="text-sm font-medium">Order cutoff, Malaysia time<input value={weeklyCutoffTime} onChange={(event) => setWeeklyCutoffTime(event.target.value)} type="time" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label></> : <><label className="text-sm font-medium">Service date<input value={serviceDate} onChange={(event) => setServiceDate(event.target.value)} type="date" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label><label className="text-sm font-medium">Meal period<select value={servicePeriod} onChange={(event) => { const next = event.target.value as 'lunch' | 'dinner'; setServicePeriod(next); setCutoffMalaysiaTime(next === 'lunch' ? '09:00' : '13:00') }} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value="lunch">Lunch</option><option value="dinner">Dinner</option></select></label><label className="text-sm font-medium">Cutoff, Malaysia time<input value={cutoffMalaysiaTime} onChange={(event) => setCutoffMalaysiaTime(event.target.value)} type="time" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label></>}{pricingRules.filter((rule) => rule.isActive).length === 0 && <p className="col-span-full text-sm text-amber-800">Assign an active price rule to every store in this region before publishing a meal.</p>}</div>}</div>}
      {canManage && <div className="mt-4 space-y-3 border-t border-slate-100 pt-4"><div className="grid gap-3 md:grid-cols-[1fr_140px_180px_auto]"><input value={productName} onChange={(event) => setProductName(event.target.value)} placeholder={t('Product name')} aria-label={t('Product name')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" /><input value={price} onChange={(event) => setPrice(event.target.value)} placeholder={t('Price RM')} type="number" min="0" step="0.01" aria-label={t('Price RM')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" /><select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} aria-label={t('Product category')} className="rounded-lg border border-slate-300 px-3 py-2 text-sm"><option value="">{t('Uncategorized')}</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select><button type="button" onClick={() => void addProduct()} disabled={saving || imageLoading} className="rounded-lg bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Add product')}</button></div><div className="flex flex-wrap items-center gap-3"><label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"><input type="file" accept="image/*" onChange={(event) => void handleImage(event, 'new')} className="sr-only" />{imageLoading ? t('Image is being optimized...') : imageUrl ? t('Change image') : t('Upload image')}</label>{imageUrl && <><img src={imageUrl} alt={t('Product image')} className="h-12 w-12 rounded-lg object-cover" /><button type="button" onClick={() => setImageUrl(null)} className="text-xs font-medium text-red-600">{t('Remove image')}</button></>}</div><KitchenCategorySelect allowUnclassified={kind === 'add_on'} value={kitchenCategory || (kind === 'add_on' ? '' : 'meal')} onChange={(value) => setKitchenCategory(value as ProductKitchenCategory | '')} />{kind !== 'add_on' && <AddonConfigEditor config={newAddonConfig} onChange={setNewAddonConfig} />}</div>}
    </section>
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-4"><h3 className="font-semibold">{t('Existing products')}</h3></div>
      {products.length === 0 ? <p className="px-4 py-10 text-center text-sm text-slate-500">{t('No products yet.')}</p> : <div className="divide-y divide-slate-100">{products.map((product) => editingId === product.id
        ? <ProductEditPanel key={product.id} categories={categories} name={editingName} price={editingPrice} categoryId={editingCategoryId} imageUrl={editingImageUrl} available={editingAvailable} kind={editingKind} serviceDate={editingServiceDate} servicePeriod={editingServicePeriod} cutoffMalaysiaTime={editingCutoffMalaysiaTime} weeklyDay={editingWeeklyDay} weeklyCutoffTime={editingWeeklyCutoffTime} kitchenCategory={editingKitchenCategory} onKitchenCategoryChange={(value) => setEditingKitchenCategory(value as ProductKitchenCategory | '')} addonConfig={editingAddonConfig} onAddonConfigChange={setEditingAddonConfig} saving={saving} imageLoading={imageLoading} onNameChange={setEditingName} onPriceChange={setEditingPrice} onCategoryChange={setEditingCategoryId} onImage={(event) => void handleImage(event, 'edit')} onImageRemove={() => setEditingImageUrl(null)} onAvailableChange={setEditingAvailable} onKindChange={setEditingKind} onServiceDateChange={setEditingServiceDate} onServicePeriodChange={setEditingServicePeriod} onCutoffChange={setEditingCutoffMalaysiaTime} onWeeklyDayChange={setEditingWeeklyDay} onWeeklyCutoffChange={setEditingWeeklyCutoffTime} onSave={() => void saveProduct(product.id)} onCancel={cancelEditing} />
        : <div key={product.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"><div className="flex min-w-0 items-center gap-3">{product.imageUrl && <img src={product.imageUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />}<div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="break-words font-medium">{product.name}</p><span className="rounded-full bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600">{productKindLabel(getProductKind(product))}</span></div><p className="text-sm text-slate-500">{formatSen(product.priceSen)} · {product.categoryName ?? t('Uncategorized')}</p></div></div><div className="flex flex-wrap items-center gap-2"><button type="button" disabled={!canManage} onClick={() => startEditing(product)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">{t('Edit')}</button><button type="button" disabled={!canManage} onClick={() => void toggleAvailability(product)} className={`rounded-full px-2.5 py-1 text-xs font-medium ${product.isAvailable ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{product.isAvailable ? t('Available') : t('Unavailable')}</button><button type="button" disabled={!canManage} onClick={() => void deleteProduct(product)} className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50">{t('Delete')}</button></div></div>)} </div>}
    </section>
    <section className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">{t('Categories')}</h3>{canManage && <form onSubmit={addCategory} className="mt-3 flex gap-2"><input required value={categoryName} onChange={(event) => setCategoryName(event.target.value)} placeholder={t('New category name')} aria-label={t('New category name')} className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" /><button type="submit" disabled={saving} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">{t('Add category')}</button></form>}<div className="mt-4 flex flex-wrap gap-2">{categories.map((category) => <span key={category.id} className="inline-flex items-center gap-2 rounded-full bg-slate-100 pl-3 pr-2 py-1 text-sm text-slate-600">{category.name}{canManage && <button type="button" disabled={saving} onClick={() => void deleteCategory(category)} className="rounded-full px-1.5 py-0.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50">{t('Delete')}</button>}</span>)}</div></section>
  </div>
}

function productKindLabel(kind: ProductKind) {
  return kind === 'add_on' ? 'Add-on' : kind === 'scheduled_meal' ? 'One-time meal' : 'Weekly meal'
}

type ProductEditPanelProps = {
  categories: DashboardCategory[]
  name: string
  price: string
  categoryId: string
  imageUrl: string | null
  available: boolean
  kind: ProductKind
  serviceDate: string
  servicePeriod: 'lunch' | 'dinner'
  cutoffMalaysiaTime: string
  weeklyDay: number
  weeklyCutoffTime: string
  addonConfig: DashboardAddonConfig
  kitchenCategory: string
  onKitchenCategoryChange: (value: string) => void
  onAddonConfigChange: (value: DashboardAddonConfig) => void
  saving: boolean
  imageLoading: boolean
  onNameChange: (value: string) => void
  onPriceChange: (value: string) => void
  onCategoryChange: (value: string) => void
  onImage: (event: ChangeEvent<HTMLInputElement>) => void
  onImageRemove: () => void
  onAvailableChange: (value: boolean) => void
  onKindChange: (value: ProductKind) => void
  onServiceDateChange: (value: string) => void
  onServicePeriodChange: (value: 'lunch' | 'dinner') => void
  onCutoffChange: (value: string) => void
  onWeeklyDayChange: (value: number) => void
  onWeeklyCutoffChange: (value: string) => void
  onSave: () => void
  onCancel: () => void
}

function ProductEditPanel({ kitchenCategory, onKitchenCategoryChange, categories, name, price, categoryId, imageUrl, available, kind, serviceDate, servicePeriod, cutoffMalaysiaTime, weeklyDay, weeklyCutoffTime, addonConfig, onAddonConfigChange, saving, imageLoading, onNameChange, onPriceChange, onCategoryChange, onImage, onImageRemove, onAvailableChange, onKindChange, onServiceDateChange, onServicePeriodChange, onCutoffChange, onWeeklyDayChange, onWeeklyCutoffChange, onSave, onCancel }: ProductEditPanelProps) {
  return <div className="space-y-3 bg-slate-50 px-4 py-4">
    <div className="grid gap-3 md:grid-cols-[1fr_140px_180px]">
      <input value={name} onChange={(event) => onNameChange(event.target.value)} aria-label="Product name" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
      <input value={price} onChange={(event) => onPriceChange(event.target.value)} aria-label="Price RM" type="number" min="0" step="0.01" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
      <select value={categoryId} onChange={(event) => onCategoryChange(event.target.value)} aria-label="Product category" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"><option value="">Uncategorized</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select>
    </div>
    <div className="grid gap-3 md:grid-cols-3">
      <label className="text-sm font-medium">Product type<select value={kind} onChange={(event) => onKindChange(event.target.value as ProductKind)} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value="add_on">Add-on</option><option value="scheduled_meal">One-time meal</option><option value="recurring_meal">Weekly meal</option></select></label>
      {kind === 'scheduled_meal' && <label className="text-sm font-medium">Service date<input value={serviceDate} onChange={(event) => onServiceDateChange(event.target.value)} type="date" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label>}
      {kind === 'recurring_meal' && <label className="text-sm font-medium">Repeat every week<select value={weeklyDay} onChange={(event) => onWeeklyDayChange(Number(event.target.value))} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value={1}>Monday</option><option value={2}>Tuesday</option><option value={3}>Wednesday</option><option value={4}>Thursday</option><option value={5}>Friday</option></select></label>}
      {kind !== 'add_on' && <label className="text-sm font-medium">Meal period<select value={servicePeriod} onChange={(event) => onServicePeriodChange(event.target.value as 'lunch' | 'dinner')} className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5"><option value="lunch">Lunch</option><option value="dinner">Dinner</option></select></label>}
      {kind === 'scheduled_meal' && <label className="text-sm font-medium">Cutoff, Malaysia time<input value={cutoffMalaysiaTime} onChange={(event) => onCutoffChange(event.target.value)} type="time" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label>}
      {kind === 'recurring_meal' && <label className="text-sm font-medium">Order cutoff, Malaysia time<input value={weeklyCutoffTime} onChange={(event) => onWeeklyCutoffChange(event.target.value)} type="time" className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5" /></label>}
    </div>
    <KitchenCategorySelect allowUnclassified={kind === 'add_on'} value={kitchenCategory || (kind === 'add_on' ? '' : 'meal')} onChange={onKitchenCategoryChange} />
    <AddonConfigEditor config={addonConfig} onChange={onAddonConfigChange} />
    <div className="flex flex-wrap items-center gap-3"><label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50"><input type="file" accept="image/*" onChange={onImage} className="sr-only" />{imageLoading ? 'Image is being optimized...' : imageUrl ? 'Change image' : 'Upload image'}</label>{imageUrl && <><img src={imageUrl} alt="Product image" className="h-12 w-12 rounded-lg object-cover" /><button type="button" onClick={onImageRemove} className="text-xs font-medium text-red-600">Remove image</button></>}<label className="inline-flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={available} onChange={(event) => onAvailableChange(event.target.checked)} />Available</label></div>
    <div className="flex flex-wrap gap-2"><button type="button" disabled={saving || imageLoading} onClick={onSave} className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Save changes</button><button type="button" disabled={saving} onClick={onCancel} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50">Cancel</button></div>
    <p className="text-xs text-slate-500">Editing {productKindLabel(kind)} settings.</p>
  </div>
}

function AddonConfigEditor({ config, onChange }: { config: DashboardAddonConfig; onChange: (value: DashboardAddonConfig) => void }) {
  function updateGroup(groupId: string, update: (group: DashboardAddonGroup) => DashboardAddonGroup) {
    onChange({ groups: config.groups.map((group) => group.id === groupId ? update(group) : group) })
  }
  function updateOption(groupId: string, optionId: string, update: (option: DashboardAddonOption) => DashboardAddonOption) {
    updateGroup(groupId, (group) => ({ ...group, options: group.options.map((option) => option.id === optionId ? update(option) : option) }))
  }
  function addGroup() {
    onChange({ groups: [...config.groups, { id: crypto.randomUUID(), name: '', required: false, minSelections: 0, maxSelections: 1, options: [] }] })
  }
  return <section className="space-y-3 border-t border-slate-200 pt-3">
    <div className="flex items-center justify-between gap-3"><div><h3 className="text-sm font-semibold">Menu add-ons</h3><p className="text-xs text-slate-500">Configure free or paid choices for this menu item.</p></div><button type="button" onClick={addGroup} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">Add group</button></div>
    {config.groups.map((group) => <div key={group.id} className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_100px_100px_auto]"><label className="text-xs font-medium text-slate-600">Group name<input value={group.name} onChange={(event) => updateGroup(group.id, (item) => ({ ...item, name: event.target.value }))} placeholder="Toppings" className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label><label className="text-xs font-medium text-slate-600">Min<input type="number" min="0" max="100" value={group.minSelections} onChange={(event) => updateGroup(group.id, (item) => ({ ...item, minSelections: Number(event.target.value), required: Number(event.target.value) > 0 }))} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label><label className="text-xs font-medium text-slate-600">Max<input type="number" min="0" max="100" value={group.maxSelections} onChange={(event) => updateGroup(group.id, (item) => ({ ...item, maxSelections: Math.max(item.minSelections, Number(event.target.value)) }))} className="mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label><button type="button" onClick={() => onChange({ groups: config.groups.filter((item) => item.id !== group.id) })} aria-label="Delete group" className="self-end px-2 py-1.5 text-sm text-red-700">Delete</button></div>
      <label className="inline-flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={group.required} onChange={(event) => updateGroup(group.id, (item) => ({ ...item, required: event.target.checked, minSelections: event.target.checked ? Math.max(1, item.minSelections) : 0 }))} />Required</label>
      <div className="space-y-2">{group.options.map((option) => <div key={option.id} className="grid items-center gap-2 sm:grid-cols-[1fr_120px_100px_180px_auto_auto]"><input value={option.name} onChange={(event) => updateOption(group.id, option.id, (item) => ({ ...item, name: event.target.value }))} placeholder="Extra egg" aria-label="Add-on name" className="min-w-0 rounded border border-slate-300 px-2 py-1.5 text-sm" /><label className="text-xs text-slate-500">Price (RM)<input type="number" min="0" step="0.01" value={(option.priceSen / 100).toFixed(2)} onChange={(event) => updateOption(group.id, option.id, (item) => ({ ...item, priceSen: Math.max(0, Math.round(Number(event.target.value || 0) * 100)) }))} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label><label className="text-xs text-slate-500">Max quantity<input type="number" min="0" max="100" placeholder="No limit" value={option.maxQuantity ?? ''} onChange={(event) => updateOption(group.id, option.id, (item) => ({ ...item, maxQuantity: event.target.value === '' ? undefined : Math.max(0, Math.min(100, Number(event.target.value))) }))} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-900" /></label><KitchenCategorySelect addon value={option.kitchenCategory ?? null} onChange={(value) => updateOption(group.id, option.id, (item) => ({ ...item, kitchenCategory: (value || null) as AddonKitchenCategory | null }))} /><label className="flex items-center gap-1 text-xs text-slate-600"><input type="checkbox" checked={option.isAvailable} onChange={(event) => updateOption(group.id, option.id, (item) => ({ ...item, isAvailable: event.target.checked }))} />Available</label><button type="button" aria-label="Delete option" onClick={() => updateGroup(group.id, (item) => ({ ...item, options: item.options.filter((entry) => entry.id !== option.id) }))} className="px-2 py-1.5 text-sm text-red-700">×</button></div>)}</div>
      <button type="button" onClick={() => updateGroup(group.id, (item) => ({ ...item, options: [...item.options, { id: crypto.randomUUID(), name: '', priceSen: 0, isAvailable: true }] }))} className="rounded border border-slate-300 px-2 py-1.5 text-xs">Add option</button>
    </div>)}
  </section>
}

function Settings({ settings, canManage, onSaved }: { settings: DashboardSettings | null; canManage: boolean; onSaved: () => Promise<void> }) {
  const { t } = useLanguage()
  const [storeName, setStoreName] = useState(settings?.tenant.name ?? '')
  const [storeSlug, setStoreSlug] = useState(settings?.tenant.slug ?? '')
  const [design, setDesign] = useState<'clean' | 'midnight' | 'warm'>('clean')
  const [tagline, setTagline] = useState('')
  const [bankName, setBankName] = useState('')
  const [bankAccountNumber, setBankAccountNumber] = useState('')
  const [bankAccountName, setBankAccountName] = useState('')
  const [receiptRetentionDays, setReceiptRetentionDays] = useState(90)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setStoreName(settings?.tenant.name ?? '')
    setStoreSlug(settings?.tenant.slug ?? '')
    const businessInfo = settings?.settings.businessInfo
    const savedDesign = businessInfo?.design
    setDesign(savedDesign === 'midnight' || savedDesign === 'warm' ? savedDesign : 'clean')
    setTagline(typeof businessInfo?.tagline === 'string' ? businessInfo.tagline : '')
    setBankName(typeof businessInfo?.bankName === 'string' ? businessInfo.bankName : '')
    setBankAccountNumber(typeof businessInfo?.bankAccountNumber === 'string' ? businessInfo.bankAccountNumber : '')
    setBankAccountName(typeof businessInfo?.bankAccountName === 'string' ? businessInfo.bankAccountName : '')
    setReceiptRetentionDays(settings?.settings.receiptRetentionDays ?? 90)
  }, [settings])
  async function save(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(null)
    try {
      await updateDashboardSettings({ name: storeName.trim(), slug: storeSlug.trim().toLowerCase(), businessInfo: { ...(settings?.settings.businessInfo ?? {}), design, tagline: tagline.trim() || null, bankName: bankName.trim() || null, bankAccountNumber: bankAccountNumber.trim() || null, bankAccountName: bankAccountName.trim() || null }, receiptRetentionDays })
      await onSaved()
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'slug_taken' ? t('This link name is already in use.') : err instanceof ApiError && err.code === 'invalid_input' ? t('Link names may only contain lowercase letters, numbers, and hyphens.') : t('Store settings could not be saved.'))
    } finally { setSaving(false) }
  }
  return <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-5"><h2 className="font-semibold">{t('Store settings')}</h2><p className="mt-1 text-sm text-slate-500">{t('Update the store name and public link used by customers.')}</p><form onSubmit={save} className="mt-6 space-y-4">
    <div><label htmlFor="store-name" className="mb-1.5 block text-sm font-medium">{t('Store name')}</label><input id="store-name" value={storeName} onChange={(event) => setStoreName(event.target.value)} disabled={!canManage} maxLength={120} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div>
    <div><label htmlFor="store-slug" className="mb-1.5 block text-sm font-medium">{t('Public link name')}</label><div className="flex items-center"><span className="rounded-l-lg border border-r-0 border-slate-300 bg-slate-50 px-3 py-2.5 text-sm text-slate-500">/</span><input id="store-slug" value={storeSlug} onChange={(event) => setStoreSlug(event.target.value)} disabled={!canManage} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxLength={80} className="min-w-0 flex-1 rounded-r-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div><p className="mt-1 text-xs text-slate-400">{t('Use lowercase letters, numbers, and hyphens only.')}</p></div>
    <div><label htmlFor="store-design" className="mb-1.5 block text-sm font-medium">{t('Store style')}</label><select id="store-design" value={design} onChange={(event) => setDesign(event.target.value as typeof design)} disabled={!canManage} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100"><option value="clean">{t('Clean white')}</option><option value="midnight">{t('Midnight blue')}</option><option value="warm">{t('Warm orange')}</option></select></div>
    <div><label htmlFor="store-tagline" className="mb-1.5 block text-sm font-medium">{t('Welcome tagline (optional)')}</label><input id="store-tagline" value={tagline} onChange={(event) => setTagline(event.target.value)} disabled={!canManage} maxLength={160} placeholder={t('e.g. Freshly made every day')} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div>
    <div className="border-t border-slate-200 pt-4"><h3 className="font-medium">{t('Bank transfer details')}</h3><p className="mt-1 text-xs text-slate-500">{t('These details appear on the customer payment page after an order is submitted.')}</p><div className="mt-3 space-y-3"><div><label htmlFor="bank-name" className="mb-1.5 block text-sm font-medium">{t('Bank name')}</label><input id="bank-name" value={bankName} onChange={(event) => setBankName(event.target.value)} disabled={!canManage} maxLength={120} placeholder={t('e.g. Maybank')} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div><div><label htmlFor="bank-account-number" className="mb-1.5 block text-sm font-medium">{t('Bank account number')}</label><input id="bank-account-number" value={bankAccountNumber} onChange={(event) => setBankAccountNumber(event.target.value)} disabled={!canManage} maxLength={80} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div><div><label htmlFor="bank-account-name" className="mb-1.5 block text-sm font-medium">{t('Account holder name')}</label><input id="bank-account-name" value={bankAccountName} onChange={(event) => setBankAccountName(event.target.value)} disabled={!canManage} maxLength={120} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100" /></div></div></div>
    <div><label htmlFor="receipt-retention-days" className="mb-1.5 block text-sm font-medium">{t('Payment receipt retention')}</label><select id="receipt-retention-days" value={receiptRetentionDays} onChange={(event) => setReceiptRetentionDays(Number(event.target.value))} disabled={!canManage} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 disabled:bg-slate-100"><option value={0}>{t('Keep indefinitely')}</option><option value={30}>{t('30 days')}</option><option value={90}>{t('90 days (recommended)')}</option><option value={180}>{t('180 days')}</option><option value={365}>{t('365 days')}</option></select><p className="mt-1 text-xs text-slate-400">{t('Only completed or cancelled order receipts are removed. Payment QR images are never deleted.')}</p></div>
    {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    {canManage && <button type="submit" disabled={saving || !storeName.trim() || !storeSlug.trim()} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save settings')}</button>}
  </form></section>
}

function WhatsAppSettings() {
  const { t } = useLanguage()
  const [accounts, setAccounts] = useState<{ id: string; username: string; configured: boolean }[]>([])
  const [accountUserId, setAccountUserId] = useState('')
  const [configured, setConfigured] = useState(false)
  const [accessToken, setAccessToken] = useState('')
  const [phoneNumberId, setPhoneNumberId] = useState('')
  const [recipientNumber, setRecipientNumber] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [languageCode, setLanguageCode] = useState('en')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function loadAccounts() {
    setLoading(true)
    try {
      const result = await getWhatsAppAccounts()
      setAccounts(result.accounts)
      if (!accountUserId && result.accounts[0]) setAccountUserId(result.accounts[0].id)
    } catch {
      setError(t('WhatsApp accounts could not be loaded.'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadAccounts() }, [])

  useEffect(() => {
    if (!accountUserId) return
    let active = true
    setConfigured(false)
    setPhoneNumberId('')
    setRecipientNumber('')
    setTemplateName('')
    setLanguageCode('en')
    setAccessToken('')
    setMessage(null)
    setError(null)
    void getWhatsAppSettings(accountUserId).then((result) => {
      if (!active) return
      setConfigured(result.configured)
      setPhoneNumberId(result.phoneNumberId)
      setRecipientNumber(result.recipientNumber)
      setTemplateName(result.templateName)
      setLanguageCode(result.languageCode)
      setAccounts((current) => current.map((account) => account.id === accountUserId ? { ...account, configured: result.configured } : account))
    }).catch(() => {
      if (active) setError(t('WhatsApp settings could not be loaded.'))
    })
    return () => { active = false }
  }, [accountUserId])

  async function save(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setMessage(null)
    setError(null)
    try {
      await saveWhatsAppSettings({ accountUserId, ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}), phoneNumberId: phoneNumberId.trim(), recipientNumber: recipientNumber.trim(), templateName: templateName.trim(), languageCode: languageCode.trim() })
      setAccessToken('')
      setConfigured(true)
      setMessage(t('WhatsApp settings saved.'))
      await loadAccounts()
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'whatsapp_encryption_not_configured'
        ? t('WhatsApp encryption is not configured on the API.')
        : err instanceof ApiError && err.code === 'access_token_required'
          ? t('Enter the access token to configure WhatsApp for the first time.')
          : t('WhatsApp settings could not be saved.'))
    } finally {
      setSaving(false)
    }
  }

  async function sendTest() {
    setTesting(true)
    setMessage(null)
    setError(null)
    try {
      await testWhatsAppSettings(accountUserId)
      setMessage(t('WhatsApp accepted the test message.'))
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'whatsapp_not_configured'
        ? t('Save WhatsApp settings before sending a test.')
        : err instanceof ApiError && err.code === 'whatsapp_rejected'
          ? t('WhatsApp rejected the test message. Check the token, sender, recipient, and template.')
          : t('Could not connect to WhatsApp. Please try again.'))
    } finally {
      setTesting(false)
    }
  }

  return <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-5">
    <h2 className="font-semibold">{t('WhatsApp API settings')}</h2>
    <p className="mt-1 text-sm text-slate-500">{t('Each dashboard account has its own WhatsApp Cloud API sender, recipient, and approved document template. Only the platform administrator can change them.')}</p>
    {loading ? <p className="mt-5 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{t('Loading WhatsApp accounts...')}</p> : accounts.length === 0 ? <p className="mt-5 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{t('No dashboard accounts available.')}</p> : <form onSubmit={save} className="mt-5 space-y-4">
      <div><label htmlFor="whatsapp-account" className="mb-1.5 block text-sm font-medium">{t('Dashboard account')}</label><select id="whatsapp-account" value={accountUserId} onChange={(event) => setAccountUserId(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5">{accounts.map((account) => <option key={account.id} value={account.id}>{account.username}</option>)}</select></div>
      <div><label htmlFor="whatsapp-access-token" className="mb-1.5 block text-sm font-medium">{t('Access token')}</label><input id="whatsapp-access-token" type="password" autoComplete="new-password" value={accessToken} onChange={(event) => setAccessToken(event.target.value)} placeholder={configured ? t('Saved securely. Leave blank to keep the current token.') : t('Meta system user access token')} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /><p className="mt-1 text-xs text-slate-400">{t('The token is encrypted before it is stored and is never shown again.')}</p></div>
      <div><label htmlFor="whatsapp-phone-id" className="mb-1.5 block text-sm font-medium">{t('Phone number ID')}</label><input id="whatsapp-phone-id" required inputMode="numeric" value={phoneNumberId} onChange={(event) => setPhoneNumberId(event.target.value)} placeholder="123456789012345" className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div>
      <div><label htmlFor="whatsapp-recipient" className="mb-1.5 block text-sm font-medium">{t('Recipient phone number')}</label><input id="whatsapp-recipient" required inputMode="tel" value={recipientNumber} onChange={(event) => setRecipientNumber(event.target.value)} placeholder={t('Country code and number, digits only; for example 60123456789')} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div>
      <div className="grid gap-3 sm:grid-cols-2"><div><label htmlFor="whatsapp-template" className="mb-1.5 block text-sm font-medium">{t('Approved document template name')}</label><input id="whatsapp-template" required value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="order_report_document" className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div><div><label htmlFor="whatsapp-language" className="mb-1.5 block text-sm font-medium">{t('Template language code')}</label><input id="whatsapp-language" list="whatsapp-language-options" required value={languageCode} onChange={(event) => setLanguageCode(event.target.value)} placeholder="en_US" className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /><datalist id="whatsapp-language-options"><option value="en_US" label="English (US)" /><option value="en" label="English" /><option value="ms" label="Malay" /><option value="zh_CN" label="Chinese (China)" /></datalist><p className="mt-1 text-xs text-slate-400">{t('For English (US), use en_US.')}</p></div></div>
      <p className="text-xs text-slate-500">{t('The approved template must have a document header and no variables. Test sends a sample PDF using the same template.')}</p>
      <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{configured ? t('WhatsApp is configured for this dashboard account and its stores.') : t('WhatsApp is not configured yet for this account.')}</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{message}</p>}
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={saving || !phoneNumberId.trim() || !recipientNumber.trim() || !templateName.trim() || !languageCode.trim()} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save WhatsApp settings')}</button>{configured && <button type="button" onClick={() => void sendTest()} disabled={testing} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 disabled:opacity-50">{testing ? t('Sending test...') : t('Send test message')}</button>}</div>
    </form>
    }
    {accountUserId && <KitchenAutoSettings key={accountUserId} accountUserId={accountUserId} />}
    {accountUserId && <OrderListAutoSettings key={accountUserId} accountUserId={accountUserId} />}
  </section>
}

function OrderListAutoSettings({ accountUserId }: { accountUserId: string }) {
  const { t, language } = useLanguage()
  const [mode, setMode] = useState<'off' | 'periods'>('periods')
  const [lunchTime, setLunchTime] = useState('08:05')
  const [dinnerTime, setDinnerTime] = useState('14:05')
  const [effectiveDate, setEffectiveDate] = useState<string | null>(null)
  const [legacySendTimes, setLegacySendTimes] = useState<string[]>([])
  const [deliveries, setDeliveries] = useState<OrderListAutoDelivery[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void getOrderListAutoSchedule(accountUserId).then(({ schedule, legacySendTimes: existingTimes, deliveries: recent }) => {
      if (!active) return
      // Accounts without a saved plan keep the suggested split schedule until
      // the administrator explicitly saves either the times or Off.
      setMode(schedule.lunchTime || schedule.dinnerTime || !schedule.effectiveDate ? 'periods' : 'off')
      setLunchTime(schedule.lunchTime ?? (schedule.effectiveDate ? '' : '08:05'))
      setDinnerTime(schedule.dinnerTime ?? (schedule.effectiveDate ? '' : '14:05'))
      setEffectiveDate(schedule.effectiveDate)
      setLegacySendTimes(existingTimes)
      setDeliveries(recent)
    }).catch(() => { if (active) setError(t('Daily order list schedule could not be loaded.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [accountUserId])

  async function save(event: FormEvent) {
    event.preventDefault()
    setSaving(true); setMessage(null); setError(null)
    try {
      const { schedule } = await saveOrderListAutoSchedule({
        accountUserId,
        lunchTime: mode === 'off' ? null : lunchTime || null,
        dinnerTime: mode === 'off' ? null : dinnerTime || null,
      })
      setEffectiveDate(schedule.effectiveDate)
      setMessage(t('Daily order list schedule saved.'))
    } catch {
      setError(t('Daily order list schedule could not be saved.'))
    } finally { setSaving(false) }
  }

  async function retry(delivery: OrderListAutoDelivery) {
    if (!window.confirm(t('Check whether the order list already arrived before retrying. Retry may send a second copy.'))) return
    setRetryingId(delivery.id); setMessage(null); setError(null)
    try {
      const { delivery: result } = await retryOrderListAutoDelivery(accountUserId, delivery.id)
      setDeliveries((current) => current.map((item) => item.id === result.id ? result : item))
      if (result.status === 'sent') setMessage(t('WhatsApp accepted the order list.'))
      else setError(t('Order list retry failed. Check the WhatsApp configuration and report status.'))
    } catch { setError(t('Order list retry failed. Check the WhatsApp configuration and report status.')) }
    finally { setRetryingId(null) }
  }

  const statusLabel = (delivery: OrderListAutoDelivery) => delivery.status === 'sent' ? t('Accepted by WhatsApp') : delivery.status === 'skipped' ? t('No orders; skipped') : delivery.status === 'sending' ? t('Submitting') : `${t('Failed')}${delivery.errorCategory ? ` (${delivery.errorCategory})` : ''}`
  return <div className="mt-8 border-t border-slate-200 pt-6">
    <h3 className="font-semibold">{t('Automatic daily order list')}</h3>
    <p className="mt-1 text-sm text-slate-500">{t('Send separate lunch and dinner order lists for this account’s stores every day. Times use Malaysia time.')}</p>
    {loading ? <p className="mt-4 text-sm text-slate-500">{t('Loading...')}</p> : <form onSubmit={save} className="mt-4 space-y-4">
      <div><label htmlFor="order-list-auto-mode" className="mb-1.5 block text-sm font-medium">{t('Send schedule')}</label><select id="order-list-auto-mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5"><option value="off">{t('Off')}</option><option value="periods">{t('Separate lunch and dinner reports')}</option></select></div>
      {mode === 'periods' && <div className="grid gap-3 sm:grid-cols-2">
        <div><label htmlFor="order-list-lunch-time" className="mb-1.5 block text-sm font-medium">{t('Lunch order list time')}</label><input id="order-list-lunch-time" type="time" value={lunchTime} onChange={(event) => setLunchTime(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div>
        <div><label htmlFor="order-list-dinner-time" className="mb-1.5 block text-sm font-medium">{t('Dinner order list time')}</label><input id="order-list-dinner-time" type="time" value={dinnerTime} onChange={(event) => setDinnerTime(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div>
      </div>}
      <p className="text-xs text-slate-500">{t('Leave a time empty to turn off that meal’s automatic order list. Both empty turns off the schedule.')}</p>
      {!effectiveDate && <p className="text-xs text-slate-500">{t('Suggested times are inactive until you save this schedule.')}</p>}
      {!effectiveDate && legacySendTimes.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{t('Existing store schedules at {times} continue until you save this account schedule.', { times: legacySendTimes.join(', ') })}</p>}
      {mode === 'periods' && effectiveDate && <p className="text-xs text-slate-500">{t('Schedule starts on {date}.', { date: effectiveDate })}</p>}
      {mode === 'off' && effectiveDate && <p className="text-xs text-slate-500">{t('Automatic order lists turn off on {date}.', { date: effectiveDate })}</p>}
      <p className="text-xs text-slate-500">{t('A saved schedule starts the next Malaysia calendar day. Each meal’s order list is submitted once; no orders means no message.')}</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
      <button type="submit" disabled={saving} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save daily order list schedule')}</button>
    </form>}
    {deliveries.length > 0 && <div className="mt-6"><h4 className="text-sm font-semibold">{t('Recent automatic order lists')}</h4><ul className="mt-2 space-y-1 text-sm text-slate-600">{deliveries.map((delivery) => <li key={delivery.id} className="flex flex-wrap items-center gap-2">{delivery.reportDate} · {delivery.period === 'lunch' ? t('Lunch') : t('Dinner')} · {statusLabel(delivery)}{delivery.status === 'sent' ? ` · ${delivery.orderCount} ${language === 'zh' ? '单' : 'orders'}` : ''}{delivery.status === 'failed' && <button type="button" disabled={retryingId !== null} onClick={() => void retry(delivery)} className="text-xs font-medium text-amber-700 hover:text-amber-900 disabled:opacity-50">{retryingId === delivery.id ? t('Sending...') : t('Retry')}</button>}</li>)}</ul></div>}
  </div>
}

function KitchenAutoSettings({ accountUserId }: { accountUserId: string }) {
  const { t, language } = useLanguage()
  const [mode, setMode] = useState<'off' | 'periods' | 'all'>('off')
  const [lunchTime, setLunchTime] = useState('08:05')
  const [dinnerTime, setDinnerTime] = useState('14:05')
  const [allTime, setAllTime] = useState('14:05')
  const [reportLanguage, setReportLanguage] = useState<'en' | 'zh' | 'ms'>('ms')
  const [effectiveDate, setEffectiveDate] = useState<string | null>(null)
  const [deliveries, setDeliveries] = useState<KitchenAutoDelivery[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void getKitchenAutoSchedule(accountUserId).then(({ schedule, deliveries: recent }) => {
      if (!active) return
      setMode(schedule.mode)
      setLunchTime(schedule.lunchTime ?? '08:05')
      setDinnerTime(schedule.dinnerTime ?? '14:05')
      setAllTime(schedule.allTime ?? '14:05')
      setReportLanguage(schedule.language)
      setEffectiveDate(schedule.effectiveDate)
      setDeliveries(recent)
    }).catch(() => { if (active) setError(t('Kitchen auto-send settings could not be loaded.')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [accountUserId])

  async function save(event: FormEvent) {
    event.preventDefault()
    setSaving(true); setMessage(null); setError(null)
    try {
      const { schedule } = await saveKitchenAutoSchedule({ accountUserId, mode, lunchTime: lunchTime || null, dinnerTime: dinnerTime || null, allTime: allTime || null, language: reportLanguage })
      setEffectiveDate(schedule.effectiveDate)
      setMessage(t('Kitchen auto-send schedule saved.'))
    } catch {
      setError(t('Kitchen auto-send schedule could not be saved.'))
    } finally { setSaving(false) }
  }

  async function retry(delivery: KitchenAutoDelivery) {
    if (!window.confirm(t('Check whether the report already arrived before retrying. Retry may send a second copy.'))) return
    setRetryingId(delivery.id); setMessage(null); setError(null)
    try {
      const { delivery: result } = await retryKitchenAutoDelivery(accountUserId, delivery.id)
      setDeliveries((current) => current.map((item) => item.id === result.id ? result : item))
      if (result.status === 'sent') setMessage(t('WhatsApp accepted the kitchen report.'))
      else setError(t('Kitchen report retry failed. Check the WhatsApp configuration and report status.'))
    } catch { setError(t('Kitchen report retry failed. Check the WhatsApp configuration and report status.')) }
    finally { setRetryingId(null) }
  }

  const periodLabel = (period: string) => period === 'lunch' ? t('Lunch') : period === 'dinner' ? t('Dinner') : t('All day')
  const statusLabel = (delivery: KitchenAutoDelivery) => delivery.status === 'sent' ? t('Accepted by WhatsApp') : delivery.status === 'skipped' ? t('No orders; skipped') : delivery.status === 'sending' ? t('Submitting') : `${t('Failed')}${delivery.errorCategory ? ` (${delivery.errorCategory})` : ''}`
  return <div className="mt-8 border-t border-slate-200 pt-6">
    <h3 className="font-semibold">{t('Automatic kitchen report')}</h3>
    <p className="mt-1 text-sm text-slate-500">{t('One PDF combines all stores owned by this dashboard account. Times use Malaysia time. Manual kitchen sending remains available.')}</p>
    {loading ? <p className="mt-4 text-sm text-slate-500">{t('Loading...')}</p> : <form onSubmit={save} className="mt-4 space-y-4">
      <div><label htmlFor="kitchen-auto-mode" className="mb-1.5 block text-sm font-medium">{t('Send schedule')}</label><select id="kitchen-auto-mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5"><option value="off">{t('Off')}</option><option value="periods">{t('Separate lunch and dinner reports')}</option><option value="all">{t('One all-day report')}</option></select></div>
      {mode === 'periods' && <div className="grid gap-3 sm:grid-cols-2"><div><label htmlFor="kitchen-lunch-time" className="mb-1.5 block text-sm font-medium">{t('Lunch report time')}</label><input id="kitchen-lunch-time" type="time" required value={lunchTime} onChange={(event) => setLunchTime(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div><div><label htmlFor="kitchen-dinner-time" className="mb-1.5 block text-sm font-medium">{t('Dinner report time')}</label><input id="kitchen-dinner-time" type="time" required value={dinnerTime} onChange={(event) => setDinnerTime(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div></div>}
      {mode === 'periods' && <p className="text-xs text-amber-700">{t('Orders without a known period appear only in the all-day report. Review historical orders separately when using two reports.')}</p>}
      {mode === 'all' && <div><label htmlFor="kitchen-all-time" className="mb-1.5 block text-sm font-medium">{t('All-day report time')}</label><input id="kitchen-all-time" type="time" required value={allTime} onChange={(event) => setAllTime(event.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5" /></div>}
      <div><label htmlFor="kitchen-auto-language" className="mb-1.5 block text-sm font-medium">{t('PDF language')}</label><select id="kitchen-auto-language" value={reportLanguage} onChange={(event) => setReportLanguage(event.target.value as typeof reportLanguage)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5"><option value="ms">Bahasa Melayu</option><option value="zh">中文</option><option value="en">English</option></select></div>
      {mode !== 'off' && effectiveDate && <p className="text-xs text-slate-500">{t('Schedule starts on {date}.', { date: effectiveDate })}</p>}
      <p className="text-xs text-slate-500">{t('A saved schedule starts the next Malaysia calendar day. Each scheduled report is submitted once; no orders means no message.')}</p>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
      <button type="submit" disabled={saving} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Saving...') : t('Save kitchen schedule')}</button>
    </form>}
    {deliveries.length > 0 && <div className="mt-6"><h4 className="text-sm font-semibold">{t('Recent automatic kitchen reports')}</h4><ul className="mt-2 space-y-1 text-sm text-slate-600">{deliveries.map((delivery) => <li key={delivery.id} className="flex flex-wrap items-center gap-2">{delivery.reportDate} · {periodLabel(delivery.period)} · {statusLabel(delivery)}{delivery.status === 'sent' ? ` · ${delivery.orderCount} ${language === 'zh' ? '单' : 'orders'}` : ''}{delivery.status === 'failed' && <button type="button" disabled={retryingId !== null} onClick={() => void retry(delivery)} className="text-xs font-medium text-amber-700 hover:text-amber-900 disabled:opacity-50">{retryingId === delivery.id ? t('Sending...') : t('Retry')}</button>}</li>)}</ul></div>}
  </div>
}

function Users({ users, onCreated }: { users: DashboardUser[]; onCreated: () => Promise<void> }) {
  const { t } = useLanguage()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<'admin' | 'staff' | 'viewer'>('staff')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingUsername, setEditingUsername] = useState('')
  const [editingRole, setEditingRole] = useState<DashboardUser['role']>('staff')
  const [editingPassword, setEditingPassword] = useState('')

  async function createUser(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await createDashboardUser({ username: username.trim(), password, role })
      setUsername('')
      setPassword('')
      setRole('staff')
      await onCreated()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'username_taken') setError(t('This username is already in use.'))
      else if (err instanceof ApiError && err.code === 'invalid_input') setError(t('Enter a valid username, password, and role.'))
      else setError(t('Account creation failed.'))
    } finally {
      setSaving(false)
    }
  }

  function startEditing(user: DashboardUser) {
    setEditingId(user.id)
    setEditingUsername(user.username)
    setEditingRole(user.role)
    setEditingPassword('')
    setError(null)
  }

  async function saveUser(user: DashboardUser) {
    setSaving(true)
    setError(null)
    try {
      await updateDashboardUser(user.id, {
        ...(editingUsername.trim() !== user.username ? { username: editingUsername.trim() } : {}),
        role: editingRole,
        ...(editingPassword ? { password: editingPassword } : {}),
      })
      setEditingId(null)
      setEditingPassword('')
      await onCreated()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'username_taken') setError(t('This username is already in use.'))
      else if (err instanceof ApiError && err.code === 'invalid_input') setError(t('Enter a valid username, role, and password.'))
      else setError(t('Account update failed.'))
    } finally {
      setSaving(false)
    }
  }

  return <div className="space-y-6">
    <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="font-semibold">{t('User management')}</h2>
      <p className="mt-1 text-sm text-slate-500">{t('Only the platform administrator can add dashboard accounts.')}</p>
      <p className="mt-1 text-sm text-slate-500">{t('Each account starts with its own empty data space.')}</p>
      <form onSubmit={createUser} className="mt-5 space-y-4">
        <label className="block text-sm font-medium">{t('Username')}<input required autoComplete="username" minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,31}" value={username} onChange={(event) => setUsername(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2.5 font-normal" /><span className="mt-1 block text-xs font-normal text-slate-400">{t('Use 3–32 letters, numbers, underscores, or hyphens; it must start with a letter or number.')}</span></label>
        <label className="block text-sm font-medium">{t('Password')}<input required minLength={8} type="password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2.5 font-normal" /><span className="mt-1 block text-xs font-normal text-slate-400">{t('At least 8 characters.')}</span></label>
        <label className="block text-sm font-medium">{t('Account role')}<select value={role} onChange={(event) => setRole(event.target.value as typeof role)} className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2.5 font-normal"><option value="admin">{t('Admin')}</option><option value="staff">{t('Staff')}</option><option value="viewer">{t('Viewer')}</option></select></label>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <button type="submit" disabled={saving || !username.trim() || password.length < 8} className="rounded-lg bg-slate-950 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">{saving ? t('Creating...') : t('Add account')}</button>
      </form>
    </section>
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-4"><h3 className="font-semibold">{t('Organization accounts')}</h3></div>
      <div className="divide-y divide-slate-100">{users.map((user) => editingId === user.id ? <div key={user.id} className="space-y-3 bg-slate-50 px-4 py-3"><div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-medium text-slate-600">{t('Username')}<input required autoComplete="off" minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,31}" value={editingUsername} onChange={(event) => setEditingUsername(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" /></label><label className="text-xs font-medium text-slate-600">{t('Account role')}<select disabled={user.role === 'owner'} value={editingRole} onChange={(event) => setEditingRole(event.target.value as typeof editingRole)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100"><option value="admin">{t('Admin')}</option><option value="staff">{t('Staff')}</option><option value="viewer">{t('Viewer')}</option></select></label><label className="text-xs font-medium text-slate-600">{t('New password (optional)')}<input type="password" value={editingPassword} onChange={(event) => setEditingPassword(event.target.value)} minLength={8} placeholder={t('Leave blank to keep current')} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" /></label></div>{error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}<div className="flex flex-wrap gap-2"><button type="button" disabled={saving || !editingUsername.trim() || (editingPassword.length > 0 && editingPassword.length < 8)} onClick={() => void saveUser(user)} className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{t('Save changes')}</button><button type="button" disabled={saving} onClick={() => setEditingId(null)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700">{t('Cancel')}</button></div></div> : <div key={user.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><div className="min-w-0"><p className="break-all text-sm font-medium">{user.tenantName ?? user.username}</p><p className="break-all text-xs text-slate-500">{user.username}</p>{user.isCurrentUser && <span className="ml-2 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-700">{t('Your account')}</span>}</div><div className="flex items-center gap-2"><span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">{t(user.role === 'owner' ? 'Store owner' : user.role[0].toUpperCase() + user.role.slice(1))}</span>{!user.isCurrentUser && <button type="button" onClick={() => startEditing(user)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">{t('Edit')}</button>}</div></div>)}</div>
    </section>
  </div>
}
