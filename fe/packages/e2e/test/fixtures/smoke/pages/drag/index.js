Page({
	data: { current: 0 },
	onChange(event) {
		this.setData({ current: event.detail.current })
	},
})
