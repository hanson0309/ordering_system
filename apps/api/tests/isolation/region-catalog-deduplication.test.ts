import { describe, expect, it } from 'vitest'
import type { D1Migration } from '@cloudflare/vitest-plugin'
import { eq } from 'drizzle-orm'
import { products } from '../../src/db/schema'
import { createTenant, db, env } from '../helpers'

async function runDeduplication() {
  const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS
  const migration = migrations.find(({ name }) => name === '0025_deduplicate_region_catalog.sql')
  expect(migration).toBeDefined()
  for (const query of migration!.queries) await env.DB.prepare(query).run()
}

describe('region catalog deduplication', () => {
  it('archives identical regional meals with different generated add-on ids, but keeps meaningful differences', async () => {
    const tenantId = await createTenant('Catalog deduplication', 'catalog-deduplication')
    const regionId = `region_default_${tenantId}`
    const addonConfig = (id: string, optionPrice = 200) => ({
      groups: [{
        id: `group-${id}`, name: 'Add-ons', required: false, minSelections: 0, maxSelections: 1,
        options: [{ id: `option-${id}`, name: 'Rice', priceSen: optionPrice, isAvailable: true }],
      }],
    })
    await db().insert(products).values([
      { id: 'region-copy-a', tenantId, regionId, name: 'Monday Lunch Bento', priceSen: 850, servicePeriod: 'lunch', weeklyDay: 1, weeklyCutoffTime: '08:00', addonConfig: addonConfig('a') },
      { id: 'region-copy-b', tenantId, regionId, name: 'Monday Lunch Bento', priceSen: 850, servicePeriod: 'lunch', weeklyDay: 1, weeklyCutoffTime: '08:00', addonConfig: addonConfig('b') },
      { id: 'region-different-option', tenantId, regionId, name: 'Monday Lunch Bento', priceSen: 850, servicePeriod: 'lunch', weeklyDay: 1, weeklyCutoffTime: '08:00', addonConfig: addonConfig('c', 300) },
    ])

    await runDeduplication()
    const rows = await db().select({ id: products.id, regionId: products.regionId }).from(products)
      .where(eq(products.tenantId, tenantId))
    expect(rows.filter((row) => row.regionId === regionId).map((row) => row.id).sort())
      .toEqual(['region-copy-a', 'region-different-option'])
    expect(rows.find((row) => row.id === 'region-copy-b')).toEqual({ id: 'region-copy-b', regionId: null })

    await runDeduplication()
    expect((await db().select({ id: products.id }).from(products).where(eq(products.regionId, regionId))).map((row) => row.id).sort())
      .toEqual(['region-copy-a', 'region-different-option'])
  })

  it('keeps the richer Tuesday lunch configuration and archives its incomplete legacy copy', async () => {
    const tenantId = await createTenant('Tuesday catalog', 'tuesday-catalog')
    const regionId = `region_default_${tenantId}`
    const common = { tenantId, regionId, name: 'Tuesday Lunch Bento', priceSen: 850, servicePeriod: 'lunch' as const, weeklyDay: 2, weeklyCutoffTime: '08:00' }
    const addonConfig = (kitchenCategory?: string) => ({
      groups: [{
        id: 'drinks', name: 'Drinks', required: false, minSelections: 0, maxSelections: 1,
        options: [{ id: 'tea', name: 'Tea', priceSen: 300, isAvailable: true, ...(kitchenCategory ? { kitchenCategory } : {}) }],
      }],
    })
    await db().insert(products).values([
      { ...common, id: 'prod_04d3c171-a7d2-4583-b314-3423136cb891', addonConfig: addonConfig() },
      { ...common, id: 'prod_4f4db1c1-db42-4c21-94dc-e013a4b02edb', addonConfig: addonConfig('drink') },
    ])

    await runDeduplication()
    const rows = await db().select({ id: products.id, regionId: products.regionId }).from(products)
      .where(eq(products.tenantId, tenantId))
    expect(rows).toContainEqual({ id: 'prod_04d3c171-a7d2-4583-b314-3423136cb891', regionId: null })
    expect(rows).toContainEqual({ id: 'prod_4f4db1c1-db42-4c21-94dc-e013a4b02edb', regionId })
  })
})
