import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import ViteAutoImport from 'unplugin-auto-import/vite'
import { defineConfig, normalizePath } from 'vite'

// Legacy WebKit gives a scoped tag reset the weight of one class. Add a type
// to component defaults there, keeping them below scoped user classes.
const legacyComponentDefaults = {
	postcssPlugin: 'dimina-legacy-component-defaults',
	OnceExit(root, { postcss }) {
		const legacy = postcss.atRule({
			name: 'supports',
			params: 'selector(:-webkit-any(*)) and (not selector(:where(*):is(*)))',
		})
		for (const rule of root.nodes) {
			if (rule.type === 'rule' && /^\.[\w-]+$/.test(rule.selector)) {
				legacy.append(rule.clone({ selector: `html ${rule.selector}` }))
			}
		}
		if (legacy.nodes?.length) root.append(legacy)
	},
}

// 构建时压缩离线区划，避免把原始数据和索引构建逻辑交给 WebView。
const pickerDir = resolve(import.meta.dirname, 'src/component/picker')
const regionModules = new Set(['region-data.js', 'region-streets.js'].map(name => normalizePath(resolve(pickerDir, name))))
const regionDataPlugin = {
	name: 'dimina-picker-region-data',
	enforce: 'pre',
	async load(id) {
		if (!regionModules.has(id)) return
		const { default: data } = await import(pathToFileURL(id).href)
		const license = readFileSync(resolve(pickerDir, 'region-data.LICENSE'), 'utf8')
		// 多次打包会移除注释。授权声明与离线数据一起保留到最终分发包。
		const payload = JSON.stringify({ license, data })
		return `export default JSON.parse(${JSON.stringify(payload)}).data`
	},
}

export default defineConfig(({ mode }) => {
	return {
		css: {
			postcss: { plugins: [legacyComponentDefaults] },
		},
		resolve: {
			extensions: ['.js', '.scss'],
			alias: {
				'@': resolve(import.meta.dirname, 'src'),
				'@component': resolve(import.meta.dirname, 'src/component'),
			},
		},
		build: {
			minify: mode === 'production',
			lib: {
				entry: resolve(import.meta.dirname, 'index.js'),
				formats: ['es'],
				fileName: 'components',
			},
			rollupOptions: {
				external: ['vue'],
				output: {
					globals: {
						vue: 'vue',
					},
				},
			},
		},
		plugins: [
			regionDataPlugin,
			vue(),
			ViteAutoImport({
				eslintrc: {
					enabled: false,
				},
				imports: [
					'vue',
					{ vue: ['cloneVNode'] },
				],
				dts: false,
			}),
		],
	}
})
