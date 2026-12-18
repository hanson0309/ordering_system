import type { Env } from '../types'

const GB = 1_000_000_000
const R2_FREE_GB_MONTH = 10
const D1_FREE_BYTES = 5 * GB
// Existing R2 Standard subscriptions retain $0.015/GB-month until 2027-03-15.
const R2_PRICE_CHANGE_AT = Date.parse('2027-03-15T00:00:00Z')

export function r2StandardStorageRate(at = new Date()): number {
  return at.getTime() < R2_PRICE_CHANGE_AT ? 0.015 : 0.0185
}

export interface StorageUsage {
  checkedAt: string
  r2: { status: 'ok'; bytes: number; objects: number; buckets: number; measuredAt: string; freeGbMonth: number; rateUsdPerGbMonth: number; monthlyStorageEstimateUsd: number } | { status: 'error' }
  d1: { status: 'ok'; bytes: number; databases: number; freeBytes: number; remainingBytes: number; overBytes: number; storageChargeUsd: 0 } | { status: 'error' }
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

async function readR2(accountId: string, token: string): Promise<StorageUsage['r2']> {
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
  const rows = accounts?.[0]?.r2StorageAdaptiveGroups
  if (!accounts || accounts.length !== 1 || !Array.isArray(rows) || rows.length >= 10000) throw new Error('r2_metrics_incomplete')
  const usage = summarizeR2Storage(rows)
  if (!usage.measuredAt) throw new Error('r2_metrics_missing')
  return { status: 'ok', ...usage, freeGbMonth: R2_FREE_GB_MONTH, rateUsdPerGbMonth: r2StandardStorageRate(), monthlyStorageEstimateUsd: estimateR2MonthlyStorageUsd(usage.bytes) }
}

async function readD1(accountId: string, token: string): Promise<StorageUsage['d1']> {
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
      return { status: 'ok', bytes, databases, freeBytes: D1_FREE_BYTES, remainingBytes: Math.max(0, D1_FREE_BYTES - bytes), overBytes: Math.max(0, bytes - D1_FREE_BYTES), storageChargeUsd: 0 }
    }
    if (data.result.length === 0) throw new Error('d1_metrics_incomplete')
  }
  throw new Error('d1_metrics_incomplete')
}

export async function getCloudflareStorageUsage(env: Env): Promise<StorageUsage | null> {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_USAGE_API_TOKEN
  if (!accountId || !token) return null
  const [r2, d1] = await Promise.allSettled([readR2(accountId, token), readD1(accountId, token)])
  if (r2.status === 'rejected') console.error('Cloudflare R2 storage usage failed', r2.reason)
  if (d1.status === 'rejected') console.error('Cloudflare D1 storage usage failed', d1.reason)
  return {
    checkedAt: new Date().toISOString(),
    r2: r2.status === 'fulfilled' ? r2.value : { status: 'error' },
    d1: d1.status === 'fulfilled' ? d1.value : { status: 'error' },
  }
}
