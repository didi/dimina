Page({
	data: { count: '' },
	onLoad({ count }) {
		this.setData({ count })
	},
	goBack() {
		wx.navigateBack()
	},
})
