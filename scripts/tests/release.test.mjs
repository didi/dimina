import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { publishNpm, releaseVersion, requestJSON } from '../release.mjs'

function fixture(t, name, version, manifest = { name, version }) {
  const directory = mkdtempSync(join(tmpdir(), 'dimina-publish-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, `dimina-${name.split('/')[1]}-${version}.tgz`)
  mkdirSync(join(directory, 'package'))
  writeFileSync(join(directory, 'package/package.json'), JSON.stringify(manifest))
  execFileSync('tar', ['-czf', file, 'package'], { cwd: directory })
  return { directory, file }
}
const response = (data, status = 200) => new Response(JSON.stringify(data), { status })

test('release tag parsing rejects injection and invalid SemVer', () => {
  assert.equal(releaseVersion('v1.9.0-beta.1'), '1.9.0-beta.1')
  for (const tag of ['v01.0.0', 'v1.2.3-01', 'v1.2.3/other', 'v1.2.3;echo', 'v1.2.3+build', 'v1.2.3\n']) assert.throws(() => releaseVersion(tag))
})

test('registry outages and authentication failures are never treated as missing versions', async () => {
  assert.equal(await requestJSON('https://example.test/package', {}, async () => response({}, 404)), null)
  for (const status of [401, 403, 429, 500]) await assert.rejects(requestJSON('https://example.test/package', {}, async () => response({}, status)), new RegExp(String(status)))
  await assert.rejects(requestJSON('https://example.test/package', { method: 'PUT' }, async () => response({}, 404)), /404/)
  await assert.rejects(requestJSON('https://example.test/package', {}, async () => response({ errors: [{ detail: 'invalid package' }] })), /invalid package/)
})

for (const name of ['@dimina/fe-container-sdk', '@dimina/desktop-sdk']) {
  for (const [version, tag] of [['1.9.4', 'latest'], ['1.9.5-beta.1', 'next']]) {
    test(`${name} publishes the verified ${tag} tarball with provenance`, async t => {
      const { directory, file } = fixture(t, name, version)
      const calls = []
      await publishNpm(name, directory, version, {
        fetchFn: async url => {
          assert.equal(url, `https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`)
          return response({}, 404)
        },
        runFn: (...args) => calls.push(args),
      })
      assert.deepEqual(calls, [['npm', ['publish', file, '--ignore-scripts', '--access', 'public', '--provenance', '--tag', tag, '--registry', 'https://registry.npmjs.org']]])
    })
  }
}

test('npm retries skip identical bytes and reject conflicts or registry errors', async t => {
  const name = '@dimina/fe-container-sdk', version = '1.9.4'
  const { directory, file } = fixture(t, name, version)
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
  const retry = result => publishNpm(name, directory, version, { fetchFn: async () => result, runFn: () => assert.fail('Unexpected publish') })
  await retry(response({ dist: { integrity } }))
  await assert.rejects(retry(response({ dist: { integrity: 'different' } })), /different content/)
  await assert.rejects(retry(response({}, 503)), /503/)
})

test('rejects a renamed tarball before contacting npm', async t => {
  const name = '@dimina/fe-container-sdk', version = '1.9.4'
  for (const manifest of [{ name, version: '1.9.3' }, { name: '@dimina/desktop-sdk', version }]) {
    const { directory } = fixture(t, name, version, manifest)
    await assert.rejects(publishNpm(name, directory, version, { fetchFn: () => assert.fail('Unexpected request') }), /does not match release/)
  }
})

test('waits through metadata and download propagation without publishing twice', async t => {
  const name = '@dimina/fe-container-sdk', version = '1.9.4'
  const { directory, file } = fixture(t, name, version)
  const bytes = readFileSync(file)
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  const tarball = 'https://registry.npmjs.org/@dimina/fe-container-sdk/-/fe-container-sdk-1.9.4.tgz'
  const results = [response({}, 404), response({}, 404), response({ dist: { integrity, tarball } }), response({}, 404), new Response(bytes)]
  const requests = [], waits = [], commands = []
  await publishNpm(name, directory, version, {
    verifyDownload: true, fetchFn: async url => { requests.push(url); return results.shift() },
    runFn: (...args) => commands.push(args), waitFn: ms => waits.push(ms),
  })
  assert.equal(commands.length, 1)
  assert.deepEqual(requests.slice(-2), [tarball, tarball])
  assert.equal(waits.length, 2)
  assert.equal(results.length, 0)
})

test('a retry verifies the existing public download and fails on missing or incorrect bytes', async t => {
  const name = '@dimina/fe-container-sdk', version = '1.9.4'
  const { directory, file } = fixture(t, name, version)
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
  const tarball = 'https://registry.npmjs.org/@dimina/fe-container-sdk/-/fe-container-sdk-1.9.4.tgz'
  const verify = status => publishNpm(name, directory, version, {
    verifyDownload: true, waitFn: () => {}, runFn: () => assert.fail('Unexpected publish'),
    fetchFn: async url => url === tarball ? new Response('wrong bytes', { status }) : response({ dist: { integrity, tarball } }),
  })
  await assert.rejects(verify(200), /differs/)
  await assert.rejects(verify(404), /Timed out/)
  await assert.rejects(verify(503), /503/)
})
