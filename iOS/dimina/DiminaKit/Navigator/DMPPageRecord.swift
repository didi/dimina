//
//  DMPPageRecord.swift
//  dimina
//
//  Created by Lehem on 2025/5/12.
//

public class DMPPageRecord {
    var webViewId: Int
    var fromWebViewId: Int
    var pagePath: String
    var query: [String: Any]?
    var eventChannelId: String?
    var navStyle: [String: Any]?
    /// Set by `wx.hideHomeButton()`; once true the home button stays hidden
    /// for this page instance regardless of the default visibility rule.
    var homeButtonForceHidden: Bool = false
    /// Set by `wx.showNavigationBarLoading()` / `wx.hideNavigationBarLoading()`.
    var navigationBarLoading: Bool = false
    var embeddedDomReady = false
    var statusBarVisible: Bool?
    /// Set by `wx.enableAlertBeforeUnload({ message })` / cleared by `wx.disableAlertBeforeUnload()`.
    var alertBeforeUnloadMessage: String? = nil
//    var pageStyle: DMPPageStyle?

    init(webViewId: Int, fromWebViewId: Int, pagePath: String) {
        self.pagePath = pagePath
        self.webViewId = webViewId
        self.fromWebViewId = fromWebViewId
    }
}
