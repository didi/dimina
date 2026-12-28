import { afterEach, describe, expect, it } from 'vitest'
import fs, { resetFiles } from '../src/browser/fs.js'

describe('browser compiler filesystem', () => {
	afterEach(() => resetFiles({}))

	it.each([
		['missing/card.wxml', 'ENOENT'],
		['dir', 'EISDIR'],
		['file/card.wxml', 'ENOTDIR'],
		['file/nested/card.wxml', 'ENOTDIR'],
	])('reports the correct read error for %s', (filename, code) => {
		resetFiles({ file: 'plain file', 'dir/card.wxml': 'template' })
		const path = '/project/' + filename
		expect(() => fs.readFileSync(path)).toThrow(expect.objectContaining({ code, path }))
	})
})
