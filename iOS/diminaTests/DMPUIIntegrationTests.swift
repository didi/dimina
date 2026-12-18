import Testing
import UIKit
import WebKit
@testable import dimina

// These suites share UIApplication windows, the WebView pool, and app-manager
// state. Serializing each child alone still allows it to overlap its siblings,
// starving WebGL's synchronous reply while navigation/teardown runs on main.
@Suite(.serialized)
struct DMPUIIntegrationTests {
    @Test(.bug("https://github.com/didi/dimina/issues/451"))
    @MainActor
    func gameWindowInfoMatchesTheVisibleCanvas() throws {
        let window = try #require(DMPUIManager.getCurrentWindow())
        let app = DMPApp(appConfig: DMPAppConfig(appName: "Canvas", appId: "game-window-test"), appIndex: -1)
        let container = DMPContainer(app: app)
        let render = DMPRender(app: app)
        app.render = render
        app.container = container
        let page = render.createWebView(appName: "Canvas")
        let webView = page.getWebView()
        webView.frame = window.bounds
        window.addSubview(webView)
        defer {
            webView.transform = .identity
            webView.removeFromSuperview()
            render.releaseWebView(page)
        }
        let api = SystemAPI(app: app)
        let env = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: app.getAppId(),
                               webViewId: page.getWebViewId(), runtimeContainer: container)
        let params = DMPBridgeParam(value: [:])
        func info(_ handler: DMPBridgeMethodHandler) throws -> [String: Any] {
            let result = handler(params, env, nil) as? DMPSyncResult
            return try #require(result?.value as? [String: Any])
        }

        let regular = try info(api.getWindowInfo)
        let safeHeight = window.bounds.height - window.safeAreaInsets.top - window.safeAreaInsets.bottom
        #expect(regular["windowHeight"] as? CGFloat == safeHeight)
        #expect(regular["screenTop"] as? CGFloat == DMPUIManager.shared.getStatusBarHeight())

        app.setBundleAppConfigForTesting(DMPBundleAppConfig(data: ["app": ["runtimeType": "game"]]))
        let game = try info(api.getSystemInfoSync)
        #expect(game["windowWidth"] as? CGFloat == webView.bounds.width)
        #expect(game["windowHeight"] as? CGFloat == webView.bounds.height)
        #expect(game["screenTop"] as? CGFloat == 0)
        let safeArea = try #require(game["safeArea"] as? [String: Any])
        #expect(safeArea["height"] as? CGFloat == safeHeight)
        #expect(safeArea["top"] as? CGFloat == window.safeAreaInsets.top)

        // A game hosted in a smaller view must use its own viewport on subsequent queries.
        webView.frame = CGRect(x: 0, y: 32, width: 320, height: 480)
        for handler in [api.getWindowInfo, api.getSystemInfoSync, api.getSystemInfo] {
            let resized = try info(handler)
            #expect(resized["windowWidth"] as? CGFloat == 320)
            #expect(resized["windowHeight"] as? CGFloat == 480)
            #expect(resized["screenTop"] as? CGFloat == 32)
        }
        var asyncInfo: DMPMap?
        _ = api.getSystemInfoAsync(params, env) { result, type in
            if type == .success { asyncInfo = result }
        }
        #expect(asyncInfo?.get("windowHeight") as? CGFloat == 480)

        // UIKit converts touches back into the WebView's local coordinate space.
        webView.transform = CGAffineTransform(scaleX: 0.75, y: 0.75)
        let scaled = try info(api.getWindowInfo)
        #expect(scaled["windowWidth"] as? CGFloat == 320)
        #expect(scaled["windowHeight"] as? CGFloat == 480)

        // A pooled WebView can still have the previous page's size before attachment.
        webView.removeFromSuperview()
        let detached = try info(api.getWindowInfo)
        #expect(detached["windowHeight"] as? CGFloat == window.bounds.height)
        #expect(detached["screenTop"] as? CGFloat == 0)
    }
}
