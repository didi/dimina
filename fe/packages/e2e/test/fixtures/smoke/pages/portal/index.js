Page({
	data: { enabled: true, field: { name: 'start' }, openedField: '', time: '' },
	toggle() {
		this.setData({ enabled: !this.data.enabled })
	},
	openPicker(event) {
		this.setData({ openedField: event.currentTarget.dataset.field.name })
	},
	changeTime(event) {
		this.setData({ time: event.detail.value })
	},
})
