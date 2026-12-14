Page({
	data: {
		fields: Array.from({ length: 40 }, (_, i) => i),
		rows: [],
		active: false,
		selected: 0,
	},
	open() {
		const rows = Array.from({ length: 80 }, (_, i) => this.data.selected + i + 1)
		this.setData({ rows }, () => this.setData({ active: true }))
	},
	select(event) {
		const selected = Number(event.currentTarget.dataset.value)
		this.setData({ active: false, rows: [] }, () => this.setData({ selected }))
	},
})
