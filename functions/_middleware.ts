export const allowedPublicPath = /^\/[^/]+\/(?:orders|menu\/[^/]+(?:\/[^/]+(?:\/(?:cart|order\/[^/]+))?)?)\/?$/

export const onRequest: PagesFunction = async ({ request, next }) => {
  const pathname = new URL(request.url).pathname

  if (pathname === '/dashboard' || pathname.startsWith('/dashboard/')) {
    const response = await next()
    if (pathname.startsWith('/dashboard/assets/') && response.headers.get('content-type')?.includes('text/html')) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    const headers = new Headers(response.headers)
    headers.set('cache-control', 'no-store')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/assets/') ||
    pathname === '/favicon.ico' ||
    pathname === '/robots.txt' ||
    allowedPublicPath.test(pathname)
  ) {
    return next()
  }

  return new Response('Not Found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}
