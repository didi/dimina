import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseApiTable, parseSingleColumnTable } from './compatibility-tables.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '../../../..')
const docPath = path.join(repoRoot, 'docs/API-Reference.md')
const outputPath = path.resolve(scriptDir, '../src/common/compatibility-reference.js')
const checkOnly = process.argv.includes('--check')
const sourceLabel = path.relative(repoRoot, docPath)
const outputLabel = path.relative(repoRoot, outputPath)

const content = fs.readFileSync(docPath, 'utf-8')

const reference = {
	supportedBuiltinComponents: parseSingleColumnTable(content, '组件列表'),
	apiPlatforms: parseApiTable(content),
}
const supportedWxApis = Object.keys(reference.apiPlatforms)

const output = `// Generated from docs/API-Reference.md.
// Keep this file in sync by running: pnpm --filter @dimina/compiler sync:compat

const supportedBuiltinComponents = ${formatArray(reference.supportedBuiltinComponents)}

const supportedWxApis = ${formatArray(supportedWxApis)}

const wxApiPlatforms = ${formatApiPlatforms(reference.apiPlatforms)}

export {
\tsupportedBuiltinComponents,
\tsupportedWxApis,
\twxApiPlatforms,
}
`

const currentOutput = fs.existsSync(outputPath)
	? fs.readFileSync(outputPath, 'utf-8')
	: ''
const summary = `${reference.supportedBuiltinComponents.length} components, ${supportedWxApis.length} APIs`

if (checkOnly) {
	if (currentOutput !== output) {
		console.error(`[compat] Out of sync: ${sourceLabel} -> ${outputLabel}`)
		console.error('[compat] Run: pnpm --filter @dimina/compiler sync:compat')
		process.exitCode = 1
	}
	else {
		console.log(`[compat] In sync: ${sourceLabel} -> ${outputLabel} (${summary})`)
	}
}
else if (currentOutput === output) {
	console.log(`[compat] Already in sync: ${sourceLabel} -> ${outputLabel} (${summary})`)
}
else {
	fs.writeFileSync(outputPath, output)
	console.log(`[compat] Synced: ${sourceLabel} -> ${outputLabel} (${summary})`)
}

function formatApiPlatforms(apis) {
	const lines = Object.entries(apis).sort(([a], [b]) => a.localeCompare(b, 'en'))
		.map(([name, platforms]) => '\t' + JSON.stringify(name) + ': ' + JSON.stringify(platforms) + ',')
	return '{\n' + lines.join('\n') + '\n}'
}

function formatArray(values) {
	return `[
${values.map(value => `\t${JSON.stringify(value)},`).join('\n')}
]`
}
