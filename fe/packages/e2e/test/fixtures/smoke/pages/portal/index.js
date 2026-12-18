Page({
	data: { enabled: true },
	toggle() {
		this.setData({ enabled: !this.data.enabled })
	},
})
