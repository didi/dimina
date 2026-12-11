function routes() {
	return getCurrentPages().map(page => page.route)
}

export function tabPage(title) {
	return {
		data: { title, count: 0, loads: 0, visits: 0, shownStack: '', callbackStack: '', skipped: '', latePageStack: '' },
		onLoad() {
			const app = getApp()
			app.tabPages[this.route] = this
			const loads = (app.pageLoads[this.route] ?? 0) + 1
			app.pageLoads[this.route] = loads
			this.setData({ loads })
			if (this.route === 'pages/a/index' && loads > 1) {
				app.tabPages['pages/b/index']?.setData({ latePageStack: JSON.stringify(routes()) })
			}
		},
		onShow() {
			this.setData({ visits: this.data.visits + 1, shownStack: JSON.stringify(routes()) })
		},
		goTab({ currentTarget }) {
			const tab = currentTarget.dataset.tab
			const route = `pages/${tab.toLowerCase()}/index`
			const pages = getCurrentPages()
			if (pages.at(-1)?.route === route) {
				this.setData({ skipped: `Skipped ${tab}` })
				return
			}
			const app = getApp()
			const number = ++app.switchCount
			wx.switchTab({
				url: `/${route}`,
				success() {
					app.tabPages[route]?.setData({ callbackStack: `${number}:${JSON.stringify(routes())}` })
				},
			})
		},
		increment() {
			this.setData({ count: this.data.count + 1 })
		},
		openDetail() {
			wx.navigateTo({ url: '/pages/detail/index' })
		},
		restart() {
			wx.reLaunch({ url: '/pages/a/index' })
		},
	}
}
