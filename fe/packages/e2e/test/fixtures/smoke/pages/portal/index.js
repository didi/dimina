Page({
	data: { enabled: true, field: { name: 'start' }, openedField: '', time: '', height: 48, applied: '' },
	toggle() {
		this.setData({ enabled: !this.data.enabled })
	},
	openPicker(event) {
		this.setData({ openedField: event.currentTarget.dataset.field.name })
	},
	changeTime(event) {
		this.setData({ time: event.detail.value })
	},
	useToolbar(event) {
		this.setData({ applied: event.currentTarget.dataset.field.name, height: 64, 'field.name': 'end' })
	},
})
