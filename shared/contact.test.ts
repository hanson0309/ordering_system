import { describe, expect, it } from 'vitest'
import { normalizePhone } from './contact'

describe('contact phone validation', () => {
  it('normalizes separators while preserving local and international prefixes', () => {
    expect(normalizePhone(' 012-345 6789 ')).toBe('0123456789')
    expect(normalizePhone('+60 (12) 345-6789')).toBe('+60123456789')
    expect(normalizePhone('00123456789')).toBe('00123456789')
  })
  it.each(['abc1234567', '123', '+12+3456789', '1234567890123456', '', '012/3456789'])('rejects invalid phone %s', (value) => {
    expect(normalizePhone(value)).toBeNull()
  })
})
