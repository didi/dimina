Page({
	data: { gridHeight: 0, report: '' },
	pageResizes: 0,
	windowResizes: 0,
	onReady() {
		wx.onWindowResize(() => { this.windowResizes++ })
		wx.createSelectorQuery().select('#grid').boundingClientRect(({ height }) => {
			this.setData({ gridHeight: height })
		}).exec()
	},
	onResize({ size }) {
		this.pageResizes++
		this.setData({ report: JSON.stringify({ size }) })
	},
	inspect() {
		wx.createSelectorQuery().select('#grid').boundingClientRect(({ height }) => {
			const count = (this.inspectCount || 0) + 1
			this.inspectCount = count
			const { windowWidth, windowHeight, screenWidth, screenHeight, statusBarHeight, safeArea } = wx.getSystemInfoSync()
			this.setData({ report: JSON.stringify({
				count,
				windowWidth, windowHeight, screenWidth, screenHeight, statusBarHeight, safeArea,
				menu: wx.getMenuButtonBoundingClientRect(),
				pageResizes: this.pageResizes,
				windowResizes: this.windowResizes,
				gridHeight: height,
			}) })
		}).exec()
	},
})
