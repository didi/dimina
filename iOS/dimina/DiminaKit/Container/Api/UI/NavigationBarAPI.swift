//
//  NavigationBarAPI.swift
//  dimina
//
//  Created by DosLin on 2025/5/10.
//

import Foundation
import UIKit

/**
 * UI - Navigation Bar API
 */
public class NavigationBarAPI: DMPContainerApi {
    
    // API method names
    private static let SET_NAVIGATION_BAR_TITLE = "setNavigationBarTitle"
    private static let SET_NAVIGATION_BAR_COLOR = "setNavigationBarColor"
    private static let SHOW_NAVIGATION_BAR_LOADING = "showNavigationBarLoading"
    private static let HIDE_NAVIGATION_BAR_LOADING = "hideNavigationBarLoading"
    private static let HIDE_HOME_BUTTON = "hideHomeButton"
    private static let HIDE_STATUS_BAR = "miniapp.hideStatusBar"
    private static let SHOW_STATUS_BAR = "miniapp.showStatusBar"
    private static let ENABLE_ALERT_BEFORE_UNLOAD = "enableAlertBeforeUnload"
    private static let DISABLE_ALERT_BEFORE_UNLOAD = "disableAlertBeforeUnload"
    
    // Set navigation bar title
    @BridgeMethod(SET_NAVIGATION_BAR_TITLE)
    var setNavigationBarTitle: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        guard let title = param.get("title") as? String else {
            let errorMsg = "\(SET_NAVIGATION_BAR_TITLE):fail missing parameter title"
            DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
            return DMPAsyncResult()
        }
        
        
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        
        guard let navigationController = app?.getNavigator()?.navigationController else {
            let errorMsg = "\(SET_NAVIGATION_BAR_TITLE):fail navigation controller not found"
            DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
            return DMPAsyncResult()
        }
        
        DispatchQueue.main.async {
            if let pageController = navigationController.topViewController as? DMPPageController {
                pageController.updateNavigationTitle(title)
            } else if let tabBarController = navigationController.topViewController as? DMPTabBarContainerController,
                      let pageController = tabBarController.currentPageController {
                pageController.updateNavigationTitle(title)
            } else {
                navigationController.topViewController?.title = title
            }
            
            let result = DMPMap()
            result.set("errMsg", "\(SET_NAVIGATION_BAR_TITLE):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        
        return DMPAsyncResult()
    }
    
    // Set navigation bar color
    @BridgeMethod(SET_NAVIGATION_BAR_COLOR)
    var setNavigationBarColor: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        guard let frontColor = param.get("frontColor") as? String,
              let backgroundColor = param.get("backgroundColor") as? String else {
            let errorMsg = "\(SET_NAVIGATION_BAR_COLOR):fail missing required parameters"
            DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
            return DMPAsyncResult()
        }
        
        guard frontColor == "#ffffff" || frontColor == "#000000" else {
            let errorMsg = "\(SET_NAVIGATION_BAR_COLOR):fail frontColor only supports #ffffff or #000000"
            DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
            return DMPAsyncResult()
        }
        
        let animation = param.getDMPMap(key: "animation")
        let duration = animation?.getInt(key: "duration") ?? 0
        let timingFunc = animation?.getString(key: "timingFunc") ?? "linear"
        
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        
        DispatchQueue.main.async {
            guard let navigationController = app?.getNavigator()?.navigationController,
                  let topViewController = navigationController.topViewController else {
                let errorMsg = "\(SET_NAVIGATION_BAR_COLOR):fail navigation controller not found"
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
                return
            }
            
            let bgColor = DMPUtil.colorFromHexString(backgroundColor) ?? .white
            let textColor = frontColor == "#ffffff" ? UIColor.white : UIColor.black
            
            let appearance = UINavigationBarAppearance()
            appearance.configureWithOpaqueBackground()
            appearance.backgroundColor = bgColor
            appearance.titleTextAttributes = [.foregroundColor: textColor]
            
            let animationDuration = TimeInterval(duration) / 1000.0  // 毫秒转换为秒
            
            let animationOptions: UIView.AnimationOptions = {
                switch timingFunc {
                case "easeIn":
                    return .curveEaseIn
                case "easeOut":
                    return .curveEaseOut
                case "easeInOut":
                    return .curveEaseInOut
                default:
                    return .curveLinear
                }
            }()
            
            UIView.animate(withDuration: animationDuration, delay: 0, options: animationOptions) {
                if let pageController = topViewController as? DMPPageController {
                    pageController.updateNavigationColor(
                        backgroundColor: bgColor,
                        textColor: textColor,
                        darkStyle: frontColor == "#ffffff"
                    )
                } else if let tabBarController = topViewController as? DMPTabBarContainerController,
                          let pageController = tabBarController.currentPageController {
                    pageController.updateNavigationColor(
                        backgroundColor: bgColor,
                        textColor: textColor,
                        darkStyle: frontColor == "#ffffff"
                    )
                } else {
                    // 设置特定于当前控制器的导航栏样式
                    topViewController.navigationItem.standardAppearance = appearance
                    topViewController.navigationItem.scrollEdgeAppearance = appearance
                    topViewController.navigationItem.compactAppearance = appearance
                    topViewController.navigationItem.leftBarButtonItem = app?.getNavigator()?.createBackButton(darkStyle: frontColor == "#ffffff")

                    if #available(iOS 15.0, *) {
                        topViewController.navigationItem.compactScrollEdgeAppearance = appearance
                    }

                    // 设置导航栏按钮颜色
                    navigationController.navigationBar.tintColor = textColor
                    navigationController.navigationBar.setNeedsLayout()
                }
            }
            
            // 保存样式到页面记录，以便页面恢复时使用
            if let pageRecord = app?.getNavigator()?.getTopPageRecord() {
                if pageRecord.navStyle == nil {
                    pageRecord.navStyle = [:]
                }
                var navStyle = pageRecord.navStyle!
                navStyle["navigationBarBackgroundColor"] = backgroundColor
                navStyle["navigationBarTextStyle"] = frontColor == "#ffffff" ? "white" : "black"
                pageRecord.navStyle = navStyle
            }
            
            let result = DMPMap()
            result.set("errMsg", "\(SET_NAVIGATION_BAR_COLOR):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        
        return DMPAsyncResult()
    }

    @BridgeMethod(HIDE_STATUS_BAR)
    var hideStatusBar: DMPBridgeMethodHandler = statusBarHandler(visible: false)

    @BridgeMethod(SHOW_STATUS_BAR)
    var showStatusBar: DMPBridgeMethodHandler = statusBarHandler(visible: true)

    private static func statusBarHandler(visible: Bool) -> DMPBridgeMethodHandler {
        let method = visible ? SHOW_STATUS_BAR : HIDE_STATUS_BAR
        return { _, env, callback in
            let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
            DispatchQueue.main.async {
                guard let app, let navigator = app.getNavigator(),
                      let record = navigator.pageRecord(webViewId: env.webViewId) else {
                    DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(method):fail page not found")
                    return
                }
                record.statusBarVisible = visible
                if navigator.isActiveNavigationOwner(),
                   let page = topPageController(for: app), page.getWebView().getWebViewId() == env.webViewId {
                    page.setNeedsStatusBarAppearanceUpdate()
                    navigator.navigationController?.setNeedsStatusBarAppearanceUpdate()
                }
                DMPContainerApi.invokeSuccess(callback: callback, param: DMPMap(["errMsg": "\(method):ok"]))
            }
            return DMPAsyncResult()
        }
    }

    // Hide the home button for the calling page (wx.hideHomeButton)
    @BridgeMethod(HIDE_HOME_BUTTON)
    var hideHomeButton: DMPBridgeMethodHandler = { param, env, callback in
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)

        DispatchQueue.main.async {
            // The flag lives on the caller's page record (keyed by env.webViewId),
            // so a delayed call from a background page hides that page's own
            // button — never the currently visible page's.
            guard let pageRecord = app?.getNavigator()?.pageRecord(webViewId: env.webViewId) else {
                let errorMsg = "\(HIDE_HOME_BUTTON):fail page not found"
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: errorMsg)
                return
            }
            pageRecord.homeButtonForceHidden = true

            // Refresh the on-screen nav bar only when the caller is the visible
            // page; background pages re-derive it in viewWillAppear.
            let topPageController: DMPPageController? = {
                guard let top = app?.getNavigator()?.navigationController?.topViewController else {
                    return nil
                }
                if let controller = top as? DMPPageController {
                    return controller
                }
                if let tabBarController = top as? DMPTabBarContainerController {
                    return tabBarController.currentPageController
                }
                return nil
            }()
            topPageController?.refreshNavigationBar(ifDisplaying: env.webViewId)

            let result = DMPMap()
            result.set("errMsg", "\(HIDE_HOME_BUTTON):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }

        return DMPAsyncResult()
    }

    @BridgeMethod(SHOW_NAVIGATION_BAR_LOADING)
    var showNavigationBarLoading: DMPBridgeMethodHandler = { _, env, callback in
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        DispatchQueue.main.async {
            guard let pageRecord = app?.getNavigator()?.pageRecord(webViewId: env.webViewId) else {
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(SHOW_NAVIGATION_BAR_LOADING):fail page not found")
                return
            }
            pageRecord.navigationBarLoading = true
            NavigationBarAPI.topPageController(for: app)?.refreshNavigationBar(ifDisplaying: env.webViewId)
            let result = DMPMap()
            result.set("errMsg", "\(SHOW_NAVIGATION_BAR_LOADING):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        return DMPAsyncResult()
    }

    @BridgeMethod(HIDE_NAVIGATION_BAR_LOADING)
    var hideNavigationBarLoading: DMPBridgeMethodHandler = { _, env, callback in
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        DispatchQueue.main.async {
            guard let pageRecord = app?.getNavigator()?.pageRecord(webViewId: env.webViewId) else {
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(HIDE_NAVIGATION_BAR_LOADING):fail page not found")
                return
            }
            pageRecord.navigationBarLoading = false
            NavigationBarAPI.topPageController(for: app)?.refreshNavigationBar(ifDisplaying: env.webViewId)
            let result = DMPMap()
            result.set("errMsg", "\(HIDE_NAVIGATION_BAR_LOADING):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        return DMPAsyncResult()
    }

    @BridgeMethod(ENABLE_ALERT_BEFORE_UNLOAD)
    var enableAlertBeforeUnload: DMPBridgeMethodHandler = { param, env, callback in
        let paramMap = param.getMap()
        guard let message = paramMap.get("message") as? String, !message.isEmpty else {
            let errorMap = DMPMap()
            errorMap.set("errMsg", "\(ENABLE_ALERT_BEFORE_UNLOAD):fail parameter.message should be String")
            DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "parameter.message should be String")
            return DMPAsyncResult()
        }
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        DispatchQueue.main.async {
            guard let pageRecord = app?.getNavigator()?.pageRecord(webViewId: env.webViewId) else {
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(ENABLE_ALERT_BEFORE_UNLOAD):fail page not found")
                return
            }
            pageRecord.alertBeforeUnloadMessage = message
            let result = DMPMap()
            result.set("errMsg", "\(ENABLE_ALERT_BEFORE_UNLOAD):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        return DMPAsyncResult()
    }

    @BridgeMethod(DISABLE_ALERT_BEFORE_UNLOAD)
    var disableAlertBeforeUnload: DMPBridgeMethodHandler = { _, env, callback in
        let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex)
        DispatchQueue.main.async {
            guard let pageRecord = app?.getNavigator()?.pageRecord(webViewId: env.webViewId) else {
                DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(DISABLE_ALERT_BEFORE_UNLOAD):fail page not found")
                return
            }
            pageRecord.alertBeforeUnloadMessage = nil
            let result = DMPMap()
            result.set("errMsg", "\(DISABLE_ALERT_BEFORE_UNLOAD):ok")
            DMPContainerApi.invokeSuccess(callback: callback, param: result)
        }
        return DMPAsyncResult()
    }

    private static func topPageController(for app: DMPApp?) -> DMPPageController? {
        guard let top = app?.getNavigator()?.navigationController?.topViewController else {
            return nil
        }
        if let controller = top as? DMPPageController {
            return controller
        }
        if let tabBarController = top as? DMPTabBarContainerController {
            return tabBarController.currentPageController
        }
        return nil
    }
}
