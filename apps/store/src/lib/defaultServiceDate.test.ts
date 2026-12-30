import { describe, expect, it } from 'vitest'
import { defaultServiceDate } from './defaultServiceDate'

const dates = ['2026-12-30', '2026-12-31', '2027-01-04']

describe('defaultServiceDate', () => {
  it('keeps today before the dinner cutoff and advances at 14:00 Malaysia time', () => {
    expect(defaultServiceDate('2026-12-30', dates, false, new Date('2026-12-30T05:59:00Z'))).toBe('2026-12-30')
    expect(defaultServiceDate('2026-12-30', dates, false, new Date('2026-12-30T06:00:00Z'))).toBe('2026-12-31')
  })

  it('skips dates without scheduled meals and keeps today if there is no future date', () => {
    expect(defaultServiceDate('2026-12-31', dates, false, new Date('2026-12-31T07:00:00Z'))).toBe('2027-01-04')
    expect(defaultServiceDate('2026-12-30', ['2026-12-30'], false, new Date('2026-12-30T07:00:00Z'))).toBe('2026-12-30')
  })

  it("does not advance while today's stores are still open", () => {
    expect(defaultServiceDate('2026-12-30', dates, true, new Date('2026-12-30T07:00:00Z'))).toBe('2026-12-30')
  })
})
