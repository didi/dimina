import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseApiTable } from '../../fe/packages/compiler/scripts/compatibility-tables.js'

const reference = readFileSync(new URL('../../docs/API-Reference.md', import.meta.url), 'utf8')
const names = Object.entries(parseApiTable(reference))
  .filter(([, { Android, iOS, Harmony }]) => [Android, iOS, Harmony].includes('supported'))
  .map(([name]) => name)
  .sort()
if (!names.includes('getNetworkType') || !names.includes('scanCode')) throw new Error('Mobile API reference table is invalid')
const output = JSON.stringify(names, null, 2) + '\n'
const target = new URL('../mobile_api_names.generated.json', import.meta.url)
if (process.argv.includes('--check')) {
  if (!existsSync(target) || readFileSync(target, 'utf8').replace(/\r\n/g, '\n') !== output) {
    throw new Error('Mobile API manifest is missing or stale; run node desktop/scripts/sync-mobile-apis.mjs')
  }
} else writeFileSync(target, output)
console.log(`Mobile API manifest: ${fileURLToPath(target)}`)
