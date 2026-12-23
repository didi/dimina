import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const headers = { 'User-Agent': 'dimina-release (https://github.com/didi/dimina)', Accept: 'application/json' }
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

export async function publishNpm(name, directory, version, { fetchFn = fetch, runFn = run } = {}) {
  if (!['@dimina/desktop-sdk', '@dimina/fe-container-sdk'].includes(name)) throw new Error('Unknown npm package')
  const file = join(directory, `${name.slice(1).replace('/', '-')}-${version}.tgz`)
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' }))
  if (manifest.name !== name || manifest.version !== version) throw new Error('npm package does not match release')

  const registry = 'https://registry.npmjs.org'
  const existing = await requestJSON(`${registry}/${name.replace('/', '%2f')}/${version}`, {}, fetchFn)
  if (existing) {
    if (existing.dist?.integrity !== `sha512-${digest(readFileSync(file), 'sha512', 'base64')}`) throw new Error('npm version already exists with different content')
    console.log(`${name}@${version} already published with the same content`)
    return
  }
  runFn('npm', ['publish', file, '--ignore-scripts', '--access', 'public', '--provenance', '--tag', version.includes('-') ? 'next' : 'latest', '--registry', registry])
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { package: { type: 'string' }, tag: { type: 'string' }, directory: { type: 'string' } } })
  await publishNpm(values.package, resolve(values.directory), releaseVersion(values.tag))
}

