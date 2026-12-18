import { describe, expect, it } from 'vitest'
import { estimateR2MonthlyStorageUsd, r2StandardStorageRate, summarizeR2Storage } from './cloudflare-storage'

describe('Cloudflare storage summary', () => {
  it('uses the latest sample from each bucket without double counting old samples', () => {
    const result = summarizeR2Storage([
      { dimensions: { bucketName: 'prod', datetime: '2026-12-18T08:00:00Z' }, max: { payloadSize: 10, metadataSize: 2, objectCount: 1 } },
      { dimensions: { bucketName: 'dev', datetime: '2026-12-18T09:00:00Z' }, max: { payloadSize: 20, metadataSize: 3, objectCount: 2 } },
      { dimensions: { bucketName: 'prod', datetime: '2026-12-18T10:00:00Z' }, max: { payloadSize: 30, metadataSize: 4, objectCount: 3 } },
    ])
    expect(result).toEqual({ bytes: 57, objects: 5, buckets: 2, measuredAt: '2026-12-18T10:00:00Z' })
  })

  it('projects only storage beyond the R2 free allowance', () => {
    expect(estimateR2MonthlyStorageUsd(10_000_000_000, new Date('2026-12-18'))).toBe(0)
    expect(estimateR2MonthlyStorageUsd(12_000_000_000, new Date('2026-12-18'))).toBeCloseTo(0.03)
    expect(estimateR2MonthlyStorageUsd(10_001_000_000, new Date('2026-12-18'))).toBe(0.015)
    expect(r2StandardStorageRate(new Date('2027-03-15'))).toBe(0.0185)
  })
})
