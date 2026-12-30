Page({
  onLoad() {
    this.setData({ width: wx.getWindowInfo().windowWidth })
  },

  onResize(event) {
    this.setData({ width: event.size.windowWidth })
  },

  back() {
    wx.navigateBack()
  }
})
