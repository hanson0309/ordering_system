import type { Env } from '../types'

const GB = 1_000_000_000
const R2_FREE_GB_MONTH = 10
// Existing R2 Standard subscriptions retain $0.015/GB-month until 2027-03-15.
const R2_PRICE_CHANGE_AT = Date.parse('2027-03-15T00:00:00Z')

export function r2StandardStorageRate(at = new Date()): number {
  return at.getTime() < R2_PRICE_CHANGE_AT ? 0.015 : 0.0185
}

export interface StorageUsage {
  checkedAt: string
  period: { start: string; end: string; source: 'billing' | 'calendar' }
  plans: { workers: string; r2: string; billingRead: boolean }
  r2: { status: 'ok'; bytes: number; objects: number; buckets: number; measuredAt: string; classA: number; classB: number; freeGbMonth: number; freeClassA: number; freeClassB: number; rateUsdPerGbMonth: number; monthlyStorageEstimateUsd: number } | { status: 'error' }
  d1: { status: 'ok'; bytes: number; databases: number; rowsRead: number; rowsWritten: number; databaseLimit: number; rowsReadLimit: number; rowsWrittenLimit: number; storageLimitBytes: number; storageChargeUsd: 0; freeBytes: number; remainingBytes: number; overBytes: number } | { status: 'error' }
  // requestLimit/cpuTimeLimitMs remain in the response for older cached dashboards.
  // The current dashboard intentionally does not display these unverified limits.
  workers: { status: 'ok'; requests: number; cpuTimeMs: number; requestLimit: number; cpuTimeLimitMs: number } | { status: 'error' }
}

function validSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid_storage_size')
  return value
}

export function estimateR2MonthlyStorageUsd(bytes: number, at = new Date()): number {
  // Project the snapshot across a full month, then round up billable GB-months.
  return Math.ceil(Math.max(0, bytes / GB - R2_FREE_GB_MONTH)) * r2StandardStorageRate(at)
}

type GraphqlStorageRow = {
  max?: { payloadSize?: number; metadataSize?: number; objectCount?: number }
  dimensions?: { bucketName?: string; datetime?: string }
}

type GraphqlOperationRow = { dimensions?: { actionType?: string; datetime?: string; bucketName?: string }; sum?: { requests?: number } }

type GraphqlD1Row = { sum?: { rowsRead?: number; rowsWritten?: number } }

type GraphqlWorkersRow = { count?: number; sum?: { cpuTimeUs?: number } }

export function summarizeR2Storage(rows: GraphqlStorageRow[]) {
  const newestByBucket = new Map<string, GraphqlStorageRow>()
  for (const row of rows) {
    const bucket = row.dimensions?.bucketName
    const date = row.dimensions?.datetime
    if (!bucket || !date || !Number.isFinite(Date.parse(date))) throw new Error('invalid_r2_metrics')
    const prior = newestByBucket.get(bucket)
    if (!prior || date > (prior.dimensions?.datetime ?? '')) newestByBucket.set(bucket, row)
  }
  let bytes = 0
  let objects = 0
  let measuredAt = ''
  for (const row of newestByBucket.values()) {
    bytes += validSize(row.max?.payloadSize) + validSize(row.max?.metadataSize)
    objects += validSize(row.max?.objectCount)
    measuredAt = measuredAt > row.dimensions!.datetime! ? measuredAt : row.dimensions!.datetime!
  }
  return { bytes, objects, buckets: newestByBucket.size, measuredAt }
}

function classifyR2Operation(actionType: string): 'classA' | 'classB' {
  const classB = new Set(['GetObject', 'HeadObject', 'GetBucket', 'HeadBucket'])
  return classB.has(actionType) ? 'classB' : 'classA'
}

async function readR2(accountId: string, token: string, start: string, end: string): Promise<StorageUsage['r2']> {
  const now = Date.now()
  const body = {
      query: `query Storage($accountTag: string!, $startDate: Time, $endDate: Time) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        r2StorageAdaptiveGroups(limit: 10000,
          filter: { datetime_geq: $startDate, datetime_leq: $endDate },
          orderBy: [datetime_DESC]) {
          max { payloadSize metadataSize objectCount }
          dimensions { bucketName datetime }
        }
      } }
    }`,
    variables: {
      accountTag: accountId,
      startDate: new Date(now - 3 * 86400000).toISOString(),
      endDate: new Date(now).toISOString(),
    },
  }
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { errors?: { code?: number; message?: string }[] } | null
    console.error('Cloudflare R2 HTTP error', response.status, body?.errors?.map(({ code, message }) => ({ code, message })))
    throw new Error(`r2_metrics_http_${response.status}`)
  }
  const data = await response.json() as {
    errors?: unknown[]
    data?: { viewer?: { accounts?: { r2StorageAdaptiveGroups?: GraphqlStorageRow[] }[] } }
  }
  if (data.errors?.length) {
    console.error('Cloudflare R2 GraphQL errors', JSON.stringify(data.errors))
    throw new Error('r2_metrics_graphql_error')
  }
  const accounts = data.data?.viewer?.accounts
  const storageRows = accounts?.[0]?.r2StorageAdaptiveGroups
  if (!accounts || accounts.length !== 1 || !Array.isArray(storageRows) || storageRows.length >= 10000) throw new Error('r2_metrics_incomplete')
  const usage = summarizeR2Storage(storageRows)
  if (!usage.measuredAt) throw new Error('r2_metrics_missing')
  const operations = await readGraphql(token, `query Operations($accountTag: string!, $startDate: Time!, $endDate: Time!) {
    viewer { accounts(filter: { accountTag: $accountTag }) {
      r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_lt: $endDate }) {
        dimensions { actionType datetime } sum { requests }
      }
    } }
  }`, { accountTag: accountId, startDate: start, endDate: end }) as { viewer?: { accounts?: { r2OperationsAdaptiveGroups?: GraphqlOperationRow[] }[] } }
  const operationRows = operations.viewer?.accounts?.[0]?.r2OperationsAdaptiveGroups
  if (!Array.isArray(operationRows) || operationRows.length >= 10000) throw new Error('r2_operations_incomplete')
  let classA = 0
  let classB = 0
  for (const row of operationRows) {
    const requests = validSize(row.sum?.requests)
    if (classifyR2Operation(row.dimensions?.actionType ?? '') === 'classB') classB += requests
    else classA += requests
  }
  return { status: 'ok', ...usage, classA, classB, freeGbMonth: R2_FREE_GB_MONTH, freeClassA: 1_000_000, freeClassB: 10_000_000, rateUsdPerGbMonth: r2StandardStorageRate(), monthlyStorageEstimateUsd: estimateR2MonthlyStorageUsd(usage.bytes) }
}

async function readGraphql(token: string, query: string, variables: Record<string, string>): Promise<unknown> {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }),
  })
  if (!response.ok) throw new Error(`cloudflare_graphql_http_${response.status}`)
  const data = await response.json() as { errors?: unknown[]; data?: unknown }
  if (data.errors?.length || !data.data) throw new Error('cloudflare_graphql_error')
  return data.data
}

async function readD1(accountId: string, token: string, start: string, end: string): Promise<StorageUsage['d1']> {
  let bytes = 0
  let databases = 0
  for (let page = 1; page <= 100; page++) {
    const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`)
    url.searchParams.set('page', String(page))
    url.searchParams.set('per_page', '100')
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { errors?: { code?: number; message?: string }[] } | null
      console.error('Cloudflare D1 HTTP error', response.status, body?.errors?.map(({ code, message }) => ({ code, message })))
      throw new Error(`d1_metrics_http_${response.status}`)
    }
    const data = await response.json() as {
      success?: boolean
      result?: { file_size?: number }[]
      result_info?: { total_count?: number }
    }
    if (!data.success || !Array.isArray(data.result) || typeof data.result_info?.total_count !== 'number') throw new Error('d1_metrics_invalid')
    for (const database of data.result) bytes += validSize(database.file_size)
    databases += data.result.length
    if (databases >= data.result_info.total_count) {
      const metrics = await readGraphql(token, `query D1($accountTag: string!, $startDate: Time!, $endDate: Time!) {
        viewer { accounts(filter: { accountTag: $accountTag }) {
          d1QueriesAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_lt: $endDate }) { sum { rowsRead rowsWritten } }
        } }
      }`, { accountTag: accountId, startDate: start, endDate: end }) as { viewer?: { accounts?: { d1QueriesAdaptiveGroups?: GraphqlD1Row[] }[] } }
      const rows = metrics.viewer?.accounts?.[0]?.d1QueriesAdaptiveGroups
      if (!Array.isArray(rows) || rows.length >= 10000) throw new Error('d1_metrics_incomplete')
      let rowsRead = 0
      let rowsWritten = 0
      for (const row of rows) { rowsRead += validSize(row.sum?.rowsRead); rowsWritten += validSize(row.sum?.rowsWritten) }
      const storageLimitBytes = 5 * GB
      return { status: 'ok', bytes, databases, rowsRead, rowsWritten, databaseLimit: 50_000, rowsReadLimit: 25_000_000_000, rowsWrittenLimit: 50_000_000, storageLimitBytes, storageChargeUsd: 0, freeBytes: storageLimitBytes, remainingBytes: Math.max(0, storageLimitBytes - bytes), overBytes: Math.max(0, bytes - storageLimitBytes) }
    }
    if (data.result.length === 0) throw new Error('d1_metrics_incomplete')
  }
  throw new Error('d1_metrics_incomplete')
}

async function readWorkers(accountId: string, token: string, start: string, end: string): Promise<StorageUsage['workers']> {
  const metrics = await readGraphql(token, `query Workers($accountTag: string!, $startDate: Time!, $endDate: Time!) {
    viewer { accounts(filter: { accountTag: $accountTag }) {
      workersOverviewRequestsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_lt: $endDate }) { count sum { cpuTimeUs } }
    } }
  }`, { accountTag: accountId, startDate: start, endDate: end }) as { viewer?: { accounts?: { workersOverviewRequestsAdaptiveGroups?: GraphqlWorkersRow[] }[] } }
  const rows = metrics.viewer?.accounts?.[0]?.workersOverviewRequestsAdaptiveGroups
  if (!Array.isArray(rows) || rows.length >= 10000) throw new Error('workers_metrics_incomplete')
  let requests = 0
  let cpuTimeMs = 0
  for (const row of rows) { requests += validSize(row.count); cpuTimeMs += validSize(row.sum?.cpuTimeUs) / 1000 }
  return { status: 'ok', requests, cpuTimeMs, requestLimit: 10_000_000, cpuTimeLimitMs: 30_000_000 }
}

async function readBilling(accountId: string, token: string): Promise<{ workers: string; r2: string; start: string; end: string } | null> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/subscriptions`, { headers: { authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error(`cloudflare_billing_http_${response.status}`)
  const data = await response.json() as { result?: { rate_plan?: { id?: string; public_name?: string }; current_period_start?: string; current_period_end?: string }[] }
  const subscriptions = Array.isArray(data.result) ? data.result : []
  const workers = subscriptions.find((x) => x.rate_plan?.id === 'workers_paid')
  const r2 = subscriptions.find((x) => x.rate_plan?.id === 'r2_paid')
  if (!workers || !r2 || !workers.current_period_start || !workers.current_period_end) return null
  return { workers: workers.rate_plan?.public_name ?? 'Workers Paid', r2: r2.rate_plan?.public_name ?? 'R2 Paid', start: workers.current_period_start, end: workers.current_period_end }
}

export async function getCloudflareStorageUsage(env: Env): Promise<StorageUsage | null> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_USAGE_API_TOKEN
  if (!accountId || !token) return null
  const billingToken = env.CLOUDFLARE_BILLING_API_TOKEN
  let billing = billingToken ? await readBilling(accountId, billingToken).catch((reason) => { console.error('Cloudflare billing read failed', reason); return null }) : null
  const now = new Date()
  if (!billing) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString()
    billing = { workers: 'Unknown plan', r2: 'Unknown plan', start, end }
  }
  const [r2, d1, workers] = await Promise.allSettled([readR2(accountId, token, billing.start, billing.end), readD1(accountId, token, billing.start, billing.end), readWorkers(accountId, token, billing.start, billing.end)])
  if (r2.status === 'rejected') console.error('Cloudflare R2 storage usage failed', r2.reason)
  if (d1.status === 'rejected') console.error('Cloudflare D1 storage usage failed', d1.reason)
  return {
    checkedAt: new Date().toISOString(),
    period: { start: billing.start, end: billing.end, source: billing.workers === 'Unknown plan' ? 'calendar' : 'billing' },
    plans: { workers: billing.workers, r2: billing.r2, billingRead: Boolean(billingToken) },
    r2: r2.status === 'fulfilled' ? r2.value : { status: 'error' },
    d1: d1.status === 'fulfilled' ? d1.value : { status: 'error' },
    workers: workers.status === 'fulfilled' ? workers.value : { status: 'error' },
  }
}
