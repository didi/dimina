import UIKit

public class DMPUIManager {
    public static let shared = DMPUIManager()

    private init() {}

    // The synchronous bridge also runs on the JavaScriptCore thread.
    static func readWindow<T>(_ read: () -> T) -> T {
        Thread.isMainThread ? read() : DispatchQueue.main.sync(execute: read)
    }

    public func getStatusBarHeight() -> CGFloat {
        if #available(iOS 13.0, *) {
            if let statusBarManager = DMPUIManager.getCurrentWindow()?.windowScene?.statusBarManager
            {
                return statusBarManager.statusBarFrame.height
            }
        }
        return UIApplication.shared.statusBarFrame.height
    }

    public func getSafeAreaInsets() -> UIEdgeInsets {
        return DMPUIManager.getCurrentWindow()?.safeAreaInsets ?? .zero
    }

    public func getDeviceDisplayInfo() -> [String: Any] {
        getDeviceDisplayInfo(gameView: nil)
    }

    func getDeviceDisplayInfo(gameView: UIView?) -> [String: Any] {
        let window = gameView?.window ?? DMPUIManager.getCurrentWindow()
        let screen = window?.screen ?? UIScreen.main
        let screenBounds = screen.bounds
        let windowBounds = window?.bounds ?? screenBounds
        let screenScale = screen.scale

        let safeAreaInsets = window?.safeAreaInsets ?? .zero

        // 上屏 Canvas 铺满小游戏的 WebView，触摸坐标也相对于该视口。
        // 安全区描述屏幕遮挡，不能再从游戏的可绘制高度中扣除。
        let safeHeight = max(windowBounds.height - safeAreaInsets.top - safeAreaInsets.bottom, 0)
        let gameViewport = gameView.map { view in
            guard view.window != nil, !view.bounds.isEmpty else { return windowBounds }
            // 宿主过渡动画可能缩放整个视图，尺寸仍以 WebView 内部的逻辑点为准。
            let origin = view.convert(view.bounds.origin, to: window)
            return CGRect(origin: origin, size: view.bounds.size)
        }

        let statusBarHeight = window?.windowScene?.statusBarManager?.statusBarFrame.height ?? getStatusBarHeight()

        let safeArea: [String: Any] = [
            "left": safeAreaInsets.left,
            "right": windowBounds.width - safeAreaInsets.right,
            "top": safeAreaInsets.top,
            "bottom": windowBounds.height - safeAreaInsets.bottom,
            "width": max(windowBounds.width - safeAreaInsets.left - safeAreaInsets.right, 0),
            "height": safeHeight,
        ]

        let displayInfo: [String: Any] = [
            "pixelRatio": screenScale,
            "screenWidth": screenBounds.width,
            "screenHeight": screenBounds.height,
            "screenScale": screenScale,
            "windowWidth": gameViewport?.width ?? windowBounds.width,
            "windowHeight": gameViewport?.height ?? safeHeight,
            "statusBarHeight": statusBarHeight,
            "screenTop": gameViewport?.minY ?? statusBarHeight,
            "safeArea": safeArea,
        ]

        return displayInfo
    }

    public func prepareUI() {
        _ = getStatusBarHeight()
        _ = getSafeAreaInsets()
        _ = getDeviceDisplayInfo()
    }

    public func clearCache() {
        // 动态窗口信息不再缓存。保留该方法兼容已有调用方。
    }

    // Function to get the current window
    public static func getCurrentWindow() -> UIWindow? {
        if #available(iOS 13.0, *) {
            // Get all connected scenes
            let connectedScenes = UIApplication.shared.connectedScenes
                .filter { $0.activationState == .foregroundActive }

            // First, try to get the foreground active scene
            if let windowScene = connectedScenes.first as? UIWindowScene {
                // Try to get the keyWindow
                if let keyWindow = windowScene.windows.first(where: { $0.isKeyWindow }) {
                    return keyWindow
                }
                // If there is no keyWindow, return the first window
                if let firstWindow = windowScene.windows.first {
                    return firstWindow
                }
            }

            // If there is no foreground active scene, try to get any available scene
            if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
                let firstWindow = windowScene.windows.first
            {
                return firstWindow
            }

            return nil
        } else {
            // For versions before iOS 13
            return UIApplication.shared.keyWindow
        }
    }

    @MainActor
    public static func updateWindowStyle(isDarkTheme: Bool) {
        if let window = DMPUIManager.getCurrentWindow() {
            window.overrideUserInterfaceStyle = isDarkTheme ? .dark : .light
        }
    }

}
