import QRCode from 'qrcode'

function escapeXml(value: string) {
  return value.replace(/[<>&"']/g, (character) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character]!)
}

export async function generateStoreQrDataUrl(url: string, storeName: string): Promise<string> {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'Q' })
  const quietZone = 4
  const moduleSize = Math.min(8, Math.max(2, Math.floor(320 / (qr.modules.size + quietZone * 2))))
  const qrSize = (qr.modules.size + quietZone * 2) * moduleSize
  const width = Math.max(360, qrSize + 32)
  const titleHeight = 64
  const left = Math.round((width - qrSize) / 2)
  const modules: string[] = []

  for (let row = 0; row < qr.modules.size; row += 1) {
    for (let column = 0; column < qr.modules.size; column += 1) {
      if (qr.modules.get(row, column)) {
        const x = left + (column + quietZone) * moduleSize
        const y = titleHeight + (row + quietZone) * moduleSize
        modules.push(`M${x} ${y}h${moduleSize}v${moduleSize}h-${moduleSize}z`)
      }
    }
  }

  const titleSize = Math.min(24, Math.floor(320 / Math.max(storeName.length, 1)))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${titleHeight + qrSize}" viewBox="0 0 ${width} ${titleHeight + qrSize}" role="img" aria-label="${escapeXml(storeName)} QR code"><rect width="100%" height="100%" fill="#fff"/><text x="${width / 2}" y="40" text-anchor="middle" font-family="Arial, sans-serif" font-size="${titleSize}" font-weight="700" fill="#111827">${escapeXml(storeName)}</text><path fill="#000" d="${modules.join('')}"/></svg>`
  const encodedSvg = Array.from(new TextEncoder().encode(svg), (byte) => String.fromCharCode(byte)).join('')
  return `data:image/svg+xml;base64,${btoa(encodedSvg)}`
}
