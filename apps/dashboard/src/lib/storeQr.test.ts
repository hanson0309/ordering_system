import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import { generateStoreQrDataUrl } from './storeQr'

describe('generateStoreQrDataUrl', () => {
  it('generates a downloadable QR image with the store name above the code', async () => {
    const dataUrl = await generateStoreQrDataUrl('https://ordering.example/upm/menu/utm/k12', 'K12 午餐')

    expect(dataUrl).toMatch(/^data:image\/svg\+xml;base64,/)
    const svg = Buffer.from(dataUrl.split(',')[1], 'base64').toString('utf8')
    expect(svg).toContain('K12 午餐')
    expect(svg).toContain('<path')
    await expect(generateStoreQrDataUrl('https://ordering.example/upm/menu/utm/k13', 'K12 午餐')).resolves.not.toBe(dataUrl)
  })

  it('keeps long store links fully inside the downloadable image', async () => {
    const url = `https://ordering.example/${'account-slug/'.repeat(10)}menu/region/store`
    const matrixSize = QRCode.create(url, { errorCorrectionLevel: 'Q' }).modules.size
    const dataUrl = await generateStoreQrDataUrl(url, 'Long link store')
    const svg = Buffer.from(dataUrl.split(',')[1], 'base64').toString('utf8')
    const [, width, height] = svg.match(/viewBox="0 0 (\d+) (\d+)"/) ?? []
    const moduleSize = Math.min(8, Math.max(2, Math.floor(320 / (matrixSize + 8))))
    const qrSize = (matrixSize + 8) * moduleSize

    expect(Number(width)).toBeGreaterThanOrEqual(qrSize + 32)
    expect(Number(height)).toBe(64 + qrSize)
  })
})
