import type { ProductKitchenCategory, AddonKitchenCategory, KitchenFilters, KitchenReport, KitchenReportLanguage } from '../../../../shared/kitchen'

export interface StoreInfo {
  name: string
  slug: string
  businessInfo: Record<string, unknown> | null
}

export interface Category {
  id: string
  name: string
  sortOrder: number
}

export interface Product {
  id: string
  categoryId: string | null
  name: string
  imageUrl: string | null
  priceSen: number
}

export interface CreateOrderResponse {
  orderId: string
  orderNumber: string
  totalSen: number
  status: string
}

export interface Organization {
  tenantId: string
  slug: string
  name: string
  role: 'owner' | 'admin' | 'staff' | 'viewer'
}

export interface DashboardUser {
  id: string
  username: string
  role: 'owner' | 'admin' | 'staff' | 'viewer'
  tenantId?: string
  tenantName?: string
  tenantSlug?: string
  isCurrentUser?: boolean
}

export interface DashboardSummary {
  period: DashboardAnalyticsPeriod
  orderCount: number
  totalSen: number
  averageOrderValueSen: number
  trend: { label: string; orderCount: number; totalSen: number }[]
  topProducts: { name: string; quantity: number; totalSen: number }[]
}

export type DashboardAnalyticsPeriod = 'today' | 'week' | 'month'
export type DashboardOrderDateBasis = 'service' | 'order'
export type DashboardOrderDateScope = 'today' | 'all' | 'range'
export type DashboardOrderListMealPeriod = 'all' | 'lunch' | 'dinner'

export interface CloudflareStorageUsage {
  checkedAt: string
  period: { start: string; end: string; source: 'billing' | 'calendar' }
  plans: { workers: string; r2: string; billingRead: boolean }
  r2: { status: 'ok'; bytes: number; objects: number; buckets: number; measuredAt: string; classA: number; classB: number; freeGbMonth: number; freeClassA: number; freeClassB: number; rateUsdPerGbMonth: number; monthlyStorageEstimateUsd: number } | { status: 'error' }
  d1: { status: 'ok'; bytes: number; databases: number; rowsRead: number; rowsWritten: number; databaseLimit: number; rowsReadLimit: number; rowsWrittenLimit: number; storageLimitBytes: number; storageChargeUsd: 0; freeBytes: number; remainingBytes: number; overBytes: number } | { status: 'error' }
  workers: { status: 'ok'; requests: number; cpuTimeMs: number; requestLimit: number; cpuTimeLimitMs: number } | { status: 'error' }
}

export function getCloudflareStorageUsage() {
  return request<CloudflareStorageUsage>('/dashboard/cloudflare-storage')
}

export interface DashboardOrder {
  id: string
  orderNumber: string
  status: string
  totalSen: number
  createdAt: string
  serviceSlots: Array<{ date: string; period: 'lunch' | 'dinner' | null }>
  customerName: string
  customerPhone: string
  regionName: string | null
  branchName: string | null
  hasPaymentReceipt: boolean
  paymentReceiptContentType: string | null
  paymentReceiptCleanupStatus: 'active' | 'deleted'
  paymentReceiptDeletedAt: string | null
  notificationStatus: string | null
  notificationError: string | null
}

export interface DashboardProduct {
  kitchenCategory: ProductKitchenCategory | null
  id: string
  categoryId: string | null
  categoryName: string | null
  name: string
  imageUrl: string | null
  priceSen: number
  isPublic: boolean
  isAvailable: boolean
  serviceDate: string | null
  servicePeriod: 'lunch' | 'dinner' | null
  orderCutoffAt: string | null
  weeklyDay: number | null
  weeklyCutoffTime: string | null
  rulePrices: { pricingRuleId: string; priceSen: number }[]
  addonConfig: DashboardAddonConfig | null
}

export interface DashboardAddonOption {
  kitchenCategory?: AddonKitchenCategory | null
  id: string
  name: string
  priceSen: number
  isAvailable: boolean
  maxQuantity?: number
}

export interface DashboardAddonGroup {
  id: string
  name: string
  required: boolean
  minSelections: number
  maxSelections: number
  options: DashboardAddonOption[]
}

export interface DashboardAddonConfig {
  groups: DashboardAddonGroup[]
}

export interface DashboardPricingRule {
  id: string
  name: string
  deliveryFeeSen: number
  isActive: boolean
  sortOrder: number
}

export interface DashboardCategory {
  id: string
  name: string
  sortOrder: number
}

export interface DashboardBranch {
  id: string
  regionId: string
  name: string
  slug: string | null
  address: string | null
  isDefault: boolean
  hasPaymentQr: boolean
  pricingRuleId?: string | null
  deliveryPeriod?: 'lunch' | 'dinner' | null
  availableMealPeriods?: ('lunch' | 'dinner')[]
}

export interface DashboardRegion {
  id: string
  tenantId: string
  name: string
  slug: string
  isDefault: boolean
  hasPaymentQr: boolean
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    throw new ApiError(res.status, (body as { error?: string } | null)?.error ?? 'unknown_error')
  }
  return body as T
}

export function getStore(slug: string) {
  return request<StoreInfo>(`/public/${slug}`)
}

export function getCategories(slug: string) {
  return request<{ categories: Category[] }>(`/public/${slug}/categories`)
}

export function getProducts(slug: string) {
  return request<{ products: Product[] }>(`/public/${slug}/products`)
}

export interface SubmitOrderInput {
  idempotencyKey: string
  customer: { name: string; phone: string }
  items: { productId: string; quantity: number }[]
}

export function submitOrder(slug: string, input: SubmitOrderInput) {
  return request<CreateOrderResponse>(`/public/${slug}/orders`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function login(username: string, password: string) {
  return request<{ userId: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

export function logout() {
  return request<{ ok: true }>('/auth/logout', { method: 'POST' })
}

export function getOrganizations() {
  return request<{ organizations: Organization[]; activeTenantId: string | null; isPlatformAdmin: boolean }>('/me/organizations')
}

export interface WhatsAppAccount {
  id: string
  username: string
  configured: boolean
}

export function getWhatsAppAccounts() {
  return request<{ accounts: WhatsAppAccount[] }>('/dashboard/whatsapp-accounts')
}

export function getWhatsAppSettings(accountUserId: string) {
  return request<{ configured: boolean; phoneNumberId: string; recipientNumber: string; templateName: string; languageCode: string }>(`/dashboard/whatsapp-settings?accountUserId=${encodeURIComponent(accountUserId)}`)
}

export function saveWhatsAppSettings(input: { accountUserId: string; accessToken?: string; phoneNumberId: string; recipientNumber: string; templateName: string; languageCode: string }) {
  return request<{ configured: boolean; phoneNumberId: string; recipientNumber: string; templateName: string; languageCode: string }>('/dashboard/whatsapp-settings', { method: 'PUT', body: JSON.stringify(input) })
}

export function testWhatsAppSettings(accountUserId: string) {
  return request<{ sent: true }>('/dashboard/whatsapp-settings/test', { method: 'POST', body: JSON.stringify({ accountUserId }) })
}

export interface KitchenAutoSchedule {
  mode: 'off' | 'periods' | 'all'
  lunchTime: string | null
  dinnerTime: string | null
  allTime: string | null
  language: 'en' | 'zh' | 'ms'
  effectiveDate: string | null
}

export interface KitchenAutoDelivery {
  id: string
  reportDate: string
  period: 'lunch' | 'dinner' | 'all'
  status: 'sending' | 'sent' | 'failed' | 'skipped'
  errorCategory: string | null
  orderCount: number
}

export function getKitchenAutoSchedule(accountUserId: string) {
  return request<{ schedule: KitchenAutoSchedule; deliveries: KitchenAutoDelivery[] }>(`/dashboard/whatsapp-kitchen-schedule?accountUserId=${encodeURIComponent(accountUserId)}`)
}

export function saveKitchenAutoSchedule(input: Omit<KitchenAutoSchedule, 'effectiveDate'> & { accountUserId: string }) {
  return request<{ schedule: KitchenAutoSchedule }>('/dashboard/whatsapp-kitchen-schedule', { method: 'PUT', body: JSON.stringify(input) })
}

export function retryKitchenAutoDelivery(accountUserId: string, deliveryId: string) {
  return request<{ delivery: KitchenAutoDelivery }>(`/dashboard/whatsapp-kitchen-deliveries/${encodeURIComponent(deliveryId)}/retry`, { method: 'POST', body: JSON.stringify({ accountUserId }) })
}

export interface OrderListAutoSchedule {
  lunchTime: string | null
  dinnerTime: string | null
  effectiveDate: string | null
}

export interface OrderListAutoDelivery {
  id: string
  reportDate: string
  period: 'lunch' | 'dinner'
  status: 'sending' | 'sent' | 'failed' | 'skipped'
  errorCategory: string | null
  orderCount: number
}

export function getOrderListAutoSchedule(accountUserId: string) {
  return request<{ schedule: OrderListAutoSchedule; legacySendTimes: string[]; deliveries: OrderListAutoDelivery[] }>(`/dashboard/whatsapp-order-list-schedule?accountUserId=${encodeURIComponent(accountUserId)}`)
}

export function saveOrderListAutoSchedule(input: { accountUserId: string; lunchTime: string | null; dinnerTime: string | null }) {
  return request<{ schedule: OrderListAutoSchedule }>('/dashboard/whatsapp-order-list-schedule', { method: 'PUT', body: JSON.stringify(input) })
}

export function retryOrderListAutoDelivery(accountUserId: string, deliveryId: string) {
  return request<{ delivery: OrderListAutoDelivery }>(`/dashboard/whatsapp-order-list-deliveries/${encodeURIComponent(deliveryId)}/retry`, { method: 'POST', body: JSON.stringify({ accountUserId }) })
}

export function getDashboardUsers() {
  return request<{ users: DashboardUser[] }>('/dashboard/users')
}

export function createDashboardUser(input: { username: string; password: string; role: 'admin' | 'staff' | 'viewer' }) {
  return request<{ user: DashboardUser; membership: { id: string; tenantId: string; role: DashboardUser['role'] } }>('/dashboard/users', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateDashboardUser(userId: string, input: { username?: string; role?: DashboardUser['role']; password?: string }) {
  return request<{ user: DashboardUser; updated: { username: boolean; role: boolean; password: boolean } }>(`/dashboard/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function switchOrganization(tenantId: string) {
  return request<{ tenantId: string; role: Organization['role'] }>('/auth/switch-organization', {
    method: 'POST',
    body: JSON.stringify({ tenantId }),
  })
}

function branchSuffix(branchId?: string | null) {
  return branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''
}

export function getDashboardRegions() {
  return request<{ regions: DashboardRegion[] }>('/dashboard/regions')
}

export function createDashboardRegion(input: { name: string; slug: string }) {
  return request<{ region: DashboardRegion }>('/dashboard/regions', { method: 'POST', body: JSON.stringify(input) })
}

export function renameDashboardRegion(regionId: string, name: string) {
  return request<{ regionId: string; name: string }>(`/dashboard/regions/${encodeURIComponent(regionId)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
}

export function deleteDashboardRegion(regionId: string) {
  return request<{ deleted: true; regionId: string }>(`/dashboard/regions/${encodeURIComponent(regionId)}`, { method: 'DELETE' })
}

export function getDashboardBranches(regionId?: string | null) {
  return request<{ branches: DashboardBranch[] }>(`/dashboard/branches${regionId ? `?regionId=${encodeURIComponent(regionId)}` : ''}`)
}

export function getDashboardPricingRules() {
  return request<{ pricingRules: DashboardPricingRule[] }>('/dashboard/pricing-rules')
}

export function createDashboardPricingRule(input: { name: string; deliveryFeeSen?: number; isActive?: boolean; sortOrder?: number }) {
  return request<{ pricingRule: DashboardPricingRule }>('/dashboard/pricing-rules', { method: 'POST', body: JSON.stringify(input) })
}

export function updateDashboardPricingRule(pricingRuleId: string, input: Partial<{ name: string; deliveryFeeSen: number; isActive: boolean; sortOrder: number }>) {
  return request<{ pricingRuleId: string }>(`/dashboard/pricing-rules/${pricingRuleId}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export function deleteDashboardPricingRule(pricingRuleId: string) {
  return request<{ deleted: true }>(`/dashboard/pricing-rules/${pricingRuleId}`, { method: 'DELETE' })
}

export function assignDashboardBranchPricingRule(branchId: string, pricingRuleId: string | null) {
  return request<{ branchId: string; pricingRuleId: string | null }>(`/dashboard/branches/${branchId}/pricing-rule`, {
    method: 'PATCH', body: JSON.stringify({ pricingRuleId }),
  })
}

export function updateDashboardBranchMealPeriods(branchId: string, availableMealPeriods: ('lunch' | 'dinner')[]) {
  return request<{ branchId: string; availableMealPeriods: ('lunch' | 'dinner')[] }>(`/dashboard/branches/${encodeURIComponent(branchId)}/meal-periods`, { method: 'PATCH', body: JSON.stringify({ availableMealPeriods }) })
}

export function createDashboardBranch(input: { regionId: string; name: string; slug?: string; address?: string | null; deliveryPeriod?: 'lunch' | 'dinner' | null; syncDefault: boolean; makeDefault: boolean }) {
  return request<{ branch: DashboardBranch; syncedDefault: boolean }>('/dashboard/branches', { method: 'POST', body: JSON.stringify(input) })
}

export function renameDashboardBranch(branchId: string, name: string) {
  return request<{ branchId: string; name: string }>(`/dashboard/branches/${encodeURIComponent(branchId)}`, { method: 'PATCH', body: JSON.stringify({ name }) })
}

export function deleteDashboardBranch(branchId: string) {
  return request<{ deleted: true; branchId: string }>(`/dashboard/branches/${encodeURIComponent(branchId)}`, { method: 'DELETE' })
}

export function makeDashboardBranchDefault(branchId: string) {
  return request<{ branchId: string; isDefault: boolean }>(`/dashboard/branches/${branchId}/default`, { method: 'POST' })
}

export async function uploadDashboardPaymentQr(regionId: string, file: File) {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch(`/api/dashboard/regions/${encodeURIComponent(regionId)}/payment-qr`, { method: 'POST', credentials: 'include', body: form })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string } | null)?.error ?? 'unknown_error')
  return body as { regionId: string; paymentQrUrl: string }
}

export function deleteDashboardPaymentQr(regionId: string) {
  return request<{ regionId: string; paymentQrUrl: null }>(`/dashboard/regions/${encodeURIComponent(regionId)}/payment-qr`, { method: 'DELETE' })
}

export function getDashboardSummary(branchId?: string | null, period: DashboardAnalyticsPeriod = 'month', regionId?: string | null) {
  const query = new URLSearchParams({ period })
  if (branchId) query.set('branchId', branchId)
  if (regionId) query.set('regionId', regionId)
  return request<DashboardSummary>(`/dashboard/summary?${query.toString()}`)
}

export function getDashboardOrders(params: {
  status?: string
  limit?: number
  offset?: number
  branchId?: string | null
  regionId?: string | null
  dateBasis?: DashboardOrderDateBasis
  dateScope?: DashboardOrderDateScope
  fromDate?: string
  toDate?: string
} = {}) {
  const query = new URLSearchParams()
  if (params.status) query.set('status', params.status)
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  if (params.offset !== undefined) query.set('offset', String(params.offset))
  if (params.branchId) query.set('branchId', params.branchId)
  if (params.regionId) query.set('regionId', params.regionId)
  if (params.dateBasis) query.set('dateBasis', params.dateBasis)
  if (params.dateScope) query.set('dateScope', params.dateScope)
  if (params.fromDate) query.set('fromDate', params.fromDate)
  if (params.toDate) query.set('toDate', params.toDate)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return request<{ orders: DashboardOrder[]; pagination: { limit: number; offset: number; total: number } }>(
    `/dashboard/orders${suffix}`,
  )
}

export function sendDashboardOrderListNow(regionId?: string | null) {
  const suffix = regionId ? `?regionId=${encodeURIComponent(regionId)}` : ''
  return request<{ sent: true; orderCount: number }>(`/dashboard/orders/order-list/send-now${suffix}`, { method: 'POST' })
}

export function getDashboardOrderListDownloadUrl(regionId?: string | null, period: DashboardOrderListMealPeriod = 'all') {
  const query = new URLSearchParams()
  if (regionId) query.set('regionId', regionId)
  if (period !== 'all') query.set('period', period)
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return `/api/dashboard/orders/order-list/pdf${suffix}`
}

export function getDashboardPaymentReceipt(orderId: string, branchId?: string | null) {
  return `/api/dashboard/orders/${orderId}/payment-receipt${branchId ? `?branchId=${encodeURIComponent(branchId)}` : ''}`
}

export function getDashboardPaymentReceiptDownload(orderId: string, branchId?: string | null) {
  const params = new URLSearchParams({ download: '1' })
  if (branchId) params.set('branchId', branchId)
  return `/api/dashboard/orders/${orderId}/payment-receipt?${params.toString()}`
}

export function updateOrderStatus(orderId: string, status: string, branchId?: string | null) {
  return request<{ orderId: string; status: string }>(`/dashboard/orders/${orderId}/status${branchSuffix(branchId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })
}

export function deleteDashboardOrder(orderId: string, regionId?: string | null) {
  const suffix = regionId ? `?regionId=${encodeURIComponent(regionId)}` : ''
  return request<{ orderId: string; deleted: true }>(`/dashboard/orders/${orderId}${suffix}`, {
    method: 'DELETE',
  })
}

export function retryNotification(orderId: string, branchId?: string | null) {
  return request<{ orderId: string; status: string }>(`/dashboard/orders/${orderId}/notification/retry${branchSuffix(branchId)}`, {
    method: 'POST',
  })
}

function catalogSuffix(regionId?: string | null, branchId?: string | null) {
  return regionId ? `?regionId=${encodeURIComponent(regionId)}` : branchSuffix(branchId)
}

export function getDashboardProducts(regionId?: string | null, branchId?: string | null) {
  return request<{ products: DashboardProduct[] }>(`/dashboard/products${catalogSuffix(regionId, branchId)}`)
}

export function getDashboardCategories(regionId?: string | null, branchId?: string | null) {
  return request<{ categories: DashboardCategory[] }>(`/dashboard/categories${catalogSuffix(regionId, branchId)}`)
}

export function createDashboardCategory(input: { name: string; sortOrder?: number; regionId?: string | null; branchId?: string | null }) {
  const suffix = catalogSuffix(input.regionId, input.branchId)
  const { branchId: _branchId, regionId: _regionId, ...body } = input
  return request<{ category: DashboardCategory }>(`/dashboard/categories${suffix}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function deleteDashboardCategory(categoryId: string, regionId?: string | null, branchId?: string | null) {
  return request<{ deleted: true }>(`/dashboard/categories/${categoryId}${catalogSuffix(regionId, branchId)}`, {
    method: 'DELETE',
  })
}

export function createDashboardProduct(input: {
  kitchenCategory?: ProductKitchenCategory | null
  name: string
  imageUrl?: string | null
  priceSen: number
  categoryId: string | null
  isPublic: boolean
  isAvailable: boolean
  kind?: 'add_on' | 'scheduled_meal' | 'recurring_meal'
  serviceDate?: string
  servicePeriod?: 'lunch' | 'dinner'
  cutoffMalaysiaTime?: string
  weeklyDay?: number
  weeklyCutoffTime?: string
  rulePrices?: { pricingRuleId: string; priceSen: number }[]
  addonConfig?: DashboardAddonConfig | null
  branchId?: string | null
  regionId?: string | null
}) {
  const suffix = catalogSuffix(input.regionId, input.branchId)
  const { branchId: _branchId, regionId: _regionId, ...body } = input
  return request<{ product: DashboardProduct }>(`/dashboard/products${suffix}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function updateDashboardProduct(productId: string, input: Partial<{
  kitchenCategory: ProductKitchenCategory | null
  name: string
  imageUrl: string | null
  priceSen: number
  categoryId: string | null
  isPublic: boolean
  isAvailable: boolean
  kind: 'add_on' | 'scheduled_meal' | 'recurring_meal'
  serviceDate: string
  servicePeriod: 'lunch' | 'dinner'
  cutoffMalaysiaTime: string
  weeklyDay: number
  weeklyCutoffTime: string
  rulePrices: { pricingRuleId: string; priceSen: number }[]
  addonConfig: DashboardAddonConfig | null
}>, regionId?: string | null, branchId?: string | null) {
  return request<{ productId: string }>(`/dashboard/products/${productId}${catalogSuffix(regionId, branchId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

export function deleteDashboardProduct(productId: string, regionId?: string | null, branchId?: string | null) {
  return request<{ deleted: true }>(`/dashboard/products/${productId}${catalogSuffix(regionId, branchId)}`, {
    method: 'DELETE',
  })
}

export interface DashboardSettings {
  tenant: { id: string; name: string; slug: string }
  settings: { businessInfo: Record<string, unknown> | null; orderListSendTime: string | null; receiptRetentionDays: number }
}

export function getDashboardSettings() {
  return request<DashboardSettings>('/dashboard/settings')
}

export function updateDashboardSettings(input: {
  name?: string
  slug?: string
  businessInfo?: Record<string, unknown> | null
  orderListSendTime?: string | null
  receiptRetentionDays?: number
}) {
  return request<{ settings: typeof input }>('/dashboard/settings', {
    method: 'PATCH',
    body: JSON.stringify(input),
  })
}

/** priceSen is an integer count of sen (1/100 of a Ringgit). Never use floats for money. */
export function formatSen(priceSen: number): string {
  return `RM ${(priceSen / 100).toFixed(2)}`
}

function kitchenQuery(filters: KitchenFilters) {
  const query = new URLSearchParams({ date: filters.date, period: filters.period })
  if (filters.regionId) query.set('regionId', filters.regionId)
  if (filters.branchId) query.set('branchId', filters.branchId)
  return query
}

export function getKitchenSummary(filters: KitchenFilters, signal?: AbortSignal) {
  return request<KitchenReport>(`/dashboard/kitchen-summary?${kitchenQuery(filters)}`, { signal })
}

export async function downloadKitchenSummary(report: KitchenReport, language: KitchenReportLanguage) {
  const query = kitchenQuery(report.filters)
  query.set('revision', report.revision)
  query.set('language', language)
  const response = await fetch(`/api/dashboard/kitchen-summary/pdf?${query}`, { credentials: 'include' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new ApiError(response.status, body?.error ?? 'unknown_error')
  }
  return response.blob()
}

export function sendKitchenSummary(report: KitchenReport, language: KitchenReportLanguage) {
  return request<{ sent: true; orderCount: number; revision: string }>(`/dashboard/kitchen-summary/send?${kitchenQuery(report.filters)}`, {
    method: 'POST', body: JSON.stringify({ revision: report.revision, language }),
  })
}
