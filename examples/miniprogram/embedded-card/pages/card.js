Page({
  data: { taps: 0, events: 0 },

  onLoad() {
    this.setData({ initial: getApp().initialSize })
    this.readViewport()
    if (wx.canIUse('onWindowResize')) {
      this.onWindowChange = () => this.setData({ events: this.data.events + 1 })
      wx.onWindowResize(this.onWindowChange)
    }
  },

  onUnload() {
    if (this.onWindowChange) wx.offWindowResize(this.onWindowChange)
  },

  onResize() {
    this.readViewport()
  },

  readViewport() {
    const { windowWidth, windowHeight } = wx.getSystemInfoSync()
    this.setData({ current: [windowWidth, windowHeight].join(' × ') })
  },

  increment() {
    this.setData({ taps: this.data.taps + 1 })
  },

  detail() {
    wx.navigateTo({ url: '/pages/detail' })
  },

  modal() {
    wx.showModal({ title: '卡片内弹窗', content: '可以继续点击卡片外的原生按钮。' })
  },

  sheet() {
    wx.showActionSheet({ itemList: ['收藏', '分享', '反馈'] })
  }
})
