Page({
	data: { enabled: false, target: '', mode: 'list' },
	onReady() {
		wx.createSelectorQuery().select('#initial').scrollOffset(({ scrollLeft }) => {
			this.setData({ initialLeft: scrollLeft })
		}).exec()
	},
	toggle() {
		this.setData({ enabled: !this.data.enabled, target: 'last', mode: 'custom' })
	},
	onScroll(event) {
		const { scrollTop, scrollHeight } = event.detail
		this.setData({ position: scrollTop + '/' + scrollHeight })
	},
})
