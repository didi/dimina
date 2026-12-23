import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const headers = { 'User-Agent': 'dimina-release (https://github.com/didi/dimina)', Accept: 'application/json' }
const registry = 'https://registry.npmjs.org'
export const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })
export const digest = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)

export function releaseVersion(tag) {
  const number = '(?:0|[1-9][0-9]*)'
  const identifier = `(?:${number}|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)`
  const match = new RegExp(`^v(${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?)$`).exec(tag)
  if (!match || match[0] !== tag) throw new Error('Expected a SemVer release tag with v prefix')
  return match[1]
}

export async function requestJSON(url, options = {}, fetchFn = fetch) {
  const response = await fetchFn(url, { signal: AbortSignal.timeout(120_000), ...options, headers: { ...headers, ...options.headers } })
  if (response.status === 404 && (!options.method || options.method === 'GET')) return null
  if (!response.ok) throw new Error(`Registry request failed: ${response.status} ${new URL(url).pathname}`)
  const result = await response.json()
  if (result.errors?.length) throw new Error(`Registry rejected upload: ${result.errors.map(error => error.detail).join('; ')}`)
  return result
}

export async function publishNpm(name, directory, version, { fetchFn = fetch, runFn = run, verifyDownload = false, waitFn = delay } = {}) {
  if (!['@dimina/desktop-sdk', '@dimina/fe-container-sdk'].includes(name)) throw new Error('Unknown npm package')
  const file = join(directory, `${name.slice(1).replace('/', '-')}-${version}.tgz`)
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }))
  if (manifest.name !== name || manifest.version !== version) throw new Error('npm package does not match release')

  const url = `${registry}/${name.replace('/', '%2f')}/${version}`
  const bytes = readFileSync(file)
  const integrity = `sha512-${digest(bytes, 'sha512', 'base64')}`
  let metadata = await requestJSON(url, {}, fetchFn)
  if (metadata) {
    if (metadata.dist?.integrity !== integrity) throw new Error('npm version already exists with different content')
    console.log(`${name}@${version} already published with the same content`)
  } else {
    runFn('npm', ['publish', file, '--ignore-scripts', '--access', 'public', '--provenance', '--tag', version.includes('-') ? 'next' : 'latest', '--registry', registry])
  }
  if (!verifyDownload) return

  // npm may accept an upload minutes before both its version metadata and tarball
  // are available. Retry only public reads, never the publish command.
  for (let attempt = 0; attempt <= 30; attempt++) {
    if (attempt) await waitFn(20_000)
    metadata ??= await requestJSON(url, {}, fetchFn)
    if (!metadata) continue
    if (metadata.dist?.integrity !== integrity) throw new Error('Published npm integrity does not match the tested tarball')
    const tarball = new URL(metadata.dist.tarball)
    if (tarball.origin !== registry) throw new Error('Unexpected npm tarball registry')
    const response = await fetchFn(tarball.href, { signal: AbortSignal.timeout(60_000) })
    if (response.status === 404) continue
    if (!response.ok) throw new Error(`npm tarball download failed: ${response.status}`)
    if (!bytes.equals(Buffer.from(await response.arrayBuffer()))) throw new Error('Downloaded npm tarball differs from the tested archive')
    console.log(`Verified public download of ${name}@${version}`)
    return
  }
  throw new Error(`Timed out waiting for public download of ${name}@${version}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { package: { type: 'string' }, tag: { type: 'string' }, directory: { type: 'string' } } })
  await publishNpm(values.package, resolve(values.directory), releaseVersion(values.tag), { verifyDownload: true })
}
