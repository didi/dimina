//
//  DMPContainer.swift
//  dimina
//
//  Created by Lehem on 2025/4/23.
//

import Foundation
import ObjectiveC
import UIKit

enum ResourceLoadType: Int {
    case initial = 0
    case serviceLoaded = 1
    case renderLoaded = 2
    case allLoaded = 3
}

public class DMPContainer {
    // MARK: - Properties
    private weak var app: DMPApp?
    // A closing runtime can still receive callbacks after its navigator detaches.
    // Keep it from falling back to a global window during that interval.
    let isEmbedded: Bool
    private var loadStatusMap: [Int: ResourceLoadType] = [:]
    var isNavigating: Bool = false
    let networkTransfers = NetworkTransferTasks()
    private var windowResizeCallback: DMPBridgeCallback?
    private var lastWindowSize: CGSize?

    /// 宿主注册的第三方扩展模块，key = moduleName
    var extModules: [String: DMPExtModuleHandler] = [:]

    /// extOnBridge 持续订阅的取消函数，key = "${module}_${event}"
    private var extSubscriptions: [String: () -> Void] = [:]

    // MARK: - Initialization
    public init(app: DMPApp? = nil) {
        self.app = app
        isEmbedded = app?.getNavigator()?.isEmbedded == true
    }

    // MARK: - Ext Module Management

    /// 注册第三方扩展模块
    func registerExtModule(_ moduleName: String, handler: @escaping DMPExtModuleHandler) {
        extModules[moduleName] = handler
    }

    /// 取消所有持续订阅（小程序销毁时调用）
    func clearExtSubscriptions() {
        extSubscriptions.values.forEach { $0() }
        extSubscriptions.removeAll()
    }

    // MARK: - Public Methods
    public func getApp() -> DMPApp? {
        return app
    }

    public func resetStatus() {
        isNavigating = false
    }

    /// Clear state owned by the current mini-program runtime while keeping
    /// host-registered extension modules available for the next launch.
    func resetForReload() {
        windowResizeCallback = nil
        lastWindowSize = nil
        clearExtSubscriptions()
        networkTransfers.dispose()
        loadStatusMap.removeAll()
        isNavigating = false
    }

    // MARK: - Resource Management
    func hasLoadResource(webViewId: Int, type: ResourceLoadType) {
        let status = loadStatusMap[webViewId] ?? .initial
        let newRawValue = status.rawValue | type.rawValue
        loadStatusMap[webViewId] = ResourceLoadType(rawValue: newRawValue) ?? .initial
    }

    func isResourceLoaded(webViewId: Int) -> Bool {
        return loadStatusMap[webViewId] == .allLoaded
    }

    private func createResourceMessage(webViewId: Int, pagePath: String) -> DMPMap {
        guard let app = app,
            let config = app.getBundleAppConfig()
        else { return DMPMap() }

        let root = config.getRootPackage(pagePath: pagePath)
        let launchConfig = app.getCurrentLaunchConfig()
        let body = Self.makeResourceBody(
            webViewId: webViewId,
            appId: app.getAppId(),
            pagePath: pagePath,
            root: root,
            runtimeType: config.runtimeType,
            launchConfig: launchConfig,
            debugEnabled: app.getAppConfig()?.isVConsoleEnabled ?? false
        )
        return DMPMap([
            "type": "loadResource",
            "body": body,
        ])
    }

    static func makeResourceBody(
        webViewId: Int,
        appId: String,
        pagePath: String,
        root: String,
        runtimeType: String = "miniProgram",
        launchConfig: DMPLaunchConfig?,
        debugEnabled: Bool = false
    ) -> [String: Any] {
        var body: [String: Any] = [
            "bridgeId": webViewId,
            "appId": appId,
            "pagePath": pagePath,
            "query": launchConfig?.query ?? [:],
            "root": root,
            "runtimeType": runtimeType,
            "debugEnabled": debugEnabled ? "true" : "false",
            "scene": launchConfig?.scene ?? DMPScene.fromMainEntry.rawValue,
        ]
        if let referrerInfo = launchConfig?.referrerInfo {
            body["referrerInfo"] = referrerInfo
        }
        return body
    }

    func loadResourceService(webViewId: Int, pagePath: String) async {
        guard let app = app else { return }
        DMPRuntimeDiagnostics.shared.launch("resource-load-start", appId: app.getAppId(),
                                            pagePath: pagePath, bridgeId: String(webViewId))
        let message = createResourceMessage(webViewId: webViewId, pagePath: pagePath)
        await app.service?.fromContainerMessage(data: message)
    }

    func loadResourceRender(webViewId: Int, pagePath: String) {
        guard let app = app else { return }
        let message = createResourceMessage(webViewId: webViewId, pagePath: pagePath)
        DMPChannelProxy.containerToRender(msg: message, app: app, webViewId: webViewId)
    }

    // MARK: - Bridge Methods
    @MainActor
    func updateEmbeddedViewport(webViewId: Int, size: CGSize, pageResized: Bool) {
        guard let app, app.container === self, app.getCurrentWebViewId() == webViewId else { return }
        // Opening a full-height detail from a shorter tab sets a new baseline
        // even though the first measurement itself is not a resize.
        let windowResized = lastWindowSize != size
        lastWindowSize = size
        guard pageResized else { return }
        let screen = app.getNavigator()?.navigationController?.view.window?.screen.bounds ?? UIScreen.main.bounds
        let event: [String: Any] = [
            "size": ["windowWidth": size.width, "windowHeight": size.height],
            "deviceOrientation": screen.width > screen.height ? "landscape" : "portrait"
        ]
        // A cached page can need its own onResize after another page already
        // notified the app-wide window listener of the same change.
        if windowResized {
            windowResizeCallback?(DMPMap(event), .success)
        }
        DMPChannelProxy.containerToService(msg: DMPMap([
            "type": "pageResize", "body": ["bridgeId": webViewId, "size": event]
        ]), app: app)
    }

    public func callWebviewBridgeMethod(
        methodName: String, webViewId: Int, params: Any, app: DMPApp
    ) -> Any {
        // TODO: 实现 WebView 桥接方法
        return DMPMap()
    }

    public func callBridgeMethod(
        methodName: String, webViewId: Int, param: DMPBridgeParam, app: DMPApp
    ) -> DMPAPIResult {
        callBridgeMethod(methodName: methodName, webViewId: webViewId, param: param, app: app, extBridge: nil)
    }

    func callBridgeMethod(
        methodName: String, webViewId: Int, param: DMPBridgeParam, app: DMPApp, extBridge: Bool?
    ) -> DMPAPIResult {
        let moduleName = "DMPContainerBridgesModule"
        DMPLogger.debug("Bridge call: module=\(moduleName), method=\(methodName)")
        let diagnostics = DMPRuntimeDiagnostics.shared
        let call = diagnostics.beginCall(methodName, appId: app.getAppId(),
            pagePath: app.render?.getWebView(byId: webViewId)?.getPagePath(), bridgeId: String(webViewId))
        let callback = makeBridgeCallback(param: param) { type in
            let outcome: String
            switch type {
            case .success: outcome = "success"
            case .fail: outcome = "fail"
            case .complete: outcome = "complete"
            }
            diagnostics.recordCall(call, phase: "api-callback", outcome: outcome)
        }

        let env = DMPBridgeEnv(
            appIndex: self.app?.getAppIndex() ?? 0,
            appId: self.app?.getAppId() ?? "",
            webViewId: webViewId,
            runtimeContainer: self
        )

        // Explicit extensions take precedence over standard APIs with the same name.
        if extBridge != true, (methodName == "onWindowResize" || methodName == "offWindowResize"),
           isEmbedded {
            DMPUIManager.readWindow {
                self.windowResizeCallback = methodName == "onWindowResize" ? callback : nil
            }
            return DMPNoneResult()
        }
        if extBridge != true, let handler = DMPContainerApi.getHandler(for: methodName) {
            let result = handler(param, env, callback)
            if result is DMPErrorResult {
                diagnostics.recordCall(call, phase: "api-failed", outcome: "native-error")
            } else if result is DMPSyncResult {
                diagnostics.recordCall(call, phase: "api-returned", outcome: "sync")
            } else if !param.isAsync {
                diagnostics.recordCall(call, phase: "api-returned", outcome: "no-callback")
            }
            return result
        }

        // Legacy calls fall back to module routing only after checking standard APIs.
        let paramMap = param.getMap()
        if extBridge == true || (extBridge == nil && paramMap["module"] != nil) {
            ExtBridgeAPI.handle(
                methodName: methodName,
                param: param,
                env: env,
                callback: callback,
                extModules: extModules
            )
            if !param.isAsync {
                diagnostics.recordCall(call, phase: "api-returned", outcome: "no-callback")
            }
            return DMPNoneResult()
        }

        // 3. extOnBridge / extOffBridge：methodName 格式为 "${module}_${event}"
        if extBridge == nil, let matchedModule = extModules.keys.first(where: { methodName.hasPrefix($0 + "_") }) {
            let event = String(methodName.dropFirst(matchedModule.count + 1))
            let successId = paramMap["success"] as? String ?? ""
            if !successId.isEmpty {
                handleExtOnBridge(
                    module: matchedModule,
                    event: event,
                    eventKey: methodName,
                    successCallbackId: successId
                )
            } else {
                handleExtOffBridge(eventKey: methodName)
            }
            diagnostics.recordCall(call, phase: "api-returned", outcome: "subscription")
            return DMPNoneResult()
        }

        DMPLogger.debug("Bridge invoke error: 未找到方法: \(methodName)")
        diagnostics.recordCall(call, phase: "api-failed", outcome: "unregistered")
        return DMPSyncResult(["error": "未找到方法: \(methodName)"])
    }

    func makeBridgeCallback(
        param: DMPBridgeParam, onEnqueue: ((DMPBridgeCallbackType) -> Void)? = nil
    ) -> DMPBridgeCallback {
        guard param.isAsync else { return { _, _ in } }

        let map = param.getMap()
        let callbackIds = (
            success: map["success"] as? String ?? "",
            fail: map["fail"] as? String ?? "",
            complete: map["complete"] as? String ?? ""
        )
        return { [weak self] args, callbackType in
            guard let self else { return }
            let callbackId: String = {
                switch callbackType {
                case .success: return callbackIds.success
                case .fail: return callbackIds.fail
                case .complete: return callbackIds.complete
                }
            }()
            guard !callbackId.isEmpty else { return }

            let message = DMPMap([
                "type": "triggerCallback",
                "body": [
                    "id": callbackId,
                    "args": args.toDictionary(),
                ],
            ])
            let app = self.getApp()
            DMPChannelProxy.containerToService(msg: message, app: app)
            if app?.service != nil { onEnqueue?(callbackType) }
        }
    }

    /// 处理 extOnBridge：启动持续订阅，保存取消函数
    private func handleExtOnBridge(
        module: String,
        event: String,
        eventKey: String,
        successCallbackId: String
    ) {
        guard let handler = extModules[module] else { return }

        // 若已有相同订阅，先取消旧的
        extSubscriptions.removeValue(forKey: eventKey)?()

        let extCallback = DMPExtCallback(
            onSuccess: { [weak self] result in
                guard let self, let app = self.app else { return }
                let message = DMPMap([
                    "type": "triggerCallback",
                    "body": ["id": successCallbackId, "args": result.toDictionary()],
                ])
                DMPChannelProxy.containerToService(msg: message, app: app)
            },
            onFail: { error in
                DMPLogger.debug("extOnBridge error (\(eventKey)): \(error.toJsonString())")
            }
        )

        let unsubscribe = handler(event, DMPMap(), extCallback)
        if let unsubscribe {
            extSubscriptions[eventKey] = unsubscribe
        }
    }

    /// 处理 extOffBridge：取消持续订阅
    private func handleExtOffBridge(eventKey: String) {
        extSubscriptions.removeValue(forKey: eventKey)?()
        DMPLogger.debug("extOffBridge: cancelled subscription for \(eventKey)")
    }

    // MARK: - Private Methods
    private static func getSubclasses(of baseClass: AnyClass) -> [AnyClass] {
        var count: UInt32 = 0
        guard let classesPtr = objc_copyClassList(&count) else { return [] }
        defer { free(UnsafeMutableRawPointer(classesPtr)) }

        var result: [AnyClass] = []
        let buffer = UnsafeBufferPointer(start: classesPtr, count: Int(count))
        for currentClass in buffer {
            if class_getSuperclass(currentClass) === baseClass {
                result.append(currentClass)
            }
        }
        return result
    }
}
