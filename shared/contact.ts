/** Accept formatted local/international phone numbers without guessing a country. */
export function normalizePhone(value: string): string | null {
  const trimmed = value.trim()
  if (!/^\+?[\d\s()-]+$/.test(trimmed)) return null
  const normalized = trimmed.replace(/[\s()-]/g, '')
  return /^\+?\d{7,15}$/.test(normalized) ? normalized : null
}
