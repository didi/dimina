Page({
	data: { count: 0 },
	async increment() {
		const { default: nextCount } = await import('./counter')
		this.setData({ count: nextCount(this.data.count) })
	},
	openDetails() {
		wx.navigateTo({ url: `/pages/details/index?count=${this.data.count}` })
	},
})
