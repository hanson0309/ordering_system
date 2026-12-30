import { describe, expect, it } from 'vitest'
import { allowedPublicPath, onRequest } from './_middleware'

describe('Pages public menu paths', () => {
  it('allows account, region, and store menu paths and their checkout pages', () => {
    expect(allowedPublicPath.test('/upmstore/menu/pj')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/menu/pj/kk')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/menu/pj/kk/cart')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/menu/pj/kk/order/order-123')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/orders')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/menu/pj/kk/unknown')).toBe(false)
  })

  it('rejects root and obsolete menu path formats', () => {
    expect(allowedPublicPath.test('/')).toBe(false)
    expect(allowedPublicPath.test('/menu/kk')).toBe(false)
    expect(allowedPublicPath.test('/upmstore/menu/kk')).toBe(true)
    expect(allowedPublicPath.test('/upmstore/kk')).toBe(false)
  })
})

describe('Dashboard static responses', () => {
  it('returns 404 when a missing script is rewritten to the dashboard HTML', async () => {
    const response = await onRequest({
      request: new Request('https://example.com/dashboard/assets/missing.js'),
      next: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
    } as any)

    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('prevents caching valid dashboard scripts', async () => {
    const response = await onRequest({
      request: new Request('https://example.com/dashboard/assets/main.js'),
      next: async () => new Response('console.log(1)', { headers: { 'content-type': 'application/javascript' } }),
    } as any)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/javascript')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
