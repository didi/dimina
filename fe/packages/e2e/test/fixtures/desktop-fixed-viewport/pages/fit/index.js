Page({
	data: { report: '', windowResize: '' },
	onReady() {
		wx.onWindowResize(({ size }) => {
			this.setData({ windowResize: JSON.stringify(size) })
		})
		this.measure()
	},
	onResize({ size }) {
		this.measure(size)
	},
	measure(size) {
		const { windowWidth, windowHeight, screenWidth, screenHeight } = wx.getSystemInfoSync()
		const menu = wx.getMenuButtonBoundingClientRect()
		wx.createSelectorQuery().selectViewport().boundingClientRect(({ width, height }) => {
			this.setData({ report: JSON.stringify({
				windowWidth, windowHeight, screenWidth, screenHeight, menuWidth: menu.width,
				viewport: { width, height }, size,
			}) })
		}).exec()
	},
})
