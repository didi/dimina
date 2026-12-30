//
//  InteractionAPI.swift
//  dimina
//
//  Created by DosLin on 2025/5/10.
//

import Foundation
import UIKit

/**
 * UI - Interaction API
 */
public class InteractionAPI: DMPContainerApi {
    
    // API method names
    private static let SHOW_TOAST = "showToast"
    private static let SHOW_MODAL = "showModal"
    private static let SHOW_LOADING = "showLoading"
    private static let HIDE_TOAST = "hideToast"
    private static let HIDE_LOADING = "hideLoading"
    private static let SHOW_ACTION_SHEET = "showActionSheet"
    
    static func present(_ env: DMPBridgeEnv, onInactive callback: DMPBridgeCallback? = nil,
                        _ action: @escaping @MainActor (DMPEmbeddedNavigationController?) -> Void) {
        let container = env.runtimeContainer
        DispatchQueue.main.async {
            let navigator = container?.getApp()?.getNavigator()
            if let container, container.getApp()?.container !== container { return }
            let card = navigator?.navigationController as? DMPEmbeddedNavigationController
            if env.isEmbedded || card != nil {
                guard let card, card.isPresentedInHost, let navigator, navigator.isActiveNavigationOwner(),
                      env.webViewId <= 0 || navigator.getTopPageRecord()?.webViewId == env.webViewId else {
                    DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "no active page")
                    return
                }
                action(card)
            } else {
                action(nil)
            }
        }
    }

    // Show toast
    @BridgeMethod(SHOW_TOAST)
    var showToast: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        // 获取必需参数
        guard let title = param.get("title") as? String else {
            let errorMap = DMPMap()
            errorMap.set("errMsg", "\(InteractionAPI.SHOW_TOAST):fail title is required")
            DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "title is required")
            return DMPAsyncResult()
        }
        
        // 获取可选参数
        let icon = param.get("icon") as? String ?? "success"
        let duration = param.get("duration") as? Int ?? 1500
        let mask = param.get("mask") as? Bool ?? false
        
        // 在主线程上显示 Toast
        InteractionAPI.present(env) { embedded in
            // 将 icon 参数转换为 ToastType
            var toastType: ToastType = .success
            switch icon {
            case "success":
                toastType = .success
            case "error":
                toastType = .error
            case "loading":
                toastType = .loading
            case "none":
                toastType = .none
            default:
                toastType = .success
            }
            
            // 显示 Toast
            (embedded?.toast ?? ToastManager.shared).showToast(title: title, type: toastType, duration: duration, mask: mask)
        }
        
        // 返回成功响应
        let result = DMPMap()
        result.set("errMsg", "\(InteractionAPI.SHOW_TOAST):ok")
        DMPContainerApi.invokeSuccess(callback: callback, param: result)
        return DMPAsyncResult()
    }
    
    // Show modal
    @BridgeMethod(SHOW_MODAL)
    var showModal: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        // 获取可选参数
        let title = param.get("title") as? String ?? ""
        let content = param.get("content") as? String ?? ""
        let showCancel = param.get("showCancel") as? Bool ?? true
        let cancelText = param.get("cancelText") as? String ?? "取消"
        let cancelColor = param.get("cancelColor") as? String ?? "#000000"
        let confirmText = param.get("confirmText") as? String ?? "确定"
        let confirmColor = param.get("confirmColor") as? String ?? "#576B95"
        let editable = param.get("editable") as? Bool ?? false
        let placeholderText = param.get("placeholderText") as? String ?? ""
        
        // 在主线程上显示对话框
        InteractionAPI.present(env, onInactive: callback) { embedded in
            InteractionAPI.cancelActiveWebViewGesture(env: env)

            // 调用 ModalManager 显示对话框
            (embedded?.modal ?? ModalManager.shared).showModal(
                title: title,
                content: content,
                showCancel: showCancel,
                cancelText: cancelText,
                cancelColor: cancelColor,
                confirmText: confirmText,
                confirmColor: confirmColor,
                editable: editable,
                placeholderText: placeholderText
            ) { isConfirmed, editedContent in
                // 返回结果
                let result = DMPMap()
                result.set("confirm", isConfirmed)
                result.set("cancel", !isConfirmed)
                if editable && isConfirmed {
                    result.set("content", editedContent ?? "")
                }
                result.set("errMsg", "\(InteractionAPI.SHOW_MODAL):ok")
                DMPContainerApi.invokeSuccess(callback: callback, param: result)
            }
        }
        return DMPAsyncResult()
    }

    /// Presenting another window does not retarget an in-flight touch sequence.
    /// Cancel the caller's scroll gesture first so WKWebView cannot continue to
    /// receive move events behind the modal.
    private static func cancelActiveWebViewGesture(env: DMPBridgeEnv) {
        guard let app = DMPAppManager.sharedInstance().getApp(appIndex: env.appIndex),
              let webView = app.render?.getWebView(byId: env.webViewId)?.getWebView() else {
            return
        }

        let scrollView = webView.scrollView
        scrollView.setContentOffset(scrollView.contentOffset, animated: false)

        let wasUserInteractionEnabled = webView.isUserInteractionEnabled
        webView.isUserInteractionEnabled = false
        webView.isUserInteractionEnabled = wasUserInteractionEnabled

        let panGesture = scrollView.panGestureRecognizer
        let wasEnabled = panGesture.isEnabled
        panGesture.isEnabled = false
        panGesture.isEnabled = wasEnabled
    }
    
    // Show loading
    @BridgeMethod(SHOW_LOADING)
    var showLoading: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        // 获取必需参数
        guard let title = param.get("title") as? String else {
            let errorMap = DMPMap()
            errorMap.set("errMsg", "\(InteractionAPI.SHOW_LOADING):fail title is required")
            DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "title is required")
            return DMPAsyncResult()
        }
        
        // 获取可选参数
        let mask = param.get("mask") as? Bool ?? false
        
        // 在主线程上显示加载指示器
        InteractionAPI.present(env) { embedded in
            // 使用 loading 图标，不会自动消失（无限时间）
            (embedded?.toast ?? ToastManager.shared).showToast(title: title, type: .loading, duration: 0, mask: mask)
        }
        
        // 返回成功响应
        let result = DMPMap()
        result.set("errMsg", "\(InteractionAPI.SHOW_LOADING):ok")
        DMPContainerApi.invokeSuccess(callback: callback, param: result)
        return DMPAsyncResult()
    }
    
    // Hide toast
    @BridgeMethod(HIDE_TOAST)
    var hideToast: DMPBridgeMethodHandler = { param, env, callback in
        // 在主线程上隐藏 Toast
        InteractionAPI.present(env) { embedded in
            (embedded?.toast ?? ToastManager.shared).hideToast()
        }
        
        // 返回成功响应
        let result = DMPMap()
        result.set("errMsg", "\(InteractionAPI.HIDE_TOAST):ok")
        DMPContainerApi.invokeSuccess(callback: callback, param: result)
        return DMPAsyncResult()
    }
    
    // Hide loading
    @BridgeMethod(HIDE_LOADING)
    var hideLoading: DMPBridgeMethodHandler = { param, env, callback in
        // 在主线程上隐藏加载指示器
        InteractionAPI.present(env) { embedded in
            // 隐藏加载指示器（使用 ToastManager 的 hideToast 方法）
            (embedded?.toast ?? ToastManager.shared).hideToast()
        }
        
        // 返回成功响应
        let result = DMPMap()
        result.set("errMsg", "\(InteractionAPI.HIDE_LOADING):ok")
        DMPContainerApi.invokeSuccess(callback: callback, param: result)
        return DMPAsyncResult()
    }
    
    // Show action sheet
    @BridgeMethod(SHOW_ACTION_SHEET)
    var showActionSheet: DMPBridgeMethodHandler = { param, env, callback in
        let param = param.getMap()
        // 获取可选参数
        let itemColor = param.get("itemColor") as? String ?? "#000000"
        let alertText = param.get("alertText") as? String
        
        // 获取选项列表
        var itemList: [String] = []
        if let items = param.get("itemList") as? [String] {
            itemList = items
        } else if let items = param.get("itemList") as? [Any] {
            itemList = items.compactMap { item in
                if let str = item as? String {
                    return str
                }
                return nil
            }
        }
        
        // 如果选项列表为空或超过 6 项，返回错误（对齐微信规范）
        if itemList.isEmpty {
            let errorMap = DMPMap()
            errorMap.set("errMsg", "\(InteractionAPI.SHOW_ACTION_SHEET):fail itemList is empty")
            DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "itemList is empty")
            return DMPAsyncResult()
        }
        if itemList.count > 6 {
            let errorMap = DMPMap()
            errorMap.set("errMsg", "\(InteractionAPI.SHOW_ACTION_SHEET):fail parameter error: itemList should not be large than 6")
            DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "parameter error: itemList should not be large than 6")
            return DMPAsyncResult()
        }
        
        // 在主线程上显示操作表
        InteractionAPI.present(env, onInactive: callback) { embedded in
            // 调用 ActionSheetManager 显示操作表
            (embedded?.actionSheet ?? ActionSheetManager.shared).showActionSheet(
                itemList: itemList,
                itemColor: itemColor,
                alertText: alertText
            ) { selectedIndex in
                if selectedIndex < 0 {
                    let errorMap = DMPMap()
                    errorMap.set("errMsg", "\(InteractionAPI.SHOW_ACTION_SHEET):fail cancel")
                    DMPContainerApi.invokeFailure(callback: callback, param: errorMap, errMsg: "cancel")
                    return
                }
                // 返回结果
                let result = DMPMap()
                result.set("tapIndex", selectedIndex)
                result.set("errMsg", "\(InteractionAPI.SHOW_ACTION_SHEET):ok")
                DMPContainerApi.invokeSuccess(callback: callback, param: result)
            }
        }
        return DMPAsyncResult()
    }
    
}
