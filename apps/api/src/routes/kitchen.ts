import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { requireAuth, requireRole, requireTenant } from '../auth/middleware'
import { createDb } from '../db/client'
import { getKitchenReport, isKitchenDate, KitchenScopeError } from '../services/kitchen-summary'
import { renderKitchenPdf } from '../services/kitchen-pdf'
import { loadOrderPdfFont } from '../services/order-pdf'
import { sendKitchenDocument, WhatsappError } from '../services/notifications'
import type { Env, AppVariables } from '../types'
import type { KitchenReportLanguage } from '../../../../shared/kitchen'

export const kitchenRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>()
kitchenRoutes.use('*', requireAuth, requireTenant)
const filterSchema = z.object({
  date: z.string().refine(isKitchenDate),
  period: z.enum(['all', 'lunch', 'dinner']).default('all'),
  regionId: z.string().min(1).optional(), branchId: z.string().min(1).optional(),
})
const languageSchema = z.enum(['en', 'zh', 'ms'])
type KitchenContext = Context<{ Bindings: Env; Variables: AppVariables }>
async function serve(c: KitchenContext, action: 'preview' | 'pdf' | 'send') {
  const parsed = filterSchema.safeParse(c.req.query())
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
  try {
    // PDF downloads only need the current report; hashing the full report is avoidable CPU work.
    // Keep the revision calculation for preview/send, where it protects an explicit send action.
    const report = await getKitchenReport(createDb(c.env), c.get('tenant').tenantId, parsed.data, new Date(), {
      computeRevision: action !== 'pdf',
    })
    if (action === 'preview') return c.json(report, 200, { 'cache-control': 'no-store' })
    let revision = c.req.query('revision')
    let language: KitchenReportLanguage = languageSchema.catch('en').parse(c.req.query('language'))
    if (action === 'send') {
      if (!c.req.header('content-type')?.includes('application/json')) return c.json({ error: 'invalid_input' }, 400)
      const body = z.object({
        revision: z.string().regex(/^[a-f0-9]{64}$/),
        language: languageSchema.default('en'),
      }).safeParse(await c.req.json().catch(() => null))
      if (!body.success) return c.json({ error: 'invalid_input' }, 400)
      revision = body.data.revision
      language = body.data.language
    }
    if (action !== 'pdf' && revision && revision !== report.revision) return c.json({ error: 'report_changed' }, 409)
    if (action === 'send' && !report.lines.length) return c.json({ error: 'no_orders' }, 409)
    const font = await loadOrderPdfFont(c.env.DOCS_BUCKET)
    if (!font) return c.json({ error: 'pdf_font_not_configured' }, 503)
    const pdf = await renderKitchenPdf(report, font, language)
    const filename = `kitchen-${report.filters.date}-${report.filters.period}-${language}.pdf`
    if (action === 'pdf') return new Response(pdf, { headers: {
      'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'private, no-store',
    } })
    await sendKitchenDocument(c.env, c.get('tenant').tenantId, pdf, filename)
    return c.json({ sent: true, orderCount: report.orderCount, revision: report.revision })
  } catch (error) {
    if (error instanceof KitchenScopeError) return c.json({ error: 'not_found' }, 404)
    if (error instanceof WhatsappError) return c.json({ error: error.code }, error.code === 'whatsapp_not_configured' ? 503 : 502)
    throw error
  }
}
kitchenRoutes.get('/', (c) => serve(c, 'preview'))
kitchenRoutes.get('/pdf', requireRole('staff'), (c) => serve(c, 'pdf'))
kitchenRoutes.post('/send', requireRole('admin'), (c) => serve(c, 'send'))
