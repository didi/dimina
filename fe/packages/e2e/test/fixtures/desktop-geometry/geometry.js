function readSize(info) {
	return {
		statusBarHeight: info.statusBarHeight,
		screenHeight: info.screenHeight,
		windowHeight: info.windowHeight,
		windowWidth: info.windowWidth,
		safeTop: info.safeArea.top,
	}
}

export function geometryPage(title) {
	return {
		data: { title, geometry: '', showGeometry: '', hideGeometry: '', resizeGeometry: '' },
		onShow() {
			this.showCount = (this.showCount || 0) + 1
			this.setData({ showGeometry: JSON.stringify({ count: this.showCount, geometry: readSize(wx.getWindowInfo()) }) })
		},
		onHide() {
			const sync = readSize(wx.getWindowInfo())
			wx.getSystemInfoAsync({ success: (info) => {
				this.setData({ hideGeometry: JSON.stringify({ sync, async: readSize(info) }) })
			} })
		},
		onResize({ size }) {
			this.setData({ resizeGeometry: JSON.stringify({ event: size, geometry: readSize(wx.getWindowInfo()) }) })
		},
		inspect() {
			this.inspectCount = (this.inspectCount || 0) + 1
			const count = this.inspectCount
			const sync = readSize(wx.getSystemInfoSync())
			wx.getSystemInfoAsync({ success: (info) => {
				wx.getSystemInfo({ success: (callbackInfo) => {
					this.setData({ geometry: JSON.stringify({ count, sync, async: readSize(info), callback: readSize(callbackInfo) }) })
				} })
			} })
		},
	}
}
