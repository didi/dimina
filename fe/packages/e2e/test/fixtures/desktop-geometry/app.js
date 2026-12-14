App({
	onLaunch() {
		this.resizeWidths = { app: [], temporary: [], detail: [] }
		this.temporaryListener = ({ size }) => this.resizeWidths.temporary.push(size.windowWidth)
		wx.onWindowResize(({ size }) => this.resizeWidths.app.push(size.windowWidth))
		wx.onWindowResize(this.temporaryListener)
	},
})
