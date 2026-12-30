import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dashboardOutput = path.join(projectRoot, 'dist', 'dashboard')
const loginOutput = path.join(dashboardOutput, 'login')

await mkdir(loginOutput, { recursive: true })
const indexPath = path.join(dashboardOutput, 'index.html')
const html = await readFile(indexPath, 'utf8')
const buildId = randomUUID()
const versionedHtml = html.replace(
  /\/dashboard\/assets\/[^"']+\.(?:js|css)(?=["'])/g,
  (assetUrl) => `${assetUrl}?build=${buildId}`,
)
await writeFile(indexPath, versionedHtml)
await writeFile(path.join(loginOutput, 'index.html'), versionedHtml)
