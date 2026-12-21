Page({
	data: {
		region: ['广东省', '广州市', '海珠区'],
		result: '',
		duration: '',
		values: '',
	},
	selected({ detail }) {
		this.setData({ result: detail.value.join('/') + ' ' + detail.code.join('/') })
	},
	changed({ detail }) {
		this.setData({ duration: typeof detail.value + ' ' + detail.value })
	},
	submitted({ detail }) {
		this.setData({ values: JSON.stringify(detail.value) })
	},
})
