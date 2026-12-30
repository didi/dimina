import JavaScriptCore
import Testing
import UIKit
import WebKit
@testable import dimina

// These suites share UIApplication windows, the WebView pool, and app-manager
// state. Serializing each child alone still allows it to overlap its siblings,
// starving WebGL's synchronous reply while navigation/teardown runs on main.
@Suite(.serialized)
struct DMPUIIntegrationTests {
    @Test(.bug("https://github.com/didi/dimina/issues/475"), arguments: [false, true])
    @MainActor
    func mediaPreviewsStayInsideTheCard(mixedMedia: Bool) async throws {
        let host = try #require(DMPUIManager.getCurrentWindow()?.rootViewController)
        let card = UIView(frame: CGRect(x: 20, y: 120, width: 350, height: 320))
        let sibling = UIButton(frame: CGRect(x: 20, y: 460, width: 100, height: 44))
        host.view.addSubview(card)
        host.view.addSubview(sibling)
        let config = DMPAppConfig(appName: "Card", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer {
            app.destroy()
            card.removeFromSuperview()
            sibling.removeFromSuperview()
            try? FileManager.default.removeItem(at: folder)
        }
        try installCard(in: folder)
        let launch = DMPLaunchConfig(appEntryPath: "pages/card")
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: launch)
        try #require(opened)
        let page = try #require(app.getNavigator()?.activePageController())
        let env = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: app.getAppId(),
                               webViewId: app.getCurrentWebViewId(), runtimeContainer: app.container)
        try await expectPanel(in: page.getWebView().getWebView(), text: "350x320 350x320 0")
        let path = folder.appendingPathComponent("image.png")
        let image = UIGraphicsImageRenderer(size: CGSize(width: 12, height: 12)).image { ctx in
            UIColor.blue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 12, height: 12))
        }
        try image.pngData()?.write(to: path)
        let presenter = host.topMostViewController()
        try #require(presenter.presentedViewController == nil)
        defer { presenter.presentedViewController?.dismiss(animated: false) }
        let handler = mixedMedia ? MediaUtilityAPI().previewMedia : ImageAPI().previewImage
        let options: [String: Any] = mixedMedia ? ["sources": [["url": path.path]]] : ["urls": [path.path]]
        var result: DMPBridgeCallbackType?
        _ = handler(DMPBridgeParam(value: options), env) { _, type in
            if type != .complete { result = type }
        }
        let deadline = Date().addingTimeInterval(10)
        while result == nil && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        try #require(result == .success)
        #expect(presenter.presentedViewController == nil)
        let preview = try #require(page.children.first { $0 is DMPImagePreviewViewController || $0 is UIPageViewController })
        #expect(preview.view.isDescendant(of: card))
        card.frame.size = CGSize(width: 280, height: 260)
        card.layoutIfNeeded()
        preview.view.layoutIfNeeded()
        #expect(preview.view.bounds.size == card.bounds.size)
        #expect(host.view.hitTest(sibling.center, with: nil) === sibling)
        let close = try #require(preview.view.subviews.compactMap { $0 as? UIButton }.first)
        close.sendActions(for: .touchUpInside)
        #expect(preview.parent == nil)
        #expect(preview.view.superview == nil)
        #expect(page.view.isDescendant(of: card))
        try await app.closeMiniProgram()
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedWindowFollowsHostLayout() async throws {
        let window = try #require(DMPUIManager.getCurrentWindow())
        let host = try #require(window.rootViewController)
        let card = UIView(frame: CGRect(x: 20, y: 120, width: 350, height: 320))
        host.view.addSubview(card)
        defer { card.removeFromSuperview() }
        let sibling = UIButton(frame: CGRect(x: 20, y: 460, width: 100, height: 44))
        host.view.addSubview(sibling)
        defer { sibling.removeFromSuperview() }
        let config = DMPAppConfig(appName: "Card", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        defer { app.destroy() }
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer { try? FileManager.default.removeItem(at: folder) }
        try installCard(in: folder)
        let launch = DMPLaunchConfig(appEntryPath: "pages/card")
        let invalid = await app.launchEmbedded(in: UIView(), parent: host, launchConfig: launch)
        #expect(!invalid)
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: launch)
        try #require(opened)
        let duplicate = await app.launchEmbedded(in: card, parent: host, launchConfig: launch)
        #expect(!duplicate)
        let container = try #require(app.container)
        let navigator = try #require(app.getNavigator())
        let navigation = try #require(navigator.navigationController)
        let page = try #require(navigation.topViewController as? DMPPageController)
        let api = SystemAPI(app: app)
        let env = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: app.getAppId(),
                               webViewId: page.getWebView().getWebViewId(), runtimeContainer: container)
        let params = DMPBridgeParam(value: [:])
        #expect(navigation.view.clipsToBounds)
        #expect(!navigation.view.subviews.contains { $0.accessibilityIdentifier == "dimina.navigation.capsule" })
        let originalStyle = window.overrideUserInterfaceStyle
        page.updateNavigationColor(backgroundColor: .black, textColor: .white, darkStyle: true)
        #expect(window.overrideUserInterfaceStyle == originalStyle)
        let web = page.getWebView().getWebView()
        for size in [CGSize(width: 350, height: 320), CGSize(width: 280, height: 260)] {
            card.bounds.size = size
            card.layoutIfNeeded()
            navigation.view.layoutIfNeeded()
            page.view.layoutIfNeeded()
            #expect(page.view.bounds.size == size)
            #expect(host.view.hitTest(sibling.center, with: nil) === sibling)
            // Test real load and both JS callbacks, including UIKit inserting
            // the child after the parent has already appeared.
            let expected = size.width == 350 ? "350x320 350x320 0" : "350x320 280x260 1"
            try await expectPanel(in: web, text: expected)
            let metrics = try await web.evaluateJavaScript("""
                [innerWidth, innerHeight, parseFloat(getComputedStyle(document.documentElement).fontSize),
                 document.querySelector('.panel').offsetWidth, document.querySelector('.panel').offsetHeight]
                """) as? [Double]
            let expectedMetrics: [Double] = [Double(size.width), Double(size.height), 16, Double(size.width) - 32, 160]
            #expect(try #require(metrics) == expectedMetrics)
            for handler in [api.getWindowInfo, api.getSystemInfoSync, api.getSystemInfo] {
                let info = try #require((handler(params, env, nil) as? DMPSyncResult)?.value as? [String: Any])
                #expect(info["windowWidth"] as? CGFloat == size.width)
                #expect(info["windowHeight"] as? CGFloat == size.height)
                #expect(info["statusBarHeight"] as? CGFloat == 0)
                #expect(info["screenWidth"] as? CGFloat == window.screen.bounds.width)
                let safe = try #require(info["safeArea"] as? [String: Any])
                #expect(safe["top"] as? CGFloat == 0)
                #expect(safe["right"] as? CGFloat == size.width)
                #expect(safe["bottom"] as? CGFloat == size.height)
            }
            var asyncInfo: DMPMap?
            _ = api.getSystemInfoAsync(params, env) { info, type in
                if type == .success { asyncInfo = info }
            }
            #expect(asyncInfo?.get("windowWidth") as? CGFloat == size.width)
        }
        let input = UITextField(frame: sibling.frame)
        host.view.addSubview(input)
        #expect(input.becomeFirstResponder())
        _ = KeyboardAPI().hideKeyboard(params, env, nil)
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        #expect(input.isFirstResponder)
        input.resignFirstResponder()
        input.removeFromSuperview()

        let interaction = InteractionAPI()
        _ = interaction.showLoading(DMPBridgeParam(value: ["title": "Loading", "mask": true]), env, nil)
        for _ in 0..<3 {
            await withCheckedContinuation { continuation in
                DispatchQueue.main.async { continuation.resume() }
            }
        }
        let overlay = try #require(navigation.view.subviews.first {
            $0.accessibilityIdentifier == "dimina.embedded.overlay"
        })
        #expect(overlay.bounds.size == card.bounds.size)
        #expect(overlay.isUserInteractionEnabled)
        #expect(host.view.hitTest(sibling.center, with: nil) === sibling)
        _ = interaction.hideLoading(params, env, nil)
        // Model an early push while the first page's domReady is still queued.
        let original = try #require(navigator.getTopPageRecord())
        original.embeddedDomReady = false
        await navigator.navigateTo(to: "pages/detail/index", animated: false)
        #expect(navigation.viewControllers.count == 2)
        _ = DMPChannelProxy.messageHandler(type: "domReady", body: DMPMap(["bridgeId": original.webViewId]),
                                           target: "container", app: app)
        let deadline = Date().addingTimeInterval(5)
        while !original.embeddedDomReady && Date() < deadline { await Task.yield() }
        try #require(original.embeddedDomReady)
        let detail = try #require(navigator.getTopPageRecord())
        let detailDeadline = Date().addingTimeInterval(15)
        while !detail.embeddedDomReady && Date() < detailDeadline { try await Task.sleep(nanoseconds: 10_000_000) }
        try #require(detail.embeddedDomReady)
        card.bounds.size = CGSize(width: 350, height: 320)
        card.layoutIfNeeded()
        navigator.navigateBack(animated: false)
        #expect(navigation.topViewController === page)
        try await expectPanel(in: web, text: "350x320 350x320 2")
        try await app.closeMiniProgram()
        #expect(navigation.parent == nil)
        #expect(!page.getWebView().poolState.isInUse)
        #expect(card.subviews.isEmpty)
        #expect(card.superview === host.view)
    }

    @MainActor
    private func expectPanel(in web: WKWebView, text: String) async throws {
        let deadline = Date().addingTimeInterval(15)
        var label = ""
        repeat {
            label = (try? await web.evaluateJavaScript("document.querySelector('.panel')?.innerText") as? String) ?? ""
            if label == text { return }
            try await Task.sleep(nanoseconds: 50_000_000)
        } while Date() < deadline
        try #require(label == text, "Expected \(text), found \(label)")
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedSourceSheetsAndSuspendedCallsStayWithTheirOwner() async throws {
        let host = try #require(DMPUIManager.getCurrentWindow()?.rootViewController)
        let card = UIView(frame: CGRect(x: 20, y: 120, width: 280, height: 260))
        host.view.addSubview(card)
        let config = DMPAppConfig(appName: "Card", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer {
            app.destroy()
            card.removeFromSuperview()
            try? FileManager.default.removeItem(at: folder)
        }
        try installCard(in: folder)
        let launch = DMPLaunchConfig(appEntryPath: "pages/card")
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: launch)
        try #require(opened)
        let navigation = try #require(app.getNavigator()?.navigationController as? DMPEmbeddedNavigationController)
        let page = try #require(navigation.currentPage)
        let env = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: app.getAppId(),
                               webViewId: app.getCurrentWebViewId(), runtimeContainer: app.container)
        try await expectPanel(in: page.getWebView().getWebView(), text: "280x260 280x260 0")
        func drain() async {
            await withCheckedContinuation { continuation in
                DispatchQueue.main.async { continuation.resume() }
            }
        }
        func overlays() -> [UIView] {
            navigation.view.subviews.filter { $0.accessibilityIdentifier == "dimina.embedded.overlay" }
        }
        var cancellations = 0
        for request in [ImageAPI().chooseImage, VideoAPI().chooseVideo, VideoAPI().chooseMedia] {
            _ = request(DMPBridgeParam(value: [:]), env) { _, type in
                if type == .fail { cancellations += 1 }
            }
            await drain()
            #expect(overlays().count == 1)
            #expect(overlays().first?.bounds.size == card.bounds.size)
            try await app.hideMiniProgram()
            #expect(overlays().isEmpty)
            // A hidden owner's asynchronous call must never show a window.
            _ = InteractionAPI().showLoading(DMPBridgeParam(value: ["title": "Hidden", "mask": true]), env, nil)
            await drain()
            await app.launch(launchConfig: launch)
            #expect(overlays().isEmpty)
        }
        #expect(cancellations == 3)
        try await app.closeMiniProgram()
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedCardsHaveIndependentSizesAndLifetimes() async throws {
        let window = try #require(DMPUIManager.getCurrentWindow())
        let host = try #require(window.rootViewController)
        let first = UIView(frame: CGRect(x: 20, y: 90, width: 280, height: 260))
        let second = UIView(frame: CGRect(x: 20, y: 380, width: 350, height: 320))
        host.view.addSubview(first)
        host.view.addSubview(second)
        defer {
            first.removeFromSuperview()
            second.removeFromSuperview()
        }
        let manager = DMPAppManager.sharedInstance()
        let a = manager.appWithConfig(appConfig: DMPAppConfig(appName: "First", appId: UUID().uuidString))
        let b = manager.appWithConfig(appConfig: DMPAppConfig(appName: "Second", appId: UUID().uuidString))
        let folders = [a, b].map { URL(fileURLWithPath: DMPSandboxManager.appBundlePath($0.getAppId())) }
        defer {
            a.destroy()
            b.destroy()
            for folder in folders { try? FileManager.default.removeItem(at: folder) }
        }
        for folder in folders { try installCard(in: folder) }
        let launch = DMPLaunchConfig(appEntryPath: "pages/card")
        let openedFirst = await a.launchEmbedded(in: first, parent: host, launchConfig: launch)
        try #require(openedFirst)
        let overlap = await b.launchEmbedded(in: first, parent: host, launchConfig: launch)
        try #require(!overlap)
        let openedSecond = await b.launchEmbedded(in: second, parent: host, launchConfig: launch)
        try #require(openedSecond)
        let webA = try #require(a.getNavigator()?.activePageController()?.getWebView().getWebView())
        let webB = try #require(b.getNavigator()?.activePageController()?.getWebView().getWebView())
        try await expectPanel(in: webA, text: "280x260 280x260 0")
        try await expectPanel(in: webB, text: "350x320 350x320 0")
        first.frame.size = CGSize(width: 300, height: 250)
        first.layoutIfNeeded()
        try await expectPanel(in: webA, text: "280x260 300x250 1")
        // Exercise an actual animated UIKit pop on screen while the other
        // card owns a transaction. Detached navigation stacks can reject it.
        let navigator = try #require(a.getNavigator())
        let navigation = try #require(navigator.navigationController)
        await navigator.navigateTo(to: "pages/detail/index", animated: false)
        try #require(navigation.viewControllers.count == 2)
        let detail = try #require(navigator.getTopPageRecord())
        let deadline = Date().addingTimeInterval(15)
        while !detail.embeddedDomReady && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        try #require(detail.embeddedDomReady)
        try await manager.withMiniProgramOperation(for: b) {
            let env = DMPBridgeEnv(appIndex: a.getAppIndex(), appId: a.getAppId(), webViewId: detail.webViewId,
                                   runtimeContainer: a.container)
            let result: String? = await withCheckedContinuation { continuation in
                _ = RouteAPI().navigateBack(DMPBridgeParam(value: [:]), env) { value, type in
                    if type == .complete { continuation.resume(returning: value.get("errMsg") as? String) }
                }
            }
            #expect(result == "navigateBack:ok")
            #expect(navigation.viewControllers.count == 1)
        }
        let transitionDeadline = Date().addingTimeInterval(5)
        while navigation.transitionCoordinator != nil && Date() < transitionDeadline {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        try #require(navigation.transitionCoordinator == nil)
        try await expectPanel(in: webA, text: "280x260 300x250 1")
        try await a.closeMiniProgram()
        #expect(first.subviews.isEmpty)
        #expect(webB.isDescendant(of: second))
        try await expectPanel(in: webB, text: "350x320 350x320 0")
        try await b.hideMiniProgram()
        second.frame.size = CGSize(width: 280, height: 260)
        second.layoutIfNeeded()
        await b.launch(launchConfig: launch)
        try await expectPanel(in: webB, text: "350x320 280x260 1")
        try await b.closeMiniProgram()
        #expect(second.subviews.isEmpty)
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedDetailCanResizeToThePreviousTabViewport() async throws {
        let host = try #require(DMPUIManager.getCurrentWindow()?.rootViewController)
        let card = UIView(frame: CGRect(x: 16, y: 120, width: 350, height: 320))
        host.view.addSubview(card)
        let config = DMPAppConfig(appName: "Tabs", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer {
            app.destroy()
            card.removeFromSuperview()
            try? FileManager.default.removeItem(at: folder)
        }
        try installCard(in: folder, withTabs: true)
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: DMPLaunchConfig(appEntryPath: "pages/card"))
        try #require(opened)
        let navigator = try #require(app.getNavigator())
        let tab = try #require(navigator.currentTabBarContainer()?.currentPageController)
        let deadline = Date().addingTimeInterval(15)
        while navigator.getTopPageRecord()?.embeddedDomReady != true && Date() < deadline {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        try #require(navigator.getTopPageRecord()?.embeddedDomReady == true)
        card.frame.size.height = 300
        card.layoutIfNeeded()
        let tabSize = tab.view.bounds.size
        try #require(tabSize.width == 350 && (249 ... 251).contains(tabSize.height))
        await navigator.navigateTo(to: "pages/detail/index", animated: false)
        let detail = try #require(navigator.activePageController())
        let web = detail.getWebView().getWebView()
        try await expectPanel(in: web, text: "300 0 0")
        card.frame.size = tabSize
        card.layoutIfNeeded()
        try await expectPanel(in: web, text: "\(Int(tabSize.height)) 1 1")
        try await app.closeMiniProgram()
        #expect(!detail.getWebView().poolState.isInUse)
        #expect(!tab.getWebView().poolState.isInUse)
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedKeyboardHeightFollowsOnlyTheFocusedTab() async throws {
        let window = try #require(DMPUIManager.getCurrentWindow())
        let host = try #require(window.rootViewController)
        let card = UIView(frame: CGRect(x: 16, y: 90, width: 350, height: 320))
        let sibling = UITextField(frame: CGRect(x: 16, y: 420, width: 200, height: 36))
        host.view.addSubview(card)
        host.view.addSubview(sibling)
        let config = DMPAppConfig(appName: "Keyboard", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer {
            sibling.removeFromSuperview()
            app.destroy()
            card.removeFromSuperview()
            try? FileManager.default.removeItem(at: folder)
        }
        try installCard(in: folder, withTabs: true)
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: DMPLaunchConfig(appEntryPath: "pages/card"))
        try #require(opened)
        let navigator = try #require(app.getNavigator())
        let service = try #require(app.service)

        func currentTab() async throws -> DMPPageController {
            let deadline = Date().addingTimeInterval(15)
            while navigator.getTopPageRecord()?.embeddedDomReady != true && Date() < deadline {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            try #require(navigator.getTopPageRecord()?.embeddedDomReady == true)
            return try #require(navigator.currentTabBarContainer()?.currentPageController)
        }
        func heights() async -> String? {
            await service.drainPendingContainerMessages()
            return await service.evaluateScript("JSON.stringify(globalThis.__heights)")?.toString()
        }
        // Use a real UIKit first responder inside each WKWebView and inject
        // frame notifications independent of the simulator's hardware keyboard.
        func focus(_ tab: DMPPageController) throws -> UITextField {
            let field = UITextField(frame: CGRect(x: 8, y: 8, width: 200, height: 36))
            tab.getWebView().getWebView().addSubview(field)
            try #require(field.becomeFirstResponder())
            return field
        }
        func change(_ tab: DMPPageController, overlap: CGFloat, local: Bool = true) {
            let bounds = tab.view.bounds
            let frame = CGRect(x: 0, y: bounds.height - overlap, width: bounds.width, height: 200)
            NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: window.screen,
                                            userInfo: [UIResponder.keyboardIsLocalUserInfoKey: local,
                                                       UIResponder.keyboardFrameEndUserInfoKey: tab.view.convert(frame, to: window.screen.coordinateSpace)])
        }
        let first = try await currentTab()
        _ = await service.evaluateScript("""
            globalThis.__heights = []
            wx.onKeyboardHeightChange(({height}) => globalThis.__heights.push(height))
            """)
        let initial = await heights()
        try #require(initial == "[]")
        let firstInput = try focus(first)
        defer { firstInput.removeFromSuperview() }
        change(first, overlap: 72)
        change(first, overlap: 72)
        change(first, overlap: 19, local: false)
        NotificationCenter.default.post(name: UIResponder.keyboardWillHideNotification, object: window.screen)
        NotificationCenter.default.post(name: UIResponder.keyboardWillHideNotification, object: window.screen)
        change(first, overlap: 53)
        // Enqueue the observation on the same JS queue as the notifications
        // before yielding to UIKit's next, hardware-dependent keyboard frame.
        service.getEngine().enqueueScript("globalThis.__beforeSwitch = JSON.stringify(globalThis.__heights)")
        let switched = await navigator.switchTab(to: "pages/other", animated: false)
        try #require(switched)
        let second = try await currentTab()
        try #require(first !== second && first.view.isHidden)
        let firstEvents = await service.evaluateScript("globalThis.__beforeSwitch")?.toString()
        #expect(firstEvents == "[72,0,53]")
        let switchEvents = await heights()
        #expect(switchEvents == "[72,0,53,0]")
        let secondInput = try focus(second)
        defer { secondInput.removeFromSuperview() }
        change(second, overlap: 41)
        change(second, overlap: 0)
        change(second, overlap: 28)
        try #require(sibling.becomeFirstResponder())
        change(second, overlap: 60)
        let allEvents = await heights()
        #expect(allEvents == "[72,0,53,0,41,0,28,0]")
        #expect(sibling.isFirstResponder)
        try await app.closeMiniProgram()
        #expect(sibling.isFirstResponder)
    }

    // A minimal offline package. Keep the test independent of a Node installation.
    private func installCard(in folder: URL, withTabs: Bool = false) throws {
        let main = folder.appendingPathComponent("main")
        try FileManager.default.createDirectory(at: main, withIntermediateDirectories: true)
        let tabConfig = #","tabBar":{"list":[{"pagePath":"pages/card","text":"Card"},{"pagePath":"pages/other","text":"Other"}]}"#
        let detail = withTabs ? """
            {
              data: {pageEvents: 0, windowEvents: 0},
              onLoad() {
                this.setData({height: Math.floor(wx.getWindowInfo().windowHeight)})
                wx.onWindowResize(() => this.setData({windowEvents: this.data.windowEvents + 1}))
              },
              onResize() {
                this.setData({height: Math.floor(wx.getWindowInfo().windowHeight), pageEvents: this.data.pageEvents + 1})
              }
            }
            """ : "{}"
        let files = [
            "app-config.json": #"{"app":{"pages":["pages/card","pages/detail/index","pages/other"]\#(withTabs ? tabConfig : "")},"modules":{}}"#,
            "app.css": "",
            "logic.js": """
                modDefine("app", () => App({onLaunch() {
                  const w = wx.getWindowInfo()
                  this.first = w.windowWidth + 'x' + w.windowHeight
                }}))
                modDefine("pages/card", () => Page({
                  data: {events: 0},
                  onLoad() {
                    this.setData({first: getApp().first, current: getApp().first})
                    wx.onWindowResize(() => this.setData({events: this.data.events + 1}))
                  },
                  onResize() {
                    const w = wx.getSystemInfoSync()
                    this.setData({current: w.windowWidth + 'x' + w.windowHeight})
                  }
                }), {usingComponents: {}})
                modDefine("pages/detail/index", () => Page(\(detail)), {usingComponents: {}})
                modDefine("pages/other", () => Page({}), {usingComponents: {}})
                """,
            "pages_card.css": """
                .card {width:100%; height:20rem; padding:1rem; box-sizing:border-box}
                .panel {width:100%; height:10rem}
                """,
            "pages_card.js": """
                modDefine("pages/card", () => Module({
                  path:"pages/card", id:"card", usingComponents:{}, pageConfig:{},
                  render: vm => _createVNode("div", {class:"card"}, [
                    _createVNode(_resolveComponent("dd-page-meta"), {"dimina-rpx-unit":"vw", "root-font-size":"16px"}),
                    _createVNode("div", {class:"panel"}, [vm.first, vm.current, vm.events].join(" "))
                  ])
                }))
                """,
            "pages_detail_index.css": "",
            "pages_other.css": "",
            "pages_other.js": """
                modDefine("pages/other", () => Module({
                  path:"pages/other", id:"other", usingComponents:{}, pageConfig:{},
                  render: () => _createVNode("div", null, "Other")
                }))
                """,
            "pages_detail_index.js": """
                modDefine("pages/detail/index", () => Module({
                  path:"pages/detail/index", id:"detail", usingComponents:{}, pageConfig:{},
                  render: vm => _createVNode("div", {class:"panel"}, [vm.height, vm.pageEvents, vm.windowEvents].join(" "))
                }))
                """
        ]
        for (name, contents) in files {
            try contents.write(to: main.appendingPathComponent(name), atomically: true, encoding: .utf8)
        }
    }

    @MainActor private final class CardMap: DMPMapInstance {
        let view = UIView()
        var destroyed = false
        func update(_ props: [String: Any]) throws {}
        func invoke(_ command: String, args: [String: Any], completion: @escaping (Result<[String: Any], Error>) -> Void) {
            completion(.success(["latitude": 30, "longitude": 120]))
        }
        func destroy() { destroyed = true }
    }

    @MainActor private final class CardMaps: DMPMapProvider {
        let supportsLocationPicker = true
        var maps: [CardMap] = []
        func create(events: DMPMapEvents) throws -> any DMPMapInstance {
            let map = CardMap()
            maps.append(map)
            events.ready()
            return map
        }
    }

    @Test(.bug("https://github.com/didi/dimina/issues/475"))
    @MainActor
    func embeddedLocationPickerAndPreviewAreScopedToTheCard() async throws {
        let provider = CardMaps()
        let restore = DMPMapProviders.installForTesting(provider)
        defer { restore() }
        let host = try #require(DMPUIManager.getCurrentWindow()?.rootViewController)
        let card = UIView(frame: CGRect(x: 20, y: 120, width: 350, height: 320))
        host.view.addSubview(card)
        let config = DMPAppConfig(appName: "Map", appId: UUID().uuidString)
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: config)
        let folder = URL(fileURLWithPath: DMPSandboxManager.appBundlePath(app.getAppId()))
        defer {
            app.destroy()
            card.removeFromSuperview()
            try? FileManager.default.removeItem(at: folder)
        }
        try installCard(in: folder)
        let launch = DMPLaunchConfig(appEntryPath: "pages/card")
        let opened = await app.launchEmbedded(in: card, parent: host, launchConfig: launch)
        try #require(opened)
        let page = try #require(app.getNavigator()?.activePageController())
        try await expectPanel(in: page.getWebView().getWebView(), text: "350x320 350x320 0")
        let env = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: app.getAppId(),
                               webViewId: app.getCurrentWebViewId(), runtimeContainer: app.container)
        var pickerCancelled = false
        var previewed = false
        let params = DMPBridgeParam(value: ["latitude": 30, "longitude": 120])
        let choose = try #require(DMPContainerApi.getHandler(for: "chooseLocation"))
        _ = choose(params, env) { _, type in
            if type == .fail { pickerCancelled = true }
        }
        let deadline = Date().addingTimeInterval(10)
        while provider.maps.isEmpty && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        let picker = try #require(provider.maps.first)
        #expect(picker.view.isDescendant(of: card))
        #expect(host.presentedViewController == nil)
        LocationAPI.cancelPicker(owner: app.getAppIndex())
        #expect(pickerCancelled && picker.destroyed)
        #expect(!picker.view.isDescendant(of: card))

        _ = LocationAPI.openLocation(params, env) { _, type in
            if type == .success { previewed = true }
        }
        while !previewed && Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        try #require(previewed && provider.maps.count == 2)
        let preview = provider.maps[1]
        #expect(preview.view.isDescendant(of: card))
        #expect(host.presentedViewController == nil)
        try await app.closeMiniProgram()
        #expect(preview.destroyed)
        #expect(card.subviews.isEmpty)
    }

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
