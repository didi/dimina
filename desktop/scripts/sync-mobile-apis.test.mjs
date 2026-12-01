import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = fileURLToPath(new URL('../../', import.meta.url))
const reference = [
  '## API 列表',
  '| 分类 | API 名称 | Android | iOS | Harmony | Web |',
  '| --- | --- | --- | --- | --- | --- |',
  '| | scanCode | ✓ | ✗ | ✗ | ✓ |',
  '| | getNetworkType | ✗ | ✓ | ✗ | ✗ |',
  '| | `newMobileApi` | ✗ | ✗ | ✓ | ✗ |',
  '| | webOnlyApi | ✗ | ✗ | ✗ | ✓ |',
  '## Other',
  '| | outsideApiTable | ✓ | ✓ | ✓ | ✓ |',
].join('\n')
const expected = JSON.stringify(['getNetworkType', 'newMobileApi', 'scanCode'], null, 2) + '\n'

function fixture(t, referenceEol) {
  const directory = mkdtempSync(join(tmpdir(), 'dimina api manifest '))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
  const script = 'desktop/scripts/sync-mobile-apis.mjs'
  for (const file of [script, 'fe/packages/compiler/scripts/compatibility-tables.js']) {
    const destination = join(directory, file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(join(root, file)))
  }
  mkdirSync(join(directory, 'docs'))
  writeFileSync(join(directory, 'docs/API-Reference.md'), reference.replace(/\n/g, referenceEol))
  return {
    manifest: join(directory, 'desktop/mobile_api_names.generated.json'),
    run: (...args) => spawnSync(process.execPath, [join(directory, script), ...args], { encoding: 'utf8' }),
  }
}

for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
  test(`generates a manifest from ${name} docs on a clean checkout`, t => {
    const { run, manifest } = fixture(t, eol)
    const generated = run()
    assert.equal(generated.status, 0, generated.stderr)
    assert.equal(readFileSync(manifest, 'utf8'), expected)
  })

  test(`checks an up-to-date ${name} manifest without rewriting it`, t => {
    const { run, manifest } = fixture(t, eol)
    const original = expected.replace(/\n/g, eol)
    writeFileSync(manifest, original)
    const result = run('--check')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(manifest, 'utf8'), original)
  })

  test(`rejects genuinely stale ${name} manifests and regenerates canonical LF output`, t => {
    const { run, manifest } = fixture(t, eol)
    writeFileSync(manifest, expected.replace('  "newMobileApi",\n', '').replace(/\n/g, eol))
    const stale = run('--check')
    assert.notEqual(stale.status, 0)
    assert.match(stale.stderr, /Mobile API manifest is missing or stale/)
    const generated = run()
    assert.equal(generated.status, 0, generated.stderr)
    assert.equal(readFileSync(manifest, 'utf8'), expected)
    assert.equal(run('--check').status, 0)
  })
}
