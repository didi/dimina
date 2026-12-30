//
//  DMPNavigatorCapsuleTests.swift
//  diminaTests
//

import CoreImage
import CoreLocation
import UIKit
import XCTest
@testable import dimina

@MainActor
final class DMPNavigatorCapsuleTests: XCTestCase {
    func testOpenMapAppRoutesKeepCoordinatesAndMatchVendorPOIIDs() throws {
        let destination = "北京 A&B+C"
        let request = try DMPMapAppRequest([
            "destination": destination, "latitude": 0, "longitude": 116.25,
            "preferApplication": "baidu", "poiId": ["amap": "AMAP-1", "baidu": "BAIDU-2"],
        ])
        let routes = request.routes(sourceName: "Host", bundleIdentifier: "com.example.host")
        XCTAssertEqual(routes.map(\.application), [.baidu, .amap])
        let first = try XCTUnwrap(routes.first)
        let second = try XCTUnwrap(routes.dropFirst().first)
        guard case .appURL(let baidu) = first.target, case .appURL(let amap) = second.target else {
            return XCTFail("Expected two vendor URL targets")
        }
        let baiduItems = try XCTUnwrap(URLComponents(url: baidu, resolvingAgainstBaseURL: false)?.queryItems)
        let amapItems = try XCTUnwrap(URLComponents(url: amap, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(baiduItems.first { $0.name == "coord_type" }?.value, "gcj02")
        XCTAssertEqual(baiduItems.first { $0.name == "destination" }?.value, "name:\(destination)|latlng:0.0,116.25")
        XCTAssertEqual(baiduItems.first { $0.name == "destination_uid" }?.value, "BAIDU-2")
        XCTAssertEqual(amapItems.first { $0.name == "dev" }?.value, "0")
        XCTAssertEqual(amapItems.first { $0.name == "dname" }?.value, destination)
        XCTAssertEqual(amapItems.first { $0.name == "did" }?.value, "AMAP-1")
        XCTAssertTrue(amap.absoluteString.contains("%2B"))
    }

    func testOpenMapAppOffersAppleOnlyWithValidatedWGS84() throws {
        let request = try DMPMapAppRequest([
            "destination": "Test", "latitude": 39.1, "longitude": 116.2, "preferApplication": "apple",
        ])
        XCTAssertEqual(request.routes(sourceName: "Host", bundleIdentifier: "com.example.host").map(\.application), [.amap, .baidu])
        let unconvertible = request.wgs84Coordinate { _ in CLLocationCoordinate2D(latitude: 10, longitude: 10) }
        XCTAssertNil(unconvertible)
        let coordinate = try XCTUnwrap(request.wgs84Coordinate {
            CLLocationCoordinate2D(latitude: $0.latitude + 0.004, longitude: $0.longitude + 0.006)
        })
        XCTAssertEqual(coordinate.latitude, 39.096, accuracy: 0.0000001)
        XCTAssertEqual(coordinate.longitude, 116.194, accuracy: 0.0000001)
        let routes = request.routes(sourceName: "Host", bundleIdentifier: "com.example.host", appleCoordinate: coordinate)
        XCTAssertEqual(routes.first?.application, .apple)
        XCTAssertThrowsError(try DMPMapAppRequest(["destination": "Test", "latitude": true, "longitude": 0]))
    }

    func testLocationCallsStayBoundToTheRuntimeThatReceivedThem() {
        let appId = "location-runtime-\(UUID().uuidString)"
        let app = DMPAppManager.sharedInstance().newAppWithConfig(appConfig: DMPAppConfig(appName: "Location", appId: appId))
        defer { app.destroy() }

        let oldContainer = DMPContainer(app: app)
        app.container = oldContainer
        let oldOwner = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: appId, webViewId: 0, runtimeContainer: oldContainer)
        XCTAssertTrue(LocationAPI.owningApp(for: oldOwner) === app)
        XCTAssertNotNil(app.locationSession(create: true))

        app.notifyRuntimeTeardownHide()
        XCTAssertNil(LocationAPI.owningApp(for: oldOwner))
        XCTAssertNil(app.locationSession(create: false))

        let newContainer = DMPContainer(app: app)
        app.container = newContainer
        let newOwner = DMPBridgeEnv(appIndex: app.getAppIndex(), appId: appId, webViewId: 0, runtimeContainer: newContainer)
        XCTAssertNil(LocationAPI.owningApp(for: oldOwner))
        XCTAssertTrue(LocationAPI.owningApp(for: newOwner) === app)
        XCTAssertNotNil(LocationAPI.owningApp(for: newOwner)?.locationSession(create: true))
    }

    func testContinuousLocationUsesTheMapConverterOnlyWhenAvailableOrRequested() throws {
        let position = CLLocationCoordinate2D(latitude: 30, longitude: 120)
        let provider = LocationCoordinateProvider()
        let withoutProvider = try LocationAPI.converter(for: nil, provider: nil, preferMapCoordinates: true)
        let withProvider = try LocationAPI.converter(for: nil, provider: provider, preferMapCoordinates: true)
        let explicitWGS84 = try LocationAPI.converter(for: "wgs84", provider: provider, preferMapCoordinates: true)
        let explicitGCJ02 = try LocationAPI.converter(for: "gcj02", provider: provider)
        let singlePosition = try LocationAPI.converter(for: nil, provider: provider)

        XCTAssertEqual(try withoutProvider(position).longitude, 120)
        XCTAssertEqual(try withProvider(position).longitude, 121)
        XCTAssertEqual(try explicitWGS84(position).longitude, 120)
        XCTAssertEqual(try explicitGCJ02(position).longitude, 121)
        XCTAssertEqual(try singlePosition(position).longitude, 120)
        XCTAssertThrowsError(try LocationAPI.converter(for: "gcj02", provider: nil, preferMapCoordinates: true))
    }

    private struct LocationCoordinateProvider: DMPMapCoordinateConverter {
        func create(events: DMPMapEvents) throws -> any DMPMapInstance {
            throw DMPMapError("no map instance")
        }

        func coordinateInGCJ02(fromWGS84 coordinate: CLLocationCoordinate2D) throws -> CLLocationCoordinate2D {
            CLLocationCoordinate2D(latitude: coordinate.latitude, longitude: coordinate.longitude + 1)
        }
    }

    private final class NavigationDidShowObserver: NSObject, UINavigationControllerDelegate {
        var onDidShow: ((UIViewController) -> Void)?
        func navigationController(_ navigationController: UINavigationController,
                                  didShow viewController: UIViewController, animated: Bool) {
            onDidShow?(viewController)
        }
    }

    private final class RejectingPopNavigationController: UINavigationController {
        override func popToViewController(_ viewController: UIViewController, animated: Bool) -> [UIViewController]? {
            nil
        }
    }

    func testStatusBarVisibilityFollowsCallingTabAndRestoresOnReturn() async throws {
        _ = NavigationBarAPI()
        let fixture = await makeRoutingFixture(name: "status-bar", bundleConfig: makeTabbedBundleConfig(),
                                               registeredWithManager: true)
        defer { fixture.app.destroy(); destroyRoutingFixture(fixture) }
        let navigator = fixture.navigator
        let launched = await navigator.launch(to: "pages/home/index", animated: false, showsLaunchLoading: false)
        XCTAssertTrue(launched)
        let tabs = try XCTUnwrap(fixture.navigationController.topViewController as? DMPTabBarContainerController)
        let home = try XCTUnwrap(tabs.currentPageController)
        let homeID = home.getWebView().getWebViewId()
        func call(_ name: String, id: Int, fails: Bool = false) async throws {
            let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: name))
            let done = expectation(description: name)
            var types: [DMPBridgeCallbackType] = []
            let env = DMPBridgeEnv(appIndex: fixture.app.getAppIndex(), appId: fixture.app.getAppId(), webViewId: id)
            _ = handler(DMPBridgeParam(value: [:]), env) { result, type in
                types.append(type)
                XCTAssertEqual(result.get("errMsg") as? String, name + (fails ? ":fail page not found" : ":ok"))
                if type == .complete { done.fulfill() }
            }
            await fulfillment(of: [done], timeout: 2)
            XCTAssertEqual(types, [fails ? .fail : .success, .complete])
        }
        XCTAssertFalse(home.prefersStatusBarHidden)
        try await call("miniapp.hideStatusBar", id: homeID)
        XCTAssertTrue(home.prefersStatusBarHidden)
        _ = await navigator.switchTab(to: "pages/settings/index", animated: false)
        XCTAssertEqual(tabs.childForStatusBarHidden?.prefersStatusBarHidden, false)
        try await call("miniapp.hideStatusBar", id: homeID)
        XCTAssertEqual(tabs.childForStatusBarHidden?.prefersStatusBarHidden, false)
        _ = await navigator.switchTab(to: "pages/home/index", animated: false)
        XCTAssertTrue(tabs.childForStatusBarHidden === home)
        XCTAssertTrue(home.prefersStatusBarHidden)
        await navigator.navigateTo(to: "pages/detail/index", animated: false)
        let detail = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
        XCTAssertFalse(detail.prefersStatusBarHidden)
        let detailID = detail.getWebView().getWebViewId()
        navigator.navigateBack(animated: false)
        try await call("miniapp.showStatusBar", id: detailID, fails: true)
        XCTAssertTrue(home.prefersStatusBarHidden)
        try await call("miniapp.showStatusBar", id: homeID)
        XCTAssertFalse(home.prefersStatusBarHidden)
    }

    func testGameStatusBarDefaultsToHidden() async throws {
        for visible in [nil, false, true] as [Bool?] {
            var app: [String: Any] = ["runtimeType": "game", "pages": ["game"]]
            app["showStatusBar"] = visible
            let config = DMPBundleAppConfig(data: ["app": app])
            let fixture = await makeRoutingFixture(name: "game-status-bar", bundleConfig: config)
            defer { destroyRoutingFixture(fixture) }
            _ = await fixture.navigator.launch(to: "game", animated: false, showsLaunchLoading: false)
            let page = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
            XCTAssertEqual(page.prefersStatusBarHidden, visible != true)
        }
    }

    func testPageForegroundUpdatesStatusBarAlongsideCapsule() async throws {
        let fixture = await makeRoutingFixture(name: "navigation-foreground")
        defer { destroyRoutingFixture(fixture) }
        let launched = await fixture.navigator.launch(
            to: "pages/index/index", animated: false, showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        let page = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
        for whiteForeground in [true, false, true] {
            page.updateNavigationColor(
                backgroundColor: whiteForeground ? .darkGray : .white,
                textColor: whiteForeground ? .white : .black,
                darkStyle: whiteForeground
            )
            XCTAssertEqual(page.preferredStatusBarStyle, whiteForeground ? .lightContent : .darkContent)
            XCTAssertEqual(fixture.navigationController.navigationBar.barStyle, whiteForeground ? .black : .default)
        }
        fixture.navigationController.pushViewController(UIViewController(), animated: false)
        page.updateNavigationColor(backgroundColor: .white, textColor: .black, darkStyle: false)
        XCTAssertEqual(page.preferredStatusBarStyle, .darkContent)
        XCTAssertEqual(fixture.navigationController.navigationBar.barStyle, .black,
                       "A hidden page must not recolor the visible page's status bar")
    }

    func testCapsuleForegroundFollowsPageAndPreservesExplicitHostColors() throws {
        let manager = DMPAppManager.sharedInstance()
        let previous = manager.capsuleAppearance
        defer { manager.capsuleAppearance = previous }
        manager.capsuleAppearance = DMPCapsuleAppearance()
        let navigationController = UINavigationController(rootViewController: UIViewController())
        let navigator = DMPNavigator()
        navigator.setup(navigationController: navigationController)
        let capsule = try XCTUnwrap(capsules(in: navigationController.view).first)
        let buttons = capsule.subviews.compactMap { $0 as? UIButton }
        for whiteForeground in [true, false] {
            navigator.updateCapsuleAppearance(whiteForeground: whiteForeground)
            XCTAssertEqual(capsule.backgroundColor, whiteForeground ? UIColor.black.withAlphaComponent(0.15) : UIColor.white.withAlphaComponent(0.6))
            let expected: [UInt8] = whiteForeground ? [255, 255, 255] : [31, 31, 31]
            for button in buttons {
                let image = try XCTUnwrap(button.image(for: .normal))
                let pixel = try renderedPixel(in: image, at: CGPoint(x: 11, y: 11))
                XCTAssertEqual(Array(pixel.prefix(3)), expected)
            }
        }
        manager.capsuleBackgroundColor = .white
        manager.capsuleIconColor = .magenta
        navigator.updateCapsuleAppearance(whiteForeground: true)
        XCTAssertEqual(capsule.backgroundColor, .white)
        for button in buttons {
            let pixel = try renderedPixel(in: XCTUnwrap(button.image(for: .normal)), at: CGPoint(x: 11, y: 11))
            XCTAssertEqual(Array(pixel.prefix(3)), [255, 0, 255])
        }
    }

    func testCapsuleUsesWechatIOSOffsetAndReportsItsRenderedFrame() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        let navigationController = UINavigationController(rootViewController: UIViewController())
        navigationController.setNavigationBarHidden(true, animated: false)
        window.rootViewController = navigationController
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousWindow?.makeKey()
        }
        let navigator = DMPNavigator()
        navigator.setup(navigationController: navigationController)
        window.layoutIfNeeded()
        navigationController.view.layoutIfNeeded()
        let capsule = try XCTUnwrap(capsules(in: navigationController.view).first)
        let rendered = capsule.convert(capsule.bounds, to: window)
        let menu = MenuAPI.getMenuButtonBoundingClientRect()
        let top = max(window.safeAreaInsets.top, DMPUIManager.shared.getStatusBarHeight()) + 4
        XCTAssertEqual(rendered.minY, top, accuracy: 0.5)
        XCTAssertEqual(try XCTUnwrap(menu.get("top") as? CGFloat), rendered.minY, accuracy: 0.5)
        XCTAssertEqual(try XCTUnwrap(menu.get("left") as? CGFloat), rendered.minX, accuracy: 0.5)
        XCTAssertEqual(try XCTUnwrap(menu.get("width") as? CGFloat), rendered.width, accuracy: 0.5)
        XCTAssertEqual(try XCTUnwrap(menu.get("height") as? CGFloat), rendered.height, accuracy: 0.5)
        XCTAssertEqual(DMPMenuButtonLayout.rect(windowWidth: 852, statusBarHeight: 0, safeAreaTop: 0, isLandscape: true).minY, 8)
    }

    func testCompleteReceivesTheSameResultObjectByDefault() {
        let result = DMPMap(["errMsg": "example:ok"])
        var callbacks: [(DMPBridgeCallbackType, DMPMap)] = []

        DMPContainerApi.invokeSuccess(callback: { args, type in
            callbacks.append((type, args))
        }, param: result)

        XCTAssertEqual(callbacks.map(\.0), [.success, .complete])
        XCTAssertTrue(callbacks[0].1 === result)
        XCTAssertTrue(callbacks[1].1 === result)
    }

    func testFileSystemSyncFailureReturnsThrowableBridgeResult() throws {
        _ = DMPContainerApi.create()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.accessSync"))

        let result = handler(
            DMPBridgeParam(value: ["path": "difile://usr/definitely-missing"]),
            DMPBridgeEnv(appIndex: 0, appId: "sync-error-test", webViewId: 0),
            nil
        )

        let errorResult = try XCTUnwrap(result as? DMPErrorResult)
        XCTAssertTrue(errorResult.message.contains("FileSystemManager:fail"))
    }

    func testOpenFileDescriptorsAreOwnerScopedAndClearedWithTheApp() throws {
        _ = DMPContainerApi.create()
        let appId = "file-owner-\(UUID().uuidString)"
        let ownerEnv = DMPBridgeEnv(appIndex: 0, appId: appId, webViewId: 0)
        let otherEnv = DMPBridgeEnv(appIndex: 1, appId: "other-\(appId)", webViewId: 0)
        let filePath = "difile://usr/handle.txt"
        let write = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.writeFileSync"))
        let open = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.openSync"))
        let fstat = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.fstatSync"))
        let unlink = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.unlinkSync"))

        _ = write(DMPBridgeParam(value: ["filePath": filePath, "data": "content", "encoding": "utf8"]), ownerEnv, nil)
        let openResult = try XCTUnwrap(open(
            DMPBridgeParam(value: ["filePath": filePath, "flag": "r"]), ownerEnv, nil
        ) as? DMPSyncResult)
        let fd = try XCTUnwrap(openResult.value as? String)

        XCTAssertTrue(fstat(DMPBridgeParam(value: ["fd": fd]), otherEnv, nil) is DMPErrorResult)
        FileAPI.clearOpenFiles(appId: appId)
        XCTAssertTrue(fstat(DMPBridgeParam(value: ["fd": fd]), ownerEnv, nil) is DMPErrorResult)

        _ = unlink(DMPBridgeParam(value: ["filePath": filePath]), ownerEnv, nil)
    }

    func testGeneratedSaveFilePathsNeverOverwriteEarlierSaves() throws {
        _ = DMPContainerApi.create()
        let appId = "save-file-\(UUID().uuidString)"
        let env = DMPBridgeEnv(appIndex: 0, appId: appId, webViewId: 0)
        let tempPath = "difile://tmp/same-name.txt"
        let write = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.writeFileSync"))
        let save = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.saveFileSync"))
        let read = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.readFileSync"))
        let unlink = try XCTUnwrap(DMPContainerApi.getHandler(for: "FileSystemManager.unlinkSync"))

        _ = write(DMPBridgeParam(value: ["filePath": tempPath, "data": "first", "encoding": "utf8"]), env, nil)
        let first = try XCTUnwrap((save(
            DMPBridgeParam(value: ["tempFilePath": tempPath]), env, nil
        ) as? DMPSyncResult)?.value as? String)
        _ = write(DMPBridgeParam(value: ["filePath": tempPath, "data": "second", "encoding": "utf8"]), env, nil)
        let second = try XCTUnwrap((save(
            DMPBridgeParam(value: ["tempFilePath": tempPath]), env, nil
        ) as? DMPSyncResult)?.value as? String)

        XCTAssertNotEqual(first, second)
        XCTAssertEqual((read(
            DMPBridgeParam(value: ["filePath": first, "encoding": "utf8"]), env, nil
        ) as? DMPSyncResult)?.value as? String, "first")
        XCTAssertEqual((read(
            DMPBridgeParam(value: ["filePath": second, "encoding": "utf8"]), env, nil
        ) as? DMPSyncResult)?.value as? String, "second")

        _ = unlink(DMPBridgeParam(value: ["filePath": first]), env, nil)
        _ = unlink(DMPBridgeParam(value: ["filePath": second]), env, nil)
    }

    func testSetupInstallsOneContainerOwnedCapsule() {
        let navigationController = UINavigationController()
        navigationController.loadViewIfNeeded()
        let navigator = DMPNavigator()

        navigator.setup(navigationController: navigationController)
        navigator.setCapsuleVisible(true)

        XCTAssertEqual(capsules(in: navigationController.view).count, 1)
        XCTAssertFalse(capsules(in: navigationController.view)[0].isHidden)
    }

    func testTranslucentCapsuleFillCompositesOverTheNavigationBackground() throws {
        let manager = DMPAppManager.sharedInstance()
        let previousAppearance = manager.capsuleAppearance
        let previousColor = manager.capsuleBackgroundColor
        let previousShow = manager.showCapsule
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        let navigationController = UINavigationController(rootViewController: UIViewController())
        navigationController.setNavigationBarHidden(true, animated: false)
        navigationController.view.backgroundColor = .white
        window.rootViewController = navigationController
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousWindow?.makeKey()
            manager.capsuleBackgroundColor = previousColor
            manager.capsuleAppearance = previousAppearance
            manager.showCapsule = previousShow
        }
        manager.showCapsule = true
        let blue = UIColor(red: 144 / 255, green: 202 / 255, blue: 249 / 255, alpha: 1)
        let cases: [(UIColor, [UInt8])] = [
            (.white, [255, 255, 255]),
            (blue, [144, 202, 249]),
            (.white.withAlphaComponent(0.5), [255, 255, 255]),
            (blue.withAlphaComponent(128 / 255), [200, 228, 252]),
            (blue.withAlphaComponent(0), [255, 255, 255]),
        ]
        for (fill, expected) in cases {
            manager.capsuleBackgroundColor = fill
            let navigator = DMPNavigator()
            navigator.setup(navigationController: navigationController)
            navigator.setCapsuleVisible(true)
            window.layoutIfNeeded()
            let capsule = try XCTUnwrap(capsules(in: navigationController.view).first)
            // Sample inside the fill, away from rounded edges, icons and separator.
            let point = capsule.convert(CGPoint(x: 21, y: 7), to: window)
            let snapshot = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            let pixel = try renderedPixel(in: snapshot, at: point)
            for (actual, expectedChannel) in zip(pixel.prefix(3), expected) {
                XCTAssertEqual(Int(actual), Int(expectedChannel), accuracy: 3,
                               "Capsule fill \(fill) must composite without an inner shadow")
            }
        }
    }

    func testCapsuleIconColorRendersBothButtonsWithIndependentFillAndHitTargets() throws {
        let manager = DMPAppManager.sharedInstance()
        let previousAppearance = manager.capsuleAppearance
        let previousIconColor = manager.capsuleIconColor
        let previousFill = manager.capsuleBackgroundColor
        let previousShow = manager.showCapsule
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        let navigationController = UINavigationController(rootViewController: UIViewController())
        navigationController.setNavigationBarHidden(true, animated: false)
        navigationController.view.backgroundColor = .white
        navigationController.view.tintColor = .magenta
        window.rootViewController = navigationController
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousWindow?.makeKey()
            manager.capsuleIconColor = previousIconColor
            manager.capsuleBackgroundColor = previousFill
            manager.capsuleAppearance = previousAppearance
            manager.showCapsule = previousShow
        }
        manager.showCapsule = true
        let blue = UIColor(red: 40 / 255, green: 96 / 255, blue: 208 / 255, alpha: 1)
        let dark = UIColor(red: 23 / 255, green: 32 / 255, blue: 42 / 255, alpha: 1)
        let cases: [(UIColor, UIColor, [UInt8], [UInt8])] = [
            (previousIconColor, .white, [31, 31, 31], [255, 255, 255]),
            (blue, .white, [40, 96, 208], [255, 255, 255]),
            (.white, dark, [255, 255, 255], [23, 32, 42]),
            (blue.withAlphaComponent(128 / 255), .white, [147, 175, 232], [255, 255, 255]),
            (.clear, .white, [255, 255, 255], [255, 255, 255]),
        ]
        for (iconColor, fill, expectedIcon, expectedFill) in cases {
            // Exercise the Objective-C facade through the same rendered result.
            DMPObjCManager.shared.capsuleIconColor = iconColor
            manager.capsuleBackgroundColor = fill
            let navigator = DMPNavigator()
            navigator.setup(navigationController: navigationController)
            navigator.setCapsuleVisible(true)
            window.layoutIfNeeded()
            let capsule = try XCTUnwrap(capsules(in: navigationController.view).first)
            XCTAssertEqual(capsule.bounds.size, CGSize(width: 87, height: 32))
            let buttons = capsule.subviews.compactMap { $0 as? UIButton }
            let more = try XCTUnwrap(buttons.first { $0.accessibilityLabel == "More" })
            let close = try XCTUnwrap(buttons.first { $0.accessibilityLabel == "Close" })
            XCTAssertTrue(capsule.hitTest(CGPoint(x: 21.5, y: 16), with: nil) === more)
            XCTAssertTrue(capsule.hitTest(CGPoint(x: 65.5, y: 16), with: nil) === close)
            let snapshot = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            // Cover all three More dots, the Close dot and the Close ring.
            let iconCenters: [CGFloat] = [15.5, 21.5, 27.5, 65.5, 73.3]
            for x in iconCenters {
                let point = capsule.convert(CGPoint(x: x, y: 16), to: window)
                let pixel = try renderedPixel(in: snapshot, at: point)
                for (actual, expected) in zip(pixel.prefix(3), expectedIcon) {
                    XCTAssertEqual(Int(actual), Int(expected), accuracy: 3, "Icon color \(iconColor), x=\(x)")
                }
            }
            let fillPoint = capsule.convert(CGPoint(x: 21, y: 7), to: window)
            for (actual, expected) in zip(try renderedPixel(in: snapshot, at: fillPoint).prefix(3), expectedFill) {
                XCTAssertEqual(Int(actual), Int(expected), accuracy: 3, "Icon color must not tint the fill")
            }
            XCTAssertEqual(capsule.layer.borderColor, UIColor(red: 229 / 255, green: 229 / 255, blue: 229 / 255, alpha: 1).cgColor)
            let separator = try XCTUnwrap(capsule.subviews.first { !($0 is UIButton) })
            XCTAssertEqual(separator.backgroundColor, UIColor(red: 233 / 255, green: 233 / 255, blue: 233 / 255, alpha: 1))
        }
    }

    func testHostHiddenCapsuleStaysHiddenAcrossVisibilityUpdates() {
        let manager = DMPAppManager.sharedInstance()
        let previous = manager.showCapsule
        defer { manager.showCapsule = previous }
        manager.showCapsule = false
        let navigationController = UINavigationController()
        navigationController.loadViewIfNeeded()
        let navigator = DMPNavigator()
        navigator.setup(navigationController: navigationController)
        navigator.setCapsuleVisible(true)
        navigator.setCapsuleVisible(false)
        navigator.setCapsuleVisible(true)
        XCTAssertTrue(capsules(in: navigationController.view)[0].isHidden)
    }

    func testHiddenCapsuleRootBackReturnsToHostAndDetailBackPopsPage() async throws {
        let manager = DMPAppManager.sharedInstance()
        let previous = manager.showCapsule
        defer { manager.showCapsule = previous }
        manager.showCapsule = false
        let fixture = await makeRoutingFixture(name: "hidden-capsule-back", registeredWithManager: true)
        defer { fixture.app.destroy(); destroyRoutingFixture(fixture) }
        _ = await fixture.navigator.launch(to: "pages/index/index", animated: false, showsLaunchLoading: false)
        let root = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
        root.loadViewIfNeeded()
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        func backButton(in view: UIView, target: DMPPageController) -> UIButton? {
            if let button = view as? UIButton,
               button.actions(forTarget: target, forControlEvent: .touchUpInside)?.contains("customBackButtonTapped") == true {
                return button
            }
            return view.subviews.compactMap { backButton(in: $0, target: target) }.first
        }
        let button = try XCTUnwrap(backButton(in: root.view, target: root))
        XCTAssertFalse(button.isHidden)
        await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
        let detail = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
        detail.loadViewIfNeeded()
        detail.beginAppearanceTransition(true, animated: false)
        detail.endAppearanceTransition()
        let detailBack = try XCTUnwrap(backButton(in: detail.view, target: detail))
        XCTAssertFalse(detailBack.isHidden)
        detailBack.sendActions(for: .touchUpInside)
        for _ in 0..<100 where fixture.navigationController.topViewController !== root {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(fixture.navigationController.topViewController === root)
        root.beginAppearanceTransition(true, animated: false)
        root.endAppearanceTransition()
        XCTAssertFalse(button.isHidden)
        button.sendActions(for: .touchUpInside)
        for _ in 0..<100 where fixture.navigationController.viewControllers.count != 1 {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(fixture.navigationController.viewControllers.count, 1)
        XCTAssertTrue(fixture.navigator.isRetainedInBackground)
    }

    func testHostLaunchLoadingOptionCoversNormalAndTabRoots() async throws {
        let manager = DMPAppManager.sharedInstance()
        let previous = manager.showLaunchLoading
        defer { manager.showLaunchLoading = previous }
        func containsOverlay(_ view: UIView) -> Bool {
            view.accessibilityIdentifier == "dimina.launchLoading" || view.subviews.contains(where: containsOverlay)
        }
        for tabbed in [false, true] {
            for enabled in [true, false] {
                manager.showLaunchLoading = enabled
                let fixture = await makeRoutingFixture(name: "launch-overlay", bundleConfig: tabbed ? makeTabbedBundleConfig() : nil)
                defer { destroyRoutingFixture(fixture) }
                let launched = await fixture.navigator.launch(to: tabbed ? "pages/home/index" : "pages/index/index", animated: false)
                XCTAssertTrue(launched)
                XCTAssertEqual(containsOverlay(fixture.navigationController.view), enabled)
                XCTAssertEqual(fixture.navigationController.viewControllers.count, 2)
            }
        }
    }

    func testModuleFailureReplacesLoadingAndClosesOnlyTheFailedPage() async throws {
        for root in [true, false] {
            let fixture = await makeRoutingFixture(name: "failed-entry", registeredWithManager: true)
            defer { fixture.app.destroy(); destroyRoutingFixture(fixture) }
            let nav = fixture.navigationController
            let host = nav.topViewController
            _ = await fixture.navigator.launch(to: "pages/index/index", animated: false, showsLaunchLoading: root)
            let firstPage = nav.topViewController
            if !root {
                await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
            }
            let page = try XCTUnwrap(nav.topViewController as? DMPPageController)
            page.loadViewIfNeeded()
            let webview = page.getWebView()
            webview.poolState = .loading
            // The page frame can finish before the service module throws.
            if root { webview.poolState = .ready }
            _ = DMPChannelProxy.messageHandler(
                type: root ? "serviceResourceLoadFailed" : "renderResourceLoadFailed",
                body: DMPMap(["bridgeId": webview.getWebViewId(), "errors": ["private stack"]]),
                target: "service", app: fixture.app
            )
            for _ in 0..<100 where !page.view.subviews.contains(where: { $0.accessibilityIdentifier == "dimina.pageLoadFailure" }) {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            XCTAssertFalse(webview.isLoading)
            XCTAssertFalse(nav.view.subviews.contains { $0.accessibilityIdentifier == "dimina.launchLoading" })
            let stack = try XCTUnwrap(page.view.subviews.first { $0.accessibilityIdentifier == "dimina.pageLoadFailure" } as? UIStackView)
            XCTAssertEqual((stack.arrangedSubviews.first as? UILabel)?.text, "页面加载失败")
            let button = try XCTUnwrap(stack.arrangedSubviews.last as? UIButton)
            button.sendActions(for: .touchUpInside)
            for _ in 0..<100 where root ? fixture.app.service != nil : nav.topViewController !== firstPage {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            XCTAssertTrue(nav.topViewController === (root ? host : firstPage))
            XCTAssertEqual(fixture.app.service == nil, root)
            XCTAssertFalse(fixture.navigator.isRetainedInBackground)
        }
    }

    func testLateOrDuplicateModuleFailureCannotCoverAReadyOrReusedPage() {
        let webview = DMPWebview(delegate: nil, appName: "test", appId: "test")
        let oldID = webview.getWebViewId()
        var failures = 0
        webview.setLoadingStateObserver(ownerToken: UUID(), onFailure: { failures += 1 }) { _ in }
        webview.poolState = .loading
        webview.hideLoading()
        webview.failPageLoad(webViewId: oldID)
        XCTAssertEqual(failures, 0)
        webview.regenerateWebViewId()
        webview.setLoadingStateObserver(ownerToken: UUID(), onFailure: { failures += 1 }) { _ in }
        webview.poolState = .loading
        webview.failPageLoad(webViewId: oldID)
        XCTAssertTrue(webview.isLoading)
        webview.failPageLoad(webViewId: webview.getWebViewId())
        webview.failPageLoad(webViewId: webview.getWebViewId())
        XCTAssertEqual(failures, 1)
        XCTAssertFalse(webview.isLoading)
    }

    func testRepeatedSetupReplacesRatherThanDuplicatesCapsule() {
        let navigationController = UINavigationController()
        navigationController.loadViewIfNeeded()
        let navigator = DMPNavigator()

        navigator.setup(navigationController: navigationController)
        navigator.setup(navigationController: navigationController)

        XCTAssertEqual(capsules(in: navigationController.view).count, 1)
    }

    func testCrossMiniProgramCloseKeepsTheCompleteOpenerStack() async {
        let host = UIViewController()
        let openerRoot = UIViewController()
        let openerDetail = UIViewController()
        let targetRoot = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers(
            [host, openerRoot, openerDetail, targetRoot],
            animated: false
        )

        let navigator = DMPNavigator()
        navigator.setup(
            navigationController: navigationController,
            preserving: [host, openerRoot, openerDetail]
        )

        let closed = expectation(description: "target closes")
        navigator.closeMiniProgram(animated: false) {
            closed.fulfill()
        }
        await fulfillment(of: [closed], timeout: 1)

        XCTAssertEqual(navigationController.viewControllers.count, 3)
        XCTAssertTrue(navigationController.viewControllers[0] === host)
        XCTAssertTrue(navigationController.viewControllers[1] === openerRoot)
        XCTAssertTrue(navigationController.viewControllers[2] === openerDetail)
        XCTAssertFalse(navigationController.viewControllers.contains { $0 === targetRoot })
    }

    /// 首页上的返回是一次退出，不是路由：微信没有 App 级销毁生命周期，关闭走
    /// onAppEnterBackground(mode: close)，服务侧只看到 App.onHide。
    func testBackOnTheEntryPageExitsToTheHostAndDispatchesAppHide() async throws {
        let appConfig = DMPAppConfig(appName: "exit", appId: "exit-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureEntryPageExit")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let host = UIViewController()
        let entryPage = DMPPageController(
            pagePath: "pages/index/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: true
        )
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, entryPage], animated: false)
        navigator.setup(navigationController: navigationController)

        navigator.navigateBack(animated: false)
        // 页面控制器的销毁跟着转场走，退出返回后才发生。断言必须跨过它，否则那条迟到的
        // pageUnload 落在测量窗口之外，看起来像没发生过。
        entryPage.destroy()
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types, ["appHide"])
        XCTAssertEqual(navigationController.viewControllers.count, 1)
        XCTAssertTrue(navigationController.viewControllers[0] === host)
    }

    /// closeMiniProgram 拆的是整个页面栈，页面控制器随转场销毁。退出不是路由，
    /// 这条销毁路径也不能补 pageUnload。
    func testClosingTheMiniProgramNeverUnloadsPagesEvenAfterTheTransitionDestroysThem() async throws {
        let appConfig = DMPAppConfig(appName: "close", appId: "close-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureCloseTeardown")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let host = UIViewController()
        let entryPage = DMPPageController(
            pagePath: "pages/index/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: true
        )
        let detailPage = DMPPageController(
            pagePath: "pages/detail/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: false
        )
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, entryPage, detailPage], animated: false)
        navigator.setup(navigationController: navigationController)

        navigator.closeMiniProgram(animated: false) {}
        entryPage.destroy()
        detailPage.destroy()
        await service.drainPendingContainerMessages()

        XCTAssertFalse(recorder.types.contains("pageUnload"))
    }

    /// 冷重启是「关掉再重开」而不是一次路由：旧运行时整体销毁，旧页面不补 onUnload。
    func testReloadingTheRuntimeNeverUnloadsTheOldPages() async throws {
        let appConfig = DMPAppConfig(appName: "reload", appId: "reload-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureReloadTeardown")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let host = UIViewController()
        let entryPage = DMPPageController(
            pagePath: "pages/index/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: true
        )
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, entryPage], animated: false)
        navigator.setup(navigationController: navigationController)

        // prepareRuntime 返回 nil：这条用例只看拆掉旧页面这一半，不需要真的建出新运行时。
        let reloaded = await navigator.reloadMiniProgram(animated: false) { nil }
        entryPage.destroy()
        await service.drainPendingContainerMessages()

        XCTAssertFalse(reloaded)
        XCTAssertFalse(recorder.types.contains("pageUnload"))
    }

    /// Tab 页经 DMPTabBarContainerController.destroy() 走同一条销毁路径，退出时同样不发 pageUnload。
    func testClosingTheMiniProgramNeverUnloadsTabPages() async throws {
        let appConfig = DMPAppConfig(appName: "tab-exit", appId: "tab-exit-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureTabExitTeardown")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let tabBarConfig = DMPTabBarConfig(
            color: "#999999",
            selectedColor: "#000000",
            borderStyle: "black",
            backgroundColor: "#FFFFFF",
            list: [
                DMPTabBarItem(
                    pagePath: "pages/home/index",
                    iconPath: "",
                    selectedIconPath: "",
                    text: "Home"
                ),
            ]
        )
        let tabBarController = DMPTabBarContainerController(
            initialPath: "pages/home/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            tabBarConfig: tabBarConfig,
            showsLaunchLoading: false
        )
        let preparedTab = await tabBarController.prepareInitialTab()
        let record = try XCTUnwrap(preparedTab)
        XCTAssertGreaterThan(record.webViewId, 0)

        let host = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, tabBarController], animated: false)
        navigator.setup(navigationController: navigationController)

        navigator.closeMiniProgram(animated: false) {}
        tabBarController.destroy()
        await service.drainPendingContainerMessages()

        XCTAssertFalse(recorder.types.contains("pageUnload"))
    }

    /// 反过来的那一半：路由确实卸载页面，销毁路径照常发 pageUnload。
    func testRoutingTeardownStillUnloadsThePage() async throws {
        let appConfig = DMPAppConfig(appName: "routing", appId: "routing-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureRoutingTeardown")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let page = DMPPageController(
            pagePath: "pages/detail/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: false
        )

        page.destroy()
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types.filter { $0 == "pageUnload" }, ["pageUnload"])
    }


    func testNavigateBackAPIRejectsFirstPageWithoutLeavingTheMiniProgram() async throws {
        _ = RouteAPI()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateBack"))
        for includesHost in [false, true] {
            let fixture = await makeRoutingFixture(name: "back-first-page", includesHost: includesHost,
                                                   registeredWithManager: true)
            defer { fixture.app.destroy(); destroyRoutingFixture(fixture) }
            let launched = await fixture.navigator.launch(
                to: "pages/index/index", animated: false, showsLaunchLoading: false
            )
            XCTAssertTrue(launched)
            let controllers = fixture.navigationController.viewControllers
            let webViewId = fixture.app.getCurrentWebViewId()
            await fixture.service.drainPendingContainerMessages()
            fixture.recorder.types.removeAll()
            let complete = expectation(description: "first page reports failure")
            var types: [DMPBridgeCallbackType] = []
            var messages: [String] = []
            _ = handler(
                DMPBridgeParam(value: ["delta": 99]),
                DMPBridgeEnv(appIndex: fixture.app.getAppIndex(), appId: fixture.app.getAppId(), webViewId: webViewId)
            ) { result, type in
                types.append(type)
                messages.append(result.get("errMsg") as? String ?? "")
                if type == .complete { complete.fulfill() }
            }
            await fulfillment(of: [complete], timeout: 1)
            await fixture.service.drainPendingContainerMessages()
            XCTAssertEqual(types, [.fail, .complete])
            XCTAssertEqual(messages, Array(repeating: "navigateBack:fail cannot navigate back at first page.", count: 2))
            XCTAssertEqual(fixture.navigationController.viewControllers.count, controllers.count)
            XCTAssertTrue(zip(fixture.navigationController.viewControllers, controllers).allSatisfy { $0.0 === $0.1 })
            XCTAssertEqual(fixture.app.getCurrentWebViewId(), webViewId)
            XCTAssertNotNil(fixture.app.service)
            XCTAssertFalse(fixture.recorder.types.contains("pageUnload"))
        }
    }

    func testNavigateBackPageClampsDeltaAndRetainsItsRootRecord() async throws {
        let fixture = await makeRoutingFixture(name: "back-page-delta")
        defer { destroyRoutingFixture(fixture) }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousWindow = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = fixture.navigationController
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousWindow?.makeKey()
        }
        let observer = NavigationDidShowObserver()
        fixture.navigationController.delegate = observer
        func showPage(_ operation: () async -> Void) async {
            let shown = expectation(description: "native page didShow")
            observer.onDidShow = { controller in
                guard controller is DMPPageController else { return }
                observer.onDidShow = nil
                shown.fulfill()
            }
            await operation()
            await fulfillment(of: [shown], timeout: 1)
        }
        var launched = false
        await showPage {
            launched = await fixture.navigator.launch(
                to: "pages/index/index", animated: false, showsLaunchLoading: false
            )
        }
        XCTAssertTrue(launched)
        let root = try XCTUnwrap(fixture.navigationController.topViewController)
        let rootRecord = try XCTUnwrap(fixture.navigator.getTopPageRecord())
        await showPage { await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false) }
        await showPage { await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false) }
        let returned = expectation(description: "native root didShow")
        observer.onDidShow = { controller in
            guard controller === root else { return }
            observer.onDidShow = nil
            returned.fulfill()
        }
        XCTAssertTrue(fixture.navigator.navigateBackPage(delta: Int.max))
        // This pop is animated. A loaded simulator can take more than one second to
        // deliver didShow; wait for that event before checking the completed route.
        await fulfillment(of: [returned], timeout: 10)
        XCTAssertTrue(fixture.navigationController.topViewController === root)
        XCTAssertTrue(fixture.navigator.getTopPageRecord() === rootRecord)
        XCTAssertEqual(fixture.app.getCurrentWebViewId(), rootRecord.webViewId)
        XCTAssertFalse(fixture.navigator.navigateBackPage())
        XCTAssertTrue(fixture.navigationController.topViewController === root)
    }

    func testNavigateBackAPIKeepsPageRecordsWhenUIKitRejectsThePop() async throws {
        _ = RouteAPI()
        let fixture = await makeRoutingFixture(name: "back-rejected", registeredWithManager: true,
                                               navigation: RejectingPopNavigationController())
        defer { fixture.app.destroy(); destroyRoutingFixture(fixture) }
        let launched = await fixture.navigator.launch(
            to: "pages/index/index", animated: false, showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
        let record = try XCTUnwrap(fixture.navigator.getTopPageRecord())
        let top = fixture.navigationController.topViewController
        let count = fixture.navigationController.viewControllers.count
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateBack"))
        let completed = expectation(description: "rejected pop reports failure")
        var types: [DMPBridgeCallbackType] = []
        var messages: [String] = []
        _ = handler(DMPBridgeParam(value: ["delta": 1]),
                    DMPBridgeEnv(appIndex: fixture.app.getAppIndex(), appId: fixture.app.getAppId(),
                                 webViewId: fixture.app.getCurrentWebViewId())) { result, type in
            types.append(type)
            messages.append(result.get("errMsg") as? String ?? "")
            if type == .complete { completed.fulfill() }
        }
        await fulfillment(of: [completed], timeout: 1)
        await fixture.service.drainPendingContainerMessages()
        XCTAssertEqual(types, [.fail, .complete])
        XCTAssertEqual(messages, Array(repeating: "navigateBack:fail navigation was not accepted", count: 2))
        XCTAssertTrue(fixture.navigator.getTopPageRecord() === record)
        XCTAssertTrue(fixture.navigationController.topViewController === top)
        XCTAssertEqual(fixture.navigationController.viewControllers.count, count)
        XCTAssertFalse(fixture.recorder.types.contains("pageUnload"))
    }

    func testNavigateBackDeltaAcceptsNumbersAndDefaultsOtherTypesToOne() {
        let cases: [(Any?, Int)] = [
            (nil, 1), ("2", 1), (true, 1), (0, 1), (-2, 1), (2.9, 2), (3, 3),
            (Double.greatestFiniteMagnitude, Int.max),
        ]
        for (value, expected) in cases {
            XCTAssertEqual(RouteAPI.navigationBackDelta(value), expected)
        }
    }

    func testNavigateBackDispatchesOneUnloadForEachRemovedPage() async throws {
        let fixture = await makeRoutingFixture(name: "navigate-back")
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/index/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
        let removedPage = try XCTUnwrap(
            fixture.navigationController.topViewController as? DMPPageController
        )
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        fixture.navigator.navigateBack(animated: false)
        // Retaining the controller keeps deinit from being the test's timing boundary. Explicitly
        // finish the same destruction path that viewDidDisappear runs after a real pop transition.
        removedPage.destroy()
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageShow"]
        )
    }

    func testRedirectToWithoutAHostDispatchesOneUnloadForTheReplacedRoot() async throws {
        let fixture = await makeRoutingFixture(name: "redirect-root", includesHost: false)
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/index/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        let replacedPage = try XCTUnwrap(
            fixture.navigationController.topViewController as? DMPPageController
        )
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        await fixture.navigator.redirectTo(to: "pages/replaced/index")
        replacedPage.destroy()
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageShow"]
        )
    }

    func testRedirectToWithAHostDispatchesOneUnloadForTheReplacedPage() async throws {
        let fixture = await makeRoutingFixture(name: "redirect-host")
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/index/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        let replacedPage = try XCTUnwrap(
            fixture.navigationController.topViewController as? DMPPageController
        )
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        await fixture.navigator.redirectTo(to: "pages/replaced/index")
        replacedPage.destroy()
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageShow"]
        )
    }

    func testRedirectRootRestoresPreservedHostStackAndAllowsNativePop() async throws {
        let fixture = await makeRoutingFixture(name: "redirect-preserved-host", includesHost: false)
        defer { destroyRoutingFixture(fixture) }
        let host = UIViewController()
        let hostDetail = UIViewController()
        fixture.navigator.setup(
            navigationController: fixture.navigationController,
            preserving: [host, hostDetail]
        )
        _ = await fixture.navigator.launch(to: "pages/index/index", animated: false, showsLaunchLoading: false)
        let oldPage = try XCTUnwrap(fixture.navigationController.topViewController as? DMPPageController)
        // 混合宿主仅展示小程序 VC 时，Navigator 仍持有进入前的完整宿主栈。
        fixture.navigationController.setViewControllers([oldPage], animated: false)

        await fixture.navigator.redirectTo(to: "pages/replaced/index")

        let controllers = fixture.navigationController.viewControllers
        XCTAssertEqual(controllers.count, 3)
        XCTAssertTrue(controllers.first === host)
        XCTAssertTrue(controllers.dropFirst().first === hostDetail)
        XCTAssertFalse(controllers.contains { $0 === oldPage })
        let newPage = try XCTUnwrap(controllers.last as? DMPPageController)
        fixture.navigationController.popViewController(animated: false)
        XCTAssertTrue(fixture.navigationController.topViewController === hostDetail)
        XCTAssertTrue(fixture.navigationController.viewControllers.first === host)
        newPage.destroy()
    }

    func testRedirectRootKeepsMultipleHostControllersAndNavigateBackReturnsToHost() async throws {
        let fixture = await makeRoutingFixture(name: "redirect-multiple-hosts")
        defer { destroyRoutingFixture(fixture) }
        let host = try XCTUnwrap(fixture.navigationController.viewControllers.first)
        let hostDetail = UIViewController()
        fixture.navigationController.setViewControllers([host, hostDetail], animated: false)
        _ = await fixture.navigator.launch(to: "pages/index/index", animated: false, showsLaunchLoading: false)

        await fixture.navigator.redirectTo(to: "pages/replaced/index")
        XCTAssertEqual(fixture.navigationController.viewControllers.count, 3)
        XCTAssertTrue(fixture.navigationController.viewControllers.first === host)
        fixture.navigator.navigateBack(delta: 1, animated: false)
        XCTAssertEqual(fixture.navigationController.viewControllers.count, 2)
        XCTAssertTrue(fixture.navigationController.topViewController === hostDetail)
        XCTAssertTrue(fixture.navigationController.viewControllers.first === host)
    }

    func testRelaunchDispatchesOneUnloadForEachRemovedPage() async throws {
        let fixture = await makeRoutingFixture(name: "relaunch")
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/index/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
        let removedPages = fixture.navigationController.viewControllers.compactMap {
            $0 as? DMPPageController
        }
        XCTAssertEqual(removedPages.count, 2)
        let expectedUnloadOrder = removedPages.reversed().map {
            $0.getWebView().getWebViewId()
        }
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        await fixture.navigator.relaunch(to: "pages/relaunched/index", animated: false)
        removedPages.forEach { $0.destroy() }
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageUnload", "pageShow"]
        )
        XCTAssertEqual(fixture.recorder.bridgeIds(for: "pageUnload"), expectedUnloadOrder)
    }

    func testSwitchTabDispatchesOneUnloadForTheRemovedDetailPage() async throws {
        let fixture = await makeRoutingFixture(
            name: "switch-existing-tab",
            bundleConfig: makeTabbedBundleConfig()
        )
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/home/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        await fixture.navigator.navigateTo(to: "pages/detail/index", animated: false)
        let removedPage = try XCTUnwrap(
            fixture.navigationController.topViewController as? DMPPageController
        )
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        let switched = await fixture.navigator.switchTab(
            to: "pages/settings/index",
            animated: false
        )
        XCTAssertTrue(switched)
        removedPage.destroy()
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageShow"]
        )
    }

    func testSwitchTabDispatchesOneUnloadWhenItReplacesANonTabRoot() async throws {
        let fixture = await makeRoutingFixture(
            name: "switch-new-tab",
            bundleConfig: makeTabbedBundleConfig()
        )
        defer { destroyRoutingFixture(fixture) }

        let launched = await fixture.navigator.launch(
            to: "pages/detail/index",
            animated: false,
            showsLaunchLoading: false
        )
        XCTAssertTrue(launched)
        let removedPage = try XCTUnwrap(
            fixture.navigationController.topViewController as? DMPPageController
        )
        await fixture.service.drainPendingContainerMessages()
        fixture.recorder.types.removeAll()

        let switched = await fixture.navigator.switchTab(
            to: "pages/home/index",
            animated: false
        )
        XCTAssertTrue(switched)
        removedPage.destroy()
        await fixture.service.drainPendingContainerMessages()

        XCTAssertEqual(
            fixture.recorder.types.filter { ["pageUnload", "pageShow"].contains($0) },
            ["pageUnload", "pageShow"]
        )
    }

    /// guest 只能从 exitMiniProgram / navigateBackMiniProgram 退出——那里才把 scene 1038 和
    /// referrerInfo 交还 opener。首页上的返回在微信同样是失败，既不派发生命周期也不动栈。
    func testBackOnTheEntryPageOfAGuestMiniProgramChangesNothing() async throws {
        let appConfig = DMPAppConfig(appName: "guest", appId: "guest-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
            app.render = nil
        }
        app.render = DMPRender(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureGuestEntryPageBack")
        app.markAppRuntimeReady()

        let navigator = try XCTUnwrap(app.getNavigator())
        let host = UIViewController()
        let openerPage = DMPPageController(
            pagePath: "pages/opener/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: true
        )
        let targetPage = DMPPageController(
            pagePath: "pages/target/index",
            query: nil,
            appConfig: appConfig,
            app: app,
            navigator: navigator,
            isRoot: true
        )
        defer {
            openerPage.destroy()
            targetPage.destroy()
        }
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, openerPage, targetPage], animated: false)
        navigator.setup(
            navigationController: navigationController,
            preserving: [host, openerPage]
        )

        navigator.navigateBack(animated: false)
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types, [])
        XCTAssertEqual(navigationController.viewControllers.count, 3)
        XCTAssertTrue(navigationController.viewControllers[2] === targetPage)
    }

    /// 跨小程序打开时，目标从拿到导航所有权到 service 建起来之间有一段窗口。系统在这段
    /// 窗口里进后台，App.onHide 的接收方已经是目标，但它还没有 service——直接发就整条
    /// 丢了，小程序会在后台以为自己仍在前台。
    func testASystemHideDuringLaunchReachesTheServiceOnceItExists() async throws {
        let appConfig = DMPAppConfig(appName: "late", appId: "late-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)

        await MainActor.run { app.notifyMiniProgramHide() }

        let service = DMPService(app: app)
        let recorder = await recordContainerMessages(on: service, as: "captureLateService")
        defer {
            app.service = nil
            service.destroy()
        }
        app.service = service
        // service 建起来还不够：service.js 求值完、DiminaServiceBridge 注册之后才收得到消息。
        app.markAppRuntimeReady()
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types, ["appHide"])
    }

    /// service 存在不等于收得到消息：`initService` 只建引擎，`loadBundle` 之后
    /// `DiminaServiceBridge` 才存在。这中间投递的消息会丢在引擎队列里，且账本会把它
    /// 记成「已送达」，就绪后再也补不回来——所以就绪之前只记账不派发。
    func testAHideBetweenServiceCreationAndBundleEvaluationWaitsForReadiness() async throws {
        let appConfig = DMPAppConfig(appName: "window", appId: "window-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }
        let recorder = await recordContainerMessages(on: service, as: "captureLaunchWindow")

        await MainActor.run { app.notifyMiniProgramHide() }
        await service.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, [])

        app.markAppRuntimeReady()
        await service.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, ["appHide"])
    }

    /// App.onShow/onHide 在微信里严格交替。同一个状态第二次到达（退出已经派发过
    /// hide，紧接着系统又进后台）不再派发。
    func testTheSameAppVisibilityIsNeverDispatchedTwice() async throws {
        let appConfig = DMPAppConfig(appName: "ledger", appId: "ledger-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }
        let recorder = await recordContainerMessages(on: service, as: "captureVisibilityLedger")
        app.markAppRuntimeReady()

        await MainActor.run {
            app.notifyMiniProgramShow()
            app.notifyMiniProgramHide()
            app.notifyMiniProgramHide()
            app.notifyMiniProgramShow()
            app.notifyMiniProgramShow()
        }
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types, ["appHide", "appShow"])
    }

    /// bundle 求值完不等于 service 侧 App 实例存在：App 由 loader 的 `modRequire('app')` 建出来，
    /// 容器只有收到 `serviceResourceLoaded` 才知道那一步跑完了。更早把账本置为就绪，窗口期欠下的
    /// appHide 会被 service 侧 `runtime.appHide()` 的 `this.app` 判空静默丢掉。
    func testTheRuntimeBecomesReadyOnlyWhenTheServiceReportsItsResourceLoaded() async throws {
        let appConfig = DMPAppConfig(appName: "ready", appId: "ready-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }
        let recorder = await recordContainerMessages(on: service, as: "captureReadySignal")

        await MainActor.run { app.notifyMiniProgramHide() }
        await service.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, [])

        _ = DMPChannelProxy.messageHandler(
            type: "serviceResourceLoaded",
            body: DMPMap(["bridgeId": 0]),
            target: "service",
            app: app
        )
        await service.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, ["appHide"])
    }

    /// restart 发给旧运行时的 App.onHide 是终态，不是一次容器隐藏。把它记成容器意图，新运行时
    /// 就绪后会先收到一条并不该收的 appHide，随后真正的 Home 键又被去重吃掉。
    func testARuntimeRestartDoesNotHandTheNewRuntimeAStaleHide() async throws {
        let appConfig = DMPAppConfig(appName: "restart", appId: "restart-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let oldService = DMPService(app: app)
        app.service = oldService
        app.markAppRuntimeReady()
        await MainActor.run { app.notifyRuntimeTeardownHide() }

        let newService = DMPService(app: app)
        let recorder = await recordContainerMessages(on: newService, as: "captureRestartedRuntime")
        app.service = newService
        oldService.destroy()
        defer {
            app.service = nil
            newService.destroy()
        }

        app.markAppRuntimeReady()
        await newService.drainPendingContainerMessages()
        // 新 Worker 自己会派发 onLaunch/onShow，容器一直可见，这里不该再补任何东西。
        XCTAssertEqual(recorder.types, [])

        await MainActor.run { app.notifyMiniProgramHide() }
        await newService.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, ["appHide"])
    }

    /// 销毁旧运行时和建起新运行时之间按 Home：这条隐藏没有可投递的目标，必须留到新运行时
    /// 就绪时结算，否则小程序在后台以为自己仍在前台。
    func testASystemBackgroundDuringARestartReachesTheNewRuntime() async throws {
        let appConfig = DMPAppConfig(appName: "restartbg", appId: "restartbg-\(UUID().uuidString)")
        let app = DMPApp(appConfig: appConfig, appIndex: -1)
        let oldService = DMPService(app: app)
        app.service = oldService
        app.markAppRuntimeReady()
        await MainActor.run {
            app.notifyRuntimeTeardownHide()
            app.notifyMiniProgramHide()
        }

        let newService = DMPService(app: app)
        let recorder = await recordContainerMessages(on: newService, as: "captureRestartedBackground")
        app.service = newService
        oldService.destroy()
        defer {
            app.service = nil
            newService.destroy()
        }

        app.markAppRuntimeReady()
        await newService.drainPendingContainerMessages()
        XCTAssertEqual(recorder.types, ["appHide"])
    }

    func testTargetNavigatorNeverAdoptsOpenerTabBarContainer() {
        let appConfig = DMPAppConfig(appName: "tabs", appId: "tabs")
        let tabBarConfig = DMPTabBarConfig(
            color: "#999999",
            selectedColor: "#000000",
            borderStyle: "black",
            backgroundColor: "#FFFFFF",
            list: [
                DMPTabBarItem(
                    pagePath: "pages/home/index",
                    iconPath: "",
                    selectedIconPath: "",
                    text: "Home"
                ),
            ]
        )
        let openerTab = DMPTabBarContainerController(
            initialPath: "pages/home/index",
            query: nil,
            appConfig: appConfig,
            app: nil,
            navigator: nil,
            tabBarConfig: tabBarConfig,
            showsLaunchLoading: false
        )
        let targetPage = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([openerTab, targetPage], animated: false)

        let targetNavigator = DMPNavigator()
        targetNavigator.setup(
            navigationController: navigationController,
            preserving: [openerTab]
        )

        XCTAssertNil(targetNavigator.currentTabBarContainer())

        let targetTab = DMPTabBarContainerController(
            initialPath: "pages/home/index",
            query: nil,
            appConfig: appConfig,
            app: nil,
            navigator: targetNavigator,
            tabBarConfig: tabBarConfig,
            showsLaunchLoading: false
        )
        navigationController.setViewControllers([openerTab, targetTab], animated: false)

        XCTAssertTrue(targetNavigator.currentTabBarContainer() === targetTab)
    }

    func testLaunchReturnsFalseWithoutANavigationController() async {
        let navigator = DMPNavigator()

        let launched = await navigator.launch(to: "pages/index/index")

        XCTAssertFalse(launched)
    }

    func testLaunchReturnsFalseWhenNavigatorIsNotTheActiveOwner() async {
        let navigationController = UINavigationController()
        navigationController.loadViewIfNeeded()
        let firstNavigator = DMPNavigator()
        firstNavigator.setup(navigationController: navigationController)
        let secondNavigator = DMPNavigator()
        secondNavigator.setup(navigationController: navigationController)
        XCTAssertFalse(firstNavigator.isActiveNavigationOwner())

        let launched = await firstNavigator.launch(to: "pages/index/index")

        XCTAssertFalse(launched)
    }

    func testPrepareInitialTabReturnsNilWithoutAnApp() async {
        let appConfig = DMPAppConfig(appName: "tabs", appId: "tabs-\(UUID().uuidString)")
        let tabBarConfig = DMPTabBarConfig(
            color: "#999999",
            selectedColor: "#000000",
            borderStyle: "black",
            backgroundColor: "#FFFFFF",
            list: [
                DMPTabBarItem(
                    pagePath: "pages/home/index",
                    iconPath: "",
                    selectedIconPath: "",
                    text: "Home"
                ),
            ]
        )
        let tabBarController = DMPTabBarContainerController(
            initialPath: "pages/home/index",
            query: nil,
            appConfig: appConfig,
            app: nil,
            navigator: nil,
            tabBarConfig: tabBarConfig,
            showsLaunchLoading: false
        )

        let record = await tabBarController.prepareInitialTab()

        // DMPNavigator.launch's tab-bar branch relies on this nil short-circuit
        // to return false instead of pushing a blank tab-bar container.
        XCTAssertNil(record)
    }

    func testRouteAPIRegistersMiniProgramLevelMethods() {
        _ = RouteAPI()

        let registered = Set(DMPContainerApi.getAllRegisteredMethods())
        XCTAssertTrue(registered.isSuperset(of: [
            "navigateToMiniProgram",
            "navigateBackMiniProgram",
            "exitMiniProgram",
            "restartMiniProgram",
        ]))
    }

    func testNavigateToMiniProgramRejectsMissingAppIdThroughUnifiedCallbacks() throws {
        _ = RouteAPI()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateToMiniProgram"))
        var callbackTypes: [DMPBridgeCallbackType] = []
        var failure: DMPMap?
        var complete: DMPMap?

        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: -1, appId: "source", webViewId: 1)
        ) { result, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .fail {
                failure = result
            } else if callbackType == .complete {
                complete = result
            }
        }

        XCTAssertEqual(callbackTypes, [.fail, .complete])
        XCTAssertEqual(
            failure?.get("errMsg") as? String,
            "navigateToMiniProgram:fail appId is required"
        )
        XCTAssertEqual(
            complete?.get("errMsg") as? String,
            "navigateToMiniProgram:fail appId is required"
        )
    }

    func testMiniProgramRouteCompleteCarriesSuccessAndFailureErrMsg() {
        let apis = [
            "navigateToMiniProgram",
            "navigateBackMiniProgram",
            "exitMiniProgram",
            "restartMiniProgram",
        ]

        for api in apis {
            var successCallbacks: [(DMPBridgeCallbackType, String?)] = []
            RouteAPI.invokeSuccess(api: api) { result, callbackType in
                successCallbacks.append((callbackType, result.get("errMsg") as? String))
            }
            XCTAssertEqual(successCallbacks.map(\.0), [.success, .complete])
            XCTAssertEqual(successCallbacks.map(\.1), ["\(api):ok", "\(api):ok"])

            var failureCallbacks: [(DMPBridgeCallbackType, String?)] = []
            RouteAPI.invokeFailure(api: api, callback: { result, callbackType in
                failureCallbacks.append((callbackType, result.get("errMsg") as? String))
            }, reason: "test reason")
            XCTAssertEqual(failureCallbacks.map(\.0), [.fail, .complete])
            XCTAssertEqual(
                failureCallbacks.map(\.1),
                ["\(api):fail test reason", "\(api):fail test reason"]
            )
        }
    }

    func testNavigateToMiniProgramRejectsUnsupportedBundledOptions() throws {
        _ = RouteAPI()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateToMiniProgram"))

        let cases: [([String: Any], String)] = [
            (
                ["shortLink": "#mini-program://example"],
                "navigateToMiniProgram:fail shortLink is not supported for bundled mini programs"
            ),
            (
                ["appId": "target", "envVersion": "trial"],
                "navigateToMiniProgram:fail envVersion must be release"
            ),
            (
                ["appId": "target", "noRelaunchIfPathUnchanged": true],
                "navigateToMiniProgram:fail noRelaunchIfPathUnchanged is not supported for bundled mini programs"
            ),
            (
                ["shortLink": 7],
                "navigateToMiniProgram:fail shortLink must be a string"
            ),
            (
                ["appId": "target", "envVersion": 7],
                "navigateToMiniProgram:fail envVersion must be release"
            ),
            (
                ["appId": "target", "noRelaunchIfPathUnchanged": "true"],
                "navigateToMiniProgram:fail noRelaunchIfPathUnchanged must be a boolean"
            ),
            (
                ["appId": "target", "path": 7],
                "navigateToMiniProgram:fail path must be a string"
            ),
            (
                ["appId": "target", "extraData": "invalid"],
                "navigateToMiniProgram:fail extraData must be an object"
            ),
        ]

        for (params, expectedError) in cases {
            var callbackTypes: [DMPBridgeCallbackType] = []
            var failure: DMPMap?
            _ = handler(
                DMPBridgeParam(value: params),
                DMPBridgeEnv(appIndex: -1, appId: "source", webViewId: 1)
            ) { result, callbackType in
                callbackTypes.append(callbackType)
                if callbackType == .fail {
                    failure = result
                }
            }

            XCTAssertEqual(callbackTypes, [.fail, .complete])
            XCTAssertEqual(failure?.get("errMsg") as? String, expectedError)
        }
    }

    func testHiddenOpenerCannotMutateOrDestroyPresentedTarget() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let openerAppId = "hidden-opener-\(UUID().uuidString)"
        let opener = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "opener", appId: openerAppId)
        )
        defer { manager.removeApp(appId: openerAppId) }

        let host = UIViewController()
        let openerPage = UIViewController()
        let targetPage = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers(
            [host, openerPage, targetPage],
            animated: false
        )
        opener.getNavigator()?.setup(navigationController: navigationController)

        let targetNavigator = DMPNavigator()
        targetNavigator.setup(
            navigationController: navigationController,
            preserving: [host, openerPage]
        )
        XCTAssertFalse(opener.getNavigator()?.isActiveNavigationOwner() ?? true)
        XCTAssertTrue(targetNavigator.isActiveNavigationOwner())

        let cases: [(String, [String: Any])] = [
            ("navigateTo", ["url": "pages/hidden/index"]),
            ("exitMiniProgram", [:]),
            ("restartMiniProgram", ["path": "pages/restart/index"]),
        ]
        for (api, params) in cases {
            let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: api))
            let completed = expectation(description: "\(api) rejects hidden opener")
            var callbackTypes: [DMPBridgeCallbackType] = []
            var failure: DMPMap?

            _ = handler(
                DMPBridgeParam(value: params),
                DMPBridgeEnv(appIndex: opener.getAppIndex(), appId: openerAppId, webViewId: 1)
            ) { result, callbackType in
                callbackTypes.append(callbackType)
                if callbackType == .fail {
                    failure = result
                } else if callbackType == .complete {
                    completed.fulfill()
                }
            }

            // MainActor route callbacks can queue behind WebView teardown on a busy CI runner.
            await fulfillment(of: [completed], timeout: 10)
            XCTAssertEqual(callbackTypes, [.fail, .complete])
            XCTAssertEqual(
                failure?.get("errMsg") as? String,
                "\(api):fail source mini program is not currently presented"
            )
            XCTAssertEqual(navigationController.viewControllers.count, 3)
            XCTAssertTrue(navigationController.viewControllers[0] === host)
            XCTAssertTrue(navigationController.viewControllers[1] === openerPage)
            XCTAssertTrue(navigationController.viewControllers[2] === targetPage)
        }
    }

    func testNavigateBackMiniProgramFailsWhenThereIsNoOpener() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let appId = "standalone-\(UUID().uuidString)"
        let app = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "standalone", appId: appId)
        )
        defer { manager.removeApp(appId: appId) }

        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateBackMiniProgram"))
        let completed = expectation(description: "failure and complete callbacks")
        var callbackTypes: [DMPBridgeCallbackType] = []
        var failure: DMPMap?

        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: app.getAppIndex(), appId: appId, webViewId: 1)
        ) { result, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .fail {
                failure = result
            } else if callbackType == .complete {
                completed.fulfill()
            }
        }

        // MainActor route callbacks can queue behind WebView teardown on a busy CI runner.
        await fulfillment(of: [completed], timeout: 10)
        XCTAssertEqual(callbackTypes, [.fail, .complete])
        XCTAssertEqual(
            failure?.get("errMsg") as? String,
            "navigateBackMiniProgram:fail current mini program was not opened by another mini program"
        )
    }

    func testNavigateBackMiniProgramRestoresOpenerThroughTheRealManagerPath() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let openerAppId = "opener-\(UUID().uuidString)"
        let targetAppId = "target-\(UUID().uuidString)"
        let opener = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "opener", appId: openerAppId)
        )
        let target = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "target", appId: targetAppId)
        )
        defer {
            manager.removeApp(appId: openerAppId)
            manager.removeApp(appId: targetAppId)
        }

        let host = UIViewController()
        let openerPage = UIViewController()
        let targetPage = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, openerPage, targetPage], animated: false)
        opener.getNavigator()?.setup(navigationController: navigationController)
        let readOpenerEvents = await attachLifecycleCapture(to: opener)
        // navigateToMiniProgram 先挂起 opener 再把导航所有权交给 target，opener 的
        // App.onHide 就在这一步派发；跨小程序返回时的 onShow 必须与它配对。
        opener.getNavigator()?.suspendForMiniProgramNavigation()
        target.getNavigator()?.setup(
            navigationController: navigationController,
            preserving: [host, openerPage]
        )
        XCTAssertTrue(target.getNavigator()?.isActiveNavigationOwner() ?? false)

        manager.markOpenedByMiniProgramForTesting(target: target, opener: opener)

        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateBackMiniProgram"))
        let completed = expectation(description: "navigateBackMiniProgram completes")
        var callbackTypes: [DMPBridgeCallbackType] = []
        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: target.getAppIndex(), appId: targetAppId, webViewId: 1)
        ) { _, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .complete {
                completed.fulfill()
            }
        }
        await fulfillment(of: [completed], timeout: 1)
        XCTAssertEqual(callbackTypes, [.success, .complete])

        // navigateBackMiniProgram's success callback fires via onAccepted before
        // closeMiniProgram's CATransaction completion, destroy(), and restoreOpener()
        // run. withMiniProgramOperation only clears its in-flight flag once that whole
        // chain returns, so poll it instead of trusting the success/complete callbacks
        // for ordering.
        while manager.isMiniProgramOperationInFlight() {
            await Task.yield()
        }
        await opener.service?.drainPendingContainerMessages()
        waitForNavigationStack(navigationController, toSettleAt: 2)

        // The opener's stack is restored and it becomes the active owner again.
        XCTAssertEqual(navigationController.viewControllers.count, 2)
        XCTAssertTrue(navigationController.viewControllers[0] === host)
        XCTAssertTrue(navigationController.viewControllers[1] === openerPage)
        XCTAssertTrue(opener.getNavigator()?.isActiveNavigationOwner() ?? false)

        // The opener actually receives an appShow carrying the 1038 "mini
        // program back" scene and the target's appId as referrer.
        let openerEvents = readOpenerEvents()
        XCTAssertEqual(openerEvents.map { $0["type"] as? String }, ["appHide", "appShow"])
        let showBody = openerEvents.last?["body"] as? [String: Any]
        XCTAssertEqual(showBody?["scene"] as? Int, DMPScene.fromMiniProgramBack.rawValue)
        let referrerInfo = showBody?["referrerInfo"] as? [String: Any]
        XCTAssertEqual(referrerInfo?["appId"] as? String, targetAppId)

        // A successful navigateBackMiniProgram both destroys the target and
        // consumes the opener context; repeating it against the same index
        // now fails because the target app itself is gone.
        let repeatCompleted = expectation(description: "second navigateBackMiniProgram completes")
        var repeatFailure: DMPMap?
        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: target.getAppIndex(), appId: targetAppId, webViewId: 1)
        ) { result, callbackType in
            if callbackType == .fail {
                repeatFailure = result
            } else if callbackType == .complete {
                repeatCompleted.fulfill()
            }
        }
        await fulfillment(of: [repeatCompleted], timeout: 1)
        XCTAssertEqual(
            repeatFailure?.get("errMsg") as? String,
            "navigateBackMiniProgram:fail invalid app"
        )
    }

    func testEmbeddedOpenerWaitsForItsParentToReappearAfterGuestExit() async throws {
        let manager = DMPAppManager.sharedInstance()
        let navigation = DMPEmbeddedNavigationController()
        let parent = UIViewController()
        let card = UIView(frame: CGRect(x: 0, y: 0, width: 350, height: 320))
        parent.view.addSubview(card)
        navigation.mount(in: card, parent: parent)
        let opener = manager.newAppWithConfig(appConfig: DMPAppConfig(appName: "root", appId: UUID().uuidString))
        let target = manager.newAppWithConfig(appConfig: DMPAppConfig(appName: "guest", appId: UUID().uuidString))
        defer { target.destroy(); opener.destroy() }
        let page = UIViewController()
        navigation.setViewControllers([page], animated: false)
        opener.getNavigator()?.setup(navigationController: navigation)
        let events = await attachLifecycleCapture(to: opener)
        opener.getNavigator()?.suspendForMiniProgramNavigation()
        target.getNavigator()?.setup(navigationController: navigation, preserving: [page])
        navigation.setViewControllers([page, UIViewController()], animated: false)
        manager.markOpenedByMiniProgramForTesting(target: target, opener: opener)
        navigation.beginAppearanceTransition(false, animated: false)
        navigation.endAppearanceTransition()
        XCTAssertFalse(navigation.isPresentedInHost)
        try await target.closeMiniProgram()
        await opener.service?.drainPendingContainerMessages()
        XCTAssertEqual(events().compactMap { $0["type"] as? String }, ["appHide"])
        navigation.beginAppearanceTransition(true, animated: false)
        navigation.endAppearanceTransition()
        await opener.service?.drainPendingContainerMessages()
        XCTAssertEqual(events().compactMap { $0["type"] as? String }, ["appHide", "appShow"])
        let show = events().last?["body"] as? [String: Any]
        XCTAssertEqual(show?["scene"] as? Int, DMPScene.fromMiniProgramBack.rawValue)
    }

    func testOpenerRestoredWhileHostIsBackgroundedGetsItsAppShowOnTheRealForeground() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let openerAppId = "opener-\(UUID().uuidString)"
        let targetAppId = "target-\(UUID().uuidString)"
        let opener = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "opener", appId: openerAppId)
        )
        let target = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "target", appId: targetAppId)
        )
        defer {
            // 宿主可见性是进程级单例状态，失败退出时也要还原，否则污染后续用例。
            NotificationCenter.default.post(
                name: UIApplication.willEnterForegroundNotification,
                object: nil
            )
            manager.removeApp(appId: openerAppId)
            manager.removeApp(appId: targetAppId)
        }

        let host = UIViewController()
        let openerPage = UIViewController()
        let targetPage = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, openerPage, targetPage], animated: false)
        opener.getNavigator()?.setup(navigationController: navigationController)
        let readOpenerEvents = await attachLifecycleCapture(to: opener)
        opener.getNavigator()?.suspendForMiniProgramNavigation()
        target.getNavigator()?.setup(
            navigationController: navigationController,
            preserving: [host, openerPage]
        )
        manager.markOpenedByMiniProgramForTesting(target: target, opener: opener)

        // 用户在返回过程中把宿主切走：跨小程序返回可以整个发生在后台。
        NotificationCenter.default.post(
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        await waitForHostVisible(false, on: manager)
        XCTAssertFalse(manager.isHostVisibleForTesting())

        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateBackMiniProgram"))
        let completed = expectation(description: "navigateBackMiniProgram completes")
        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: target.getAppIndex(), appId: targetAppId, webViewId: 1)
        ) { _, callbackType in
            if callbackType == .complete {
                completed.fulfill()
            }
        }
        await fulfillment(of: [completed], timeout: 1)
        while manager.isMiniProgramOperationInFlight() {
            await Task.yield()
        }
        await opener.service?.drainPendingContainerMessages()
        waitForNavigationStack(navigationController, toSettleAt: 2)

        // opener 拿回了展示关系，但宿主整体不可见——此刻派发 App.onShow 会让账本以为
        // 它已经显示，宿主真正回到前台时那条 show 就被去重掉。
        XCTAssertTrue(opener.getNavigator()?.isActiveNavigationOwner() ?? false)
        XCTAssertEqual(readOpenerEvents().map { $0["type"] as? String }, ["appHide"])

        // 宿主回到前台，这才是本次返回真正的 App.onShow：它必须带上返回场景值和 referrerInfo，
        // 而不是 opener 自己的启动场景。
        NotificationCenter.default.post(
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        await waitForHostVisible(true, on: manager)
        await opener.service?.drainPendingContainerMessages()

        let openerEvents = readOpenerEvents()
        XCTAssertEqual(openerEvents.map { $0["type"] as? String }, ["appHide", "appShow"])
        let showBody = openerEvents.last?["body"] as? [String: Any]
        XCTAssertEqual(showBody?["scene"] as? Int, DMPScene.fromMiniProgramBack.rawValue)
        let referrerInfo = showBody?["referrerInfo"] as? [String: Any]
        XCTAssertEqual(referrerInfo?["appId"] as? String, targetAppId)
    }

    func testExitMiniProgramRestoresOpenerThroughTheRealManagerPath() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let openerAppId = "opener-\(UUID().uuidString)"
        let targetAppId = "target-\(UUID().uuidString)"
        let opener = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "opener", appId: openerAppId)
        )
        let target = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "target", appId: targetAppId)
        )
        defer {
            manager.removeApp(appId: openerAppId)
            manager.removeApp(appId: targetAppId)
        }

        let host = UIViewController()
        let openerPage = UIViewController()
        let targetPage = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, openerPage, targetPage], animated: false)
        opener.getNavigator()?.setup(navigationController: navigationController)
        let readOpenerEvents = await attachLifecycleCapture(to: opener)
        // navigateToMiniProgram 先挂起 opener 再把导航所有权交给 target，opener 的
        // App.onHide 就在这一步派发；跨小程序返回时的 onShow 必须与它配对。
        opener.getNavigator()?.suspendForMiniProgramNavigation()
        target.getNavigator()?.setup(
            navigationController: navigationController,
            preserving: [host, openerPage]
        )

        manager.markOpenedByMiniProgramForTesting(target: target, opener: opener)

        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "exitMiniProgram"))
        let completed = expectation(description: "exitMiniProgram completes")
        var callbackTypes: [DMPBridgeCallbackType] = []
        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: target.getAppIndex(), appId: targetAppId, webViewId: 1)
        ) { _, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .complete {
                completed.fulfill()
            }
        }
        await fulfillment(of: [completed], timeout: 1)
        XCTAssertEqual(callbackTypes, [.success, .complete])

        // exitMiniProgram's success callback fires via onAccepted before
        // closeMiniProgram's CATransaction completion, destroy(), and restoreOpener()
        // run. withMiniProgramOperation only clears its in-flight flag once that whole
        // chain returns, so poll it instead of trusting the success/complete callbacks
        // for ordering.
        while manager.isMiniProgramOperationInFlight() {
            await Task.yield()
        }
        await opener.service?.drainPendingContainerMessages()
        waitForNavigationStack(navigationController, toSettleAt: 2)

        XCTAssertEqual(navigationController.viewControllers.count, 2)
        XCTAssertTrue(opener.getNavigator()?.isActiveNavigationOwner() ?? false)

        // exitMiniProgram carries no extraData, unlike navigateBackMiniProgram.
        let openerEvents = readOpenerEvents()
        XCTAssertEqual(openerEvents.map { $0["type"] as? String }, ["appHide", "appShow"])
        let showBody = openerEvents.last?["body"] as? [String: Any]
        XCTAssertEqual(showBody?["scene"] as? Int, DMPScene.fromMiniProgramBack.rawValue)
        let referrerInfo = showBody?["referrerInfo"] as? [String: Any]
        XCTAssertEqual(referrerInfo?["appId"] as? String, targetAppId)
        XCTAssertNil(referrerInfo?["extraData"])
    }

    func testHostCloseMiniProgramUsesTheNormalExitPath() async throws {
        let manager = DMPAppManager.sharedInstance()
        let appId = "host-close-\(UUID().uuidString)"
        let app = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "host-close", appId: appId)
        )
        defer { manager.removeApp(appId: appId) }

        let host = UIViewController()
        let page = UIViewController()
        let navigationController = UINavigationController()
        navigationController.setViewControllers([host, page], animated: false)
        app.getNavigator()?.setup(
            navigationController: navigationController,
            preserving: [host]
        )

        try await app.closeMiniProgram()
        waitForNavigationStack(navigationController, toSettleAt: 1)

        XCTAssertEqual(navigationController.viewControllers.count, 1)
        XCTAssertTrue(navigationController.viewControllers.first === host)
        XCTAssertNil(manager.getApp(appIndex: app.getAppIndex()))
    }

    func testHostCloseConvenienceUsesTheExitManagerAcrossIOSAndHarmony() throws {
        let repositoryRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let iosApp = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "iOS/dimina/DiminaKit/App/DMPApp.swift"
            ),
            encoding: .utf8
        )
        let harmonyApp = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "harmony/dimina/src/main/ets/DApp/DMPApp.ets"
            ),
            encoding: .utf8
        )

        XCTAssertTrue(iosApp.contains("public func closeMiniProgram() async throws"))
        XCTAssertTrue(iosApp.contains("exitMiniProgram(self, onAccepted: {})"))
        XCTAssertTrue(harmonyApp.contains("public closeMiniProgram(): Promise<void>"))
        XCTAssertTrue(harmonyApp.contains("exitMiniProgram(this, async"))
    }

    func testRestartMiniProgramRequiresPathThroughUnifiedCallbacks() throws {
        _ = RouteAPI()
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "restartMiniProgram"))
        var callbackTypes: [DMPBridgeCallbackType] = []
        var failure: DMPMap?

        _ = handler(
            DMPBridgeParam(value: [:]),
            DMPBridgeEnv(appIndex: -1, appId: "source", webViewId: 1)
        ) { result, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .fail {
                failure = result
            }
        }

        XCTAssertEqual(callbackTypes, [.fail, .complete])
        XCTAssertEqual(
            failure?.get("errMsg") as? String,
            "restartMiniProgram:fail path is required"
        )
    }

    func testLaunchConfigCarriesMiniProgramSceneAndReferrerInfo() {
        let launchConfig = DMPLaunchConfig(
            appEntryPath: "pages/detail/index",
            scene: DMPScene.fromMiniProgram.rawValue,
            referrerInfo: [
                "appId": "opener",
                "extraData": ["token": "abc"],
            ]
        )

        XCTAssertEqual(launchConfig.scene, 1037)
        XCTAssertEqual(launchConfig.referrerInfo?["appId"] as? String, "opener")
        XCTAssertEqual(
            (launchConfig.referrerInfo?["extraData"] as? [String: String])?["token"],
            "abc"
        )
        XCTAssertEqual(DMPScene.fromMiniProgramBack.rawValue, 1038)
    }

    func testInitialResourceMessageCarriesLaunchQueryAndOptionalReferrer() {
        let body = DMPContainer.makeResourceBody(
            webViewId: 7,
            appId: "target",
            pagePath: "pages/detail/index",
            root: "main",
            launchConfig: DMPLaunchConfig(
                appEntryPath: "pages/detail/index",
                query: ["ticket": "42"],
                scene: DMPScene.fromMiniProgram.rawValue,
                referrerInfo: ["appId": "opener"]
            )
        )

        XCTAssertEqual((body["query"] as? [String: Any])?["ticket"] as? String, "42")
        XCTAssertEqual(body["scene"] as? Int, 1037)
        XCTAssertEqual(
            (body["referrerInfo"] as? [String: Any])?["appId"] as? String,
            "opener"
        )

        let defaultBody = DMPContainer.makeResourceBody(
            webViewId: 8,
            appId: "standalone",
            pagePath: "pages/home/index",
            root: "main",
            launchConfig: nil
        )
        XCTAssertEqual((defaultBody["query"] as? [String: Any])?.count, 0)
        XCTAssertEqual(defaultBody["scene"] as? Int, 1001)
        XCTAssertNil(defaultBody["referrerInfo"])
    }

    func testContainerInitializationReplaysPendingExtModules() {
        let manager = DMPAppManager.sharedInstance()
        let moduleName = "navigation-test-\(UUID().uuidString)"
        manager.registerExtModule(moduleName) { _, _, _ in nil }

        let app = manager.newAppWithConfig(
            appConfig: DMPAppConfig(
                appName: "ext-target",
                appId: "ext-target-\(UUID().uuidString)"
            )
        )
        defer { app.destroy() }

        app.initContainer()

        XCTAssertNotNil(app.container?.extModules[moduleName])
    }

    func testReturnedAppShowKeepsOpenerPathAndQuery() async throws {
        let app = DMPApp(
            appConfig: DMPAppConfig(appName: "opener", appId: "opener-\(UUID().uuidString)"),
            appIndex: -1
        )
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }

        await app.openPage(
            launchConfig: DMPLaunchConfig(
                appEntryPath: "pages/detail/index",
                query: ["ticket": "42"]
            )
        )

        let received = expectation(description: "appShow reaches opener service")
        var receivedBody: [String: Any]?
        service.getEngine().registerMethod(name: "captureReturnedAppShow") { value in
            let message = value.toDictionary() as? [String: Any]
            receivedBody = message?["body"] as? [String: Any]
            received.fulfill()
            return nil
        }
        _ = await service.evaluateScript(
            "DiminaServiceBridge.onMessage = function(message) { captureReturnedAppShow(message); };"
        )

        app.notifyAppShow(
            scene: DMPScene.fromMiniProgramBack.rawValue,
            referrerInfo: ["appId": "target"]
        )
        await fulfillment(of: [received], timeout: 1)

        XCTAssertEqual(receivedBody?["path"] as? String, "pages/detail/index")
        XCTAssertEqual(
            (receivedBody?["query"] as? [String: Any])?["ticket"] as? String,
            "42"
        )
        XCTAssertEqual(receivedBody?["scene"] as? Int, 1038)
        XCTAssertEqual(
            (receivedBody?["referrerInfo"] as? [String: Any])?["appId"] as? String,
            "target"
        )
    }

    func testRetainedHostReentryWhileBackgroundedDefersShowUntilForeground() async throws {
        let manager = DMPAppManager.sharedInstance()
        let app = manager.appWithConfig(appConfig: DMPAppConfig(
            appName: "retained-visibility", appId: "retained-visibility-\(UUID().uuidString)"
        ))
        defer { app.destroy() }
        let readEvents = await attachLifecycleCapture(to: app)
        app.render = DMPRender(app: app)
        let navigator = try XCTUnwrap(app.getNavigator())
        let navigation = UINavigationController(rootViewController: UIViewController())
        navigator.setup(navigationController: navigation)
        _ = await navigator.launch(to: "pages/index/index", animated: false, showsLaunchLoading: false)
        await navigator.hideMiniProgram()
        await app.service?.drainPendingContainerMessages()
        let showsBefore = readEvents().filter { $0["type"] as? String == "appShow" }.count

        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        await waitForHostVisible(false, on: manager)
        XCTAssertFalse(manager.isHostVisibleForTesting())
        navigator.setup(navigationController: navigation)
        await app.launch(launchConfig: DMPLaunchConfig(
            appEntryPath: "pages/index/index", query: ["id": "2", "from": "second"], scene: 1011
        ))
        await app.service?.drainPendingContainerMessages()
        XCTAssertTrue(navigator.isActiveNavigationOwner())
        XCTAssertEqual(readEvents().filter { $0["type"] as? String == "appShow" }.count, showsBefore)

        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        await waitForHostVisible(true, on: manager)
        await app.service?.drainPendingContainerMessages()
        let shows = readEvents().filter { $0["type"] as? String == "appShow" }
        XCTAssertEqual(shows.count, showsBefore + 1)
        let body = try XCTUnwrap(shows.last?["body"] as? [String: Any])
        XCTAssertEqual(body["path"] as? String, "pages/index/index")
        XCTAssertEqual(body["query"] as? [String: String], ["id": "2", "from": "second"])
        XCTAssertEqual(body["scene"] as? Int, 1011)
        await navigator.hideMiniProgram()
    }

    func testHostReentryUpdatesVisibleAppAndUsesCurrentPageAcrossForegroundCycles() async throws {
        let app = DMPAppManager.sharedInstance().appWithConfig(appConfig: DMPAppConfig(
            appName: "entry-options", appId: "entry-options-\(UUID().uuidString)"
        ))
        defer { app.destroy() }
        let readEvents = await attachLifecycleCapture(to: app)
        app.render = DMPRender(app: app)
        let navigator = try XCTUnwrap(app.getNavigator())
        let navigation = UINavigationController(rootViewController: UIViewController())
        navigator.setup(navigationController: navigation)
        _ = await navigator.launch(to: "pages/index/index", query: ["id": "1"], animated: false, showsLaunchLoading: false)
        let originalRecord = navigator.getTopPageRecord()
        await app.launch(launchConfig: DMPLaunchConfig(appEntryPath: "pages/detail/index?id=2&from=second"))
        await app.service?.drainPendingContainerMessages()
        var body = try XCTUnwrap(readEvents().last { $0["type"] as? String == "appShow" }?["body"] as? [String: Any])
        XCTAssertEqual(body["query"] as? [String: String], ["id": "2", "from": "second"])
        XCTAssertEqual(body["path"] as? String, "pages/detail/index")
        XCTAssertEqual(navigator.getTopPageRecord()?.webViewId, originalRecord?.webViewId)

        app.notifyMiniProgramHide()
        app.notifyMiniProgramShow()
        await app.service?.drainPendingContainerMessages()
        body = try XCTUnwrap(readEvents().last { $0["type"] as? String == "appShow" }?["body"] as? [String: Any])
        XCTAssertEqual(body["query"] as? [String: String], ["id": "1"])

        XCTAssertEqual(body["path"] as? String, "pages/index/index")
        await app.launch(launchConfig: DMPLaunchConfig(appEntryPath: "pages/detail/index"))
        await app.service?.drainPendingContainerMessages()
        body = try XCTUnwrap(readEvents().last { $0["type"] as? String == "appShow" }?["body"] as? [String: Any])
        XCTAssertEqual((body["query"] as? [String: Any])?.count, 0)

        await app.launch(launchConfig: DMPLaunchConfig())
        await app.service?.drainPendingContainerMessages()
        body = try XCTUnwrap(readEvents().last { $0["type"] as? String == "appShow" }?["body"] as? [String: Any])
        XCTAssertEqual(body["path"] as? String, "pages/index/index")
        XCTAssertEqual(body["query"] as? [String: String], ["id": "1"])
        XCTAssertFalse(navigation.viewControllers.isEmpty)
    }

    func testNavigateBackMiniProgramLifecycleRunsOnceInOrder() async {
        let events = await captureMiniProgramLifecycle(rounds: [(
            DMPScene.fromMiniProgramBack.rawValue,
            ["appId": "target", "extraData": ["source": "navigateBackMiniProgram"]]
        )])

        XCTAssertEqual(events, ["pageHide", "appHide", "appShow", "pageShow"])
    }

    func testExitMiniProgramLifecycleRunsOnceInOrder() async {
        let events = await captureMiniProgramLifecycle(rounds: [(
            DMPScene.fromMiniProgramBack.rawValue,
            ["appId": "target"]
        )])

        XCTAssertEqual(events, ["pageHide", "appHide", "appShow", "pageShow"])
    }

    func testFailedTargetLaunchRollsLifecycleBackOnceInOrder() async {
        let events = await captureMiniProgramLifecycle(rounds: [(nil, nil)])

        XCTAssertEqual(events, ["pageHide", "appHide", "appShow", "pageShow"])
    }

    func testCrossMiniProgramLifecycleRemainsBalancedAcrossTwoRounds() async {
        let events = await captureMiniProgramLifecycle(rounds: [
            (DMPScene.fromMiniProgramBack.rawValue, ["appId": "target"]),
            (DMPScene.fromMiniProgramBack.rawValue, ["appId": "target"]),
        ])

        XCTAssertEqual(events, [
            "pageHide", "appHide", "appShow", "pageShow",
            "pageHide", "appHide", "appShow", "pageShow",
        ])
    }

    func testPageLifecyclePreservesEachBridgeIdentityInDispatchOrder() async {
        let app = DMPApp(
            appConfig: DMPAppConfig(
                appName: "page-lifecycle",
                appId: "page-lifecycle-\(UUID().uuidString)"
            ),
            appIndex: -1
        )
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }
        let recorder = await recordContainerMessages(on: service, as: "capturePageLifecycle")
        app.markAppRuntimeReady()
        let lifecycle = DMPPageLifecycle(app: app)

        lifecycle.onShow(webviewId: 101)
        lifecycle.onShow(webviewId: 202)
        lifecycle.onHide(webviewId: 101)
        lifecycle.onHide(webviewId: 202)
        lifecycle.onUnload(webviewId: 202)
        lifecycle.onUnload(webviewId: 101)
        await service.drainPendingContainerMessages()

        XCTAssertEqual(recorder.types, [
            "pageShow", "pageShow",
            "pageHide", "pageHide",
            "pageUnload", "pageUnload",
        ])
        XCTAssertEqual(recorder.bridgeIds(for: "pageShow"), [101, 202])
        XCTAssertEqual(recorder.bridgeIds(for: "pageHide"), [101, 202])
        XCTAssertEqual(recorder.bridgeIds(for: "pageUnload"), [202, 101])
    }

    func testNativeCrossMiniProgramEntriesUseTheRoutePageDispatcher() throws {
        let repositoryRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let iosNavigator = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "iOS/dimina/DiminaKit/Navigator/DMPNavigator.swift"
            ),
            encoding: .utf8
        )
        let iosApp = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "iOS/dimina/DiminaKit/App/DMPApp.swift"
            ),
            encoding: .utf8
        )
        let harmonyApp = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "harmony/dimina/src/main/ets/DApp/DMPApp.ets"
            ),
            encoding: .utf8
        )
        let harmonyNavigator = try String(
            contentsOf: repositoryRoot.appendingPathComponent(
                "harmony/dimina/src/main/ets/Navigator/DMPNavigator.ets"
            ),
            encoding: .utf8
        )

        XCTAssertTrue(iosNavigator.contains("dispatchPageHide(webViewId:"))
        XCTAssertTrue(iosNavigator.contains("dispatchPageShow(webViewId:"))
        XCTAssertTrue(
            iosNavigator.contains("app.notifyMiniProgramHide()")
                || iosNavigator.contains("app?.notifyMiniProgramHide()")
        )
        XCTAssertTrue(iosNavigator.contains("app?.notifyMiniProgramShow(scene:"))
        XCTAssertTrue(iosApp.contains("notifyMiniProgramHide(webViewId: getCurrentWebViewId())"))
        XCTAssertTrue(iosApp.contains("webViewId: getCurrentWebViewId(),"))
        XCTAssertTrue(harmonyApp.contains("navigatorManager.dispatchPageHide(bridgeId)"))
        XCTAssertTrue(harmonyApp.contains("navigatorManager.dispatchPageShow(bridgeId)"))
        XCTAssertTrue(harmonyNavigator.contains("dispatchPageHide(webViewId: number)"))
        XCTAssertTrue(harmonyNavigator.contains("dispatchPageShow(webViewId: number)"))
        XCTAssertEqual(iosNavigator.components(separatedBy: "pageLifecycle?.onHide").count - 1, 1)
        XCTAssertEqual(iosNavigator.components(separatedBy: "pageLifecycle?.onShow").count - 1, 1)
        XCTAssertEqual(harmonyNavigator.components(separatedBy: "this.pageLifecycle.onHide").count - 1, 1)
        XCTAssertEqual(harmonyNavigator.components(separatedBy: "this.pageLifecycle.onShow").count - 1, 1)

        let appHide = try XCTUnwrap(harmonyApp.range(of: "type: 'appHide'"))
        let pageHide = try XCTUnwrap(
            harmonyApp.range(of: "navigatorManager.dispatchPageHide(bridgeId)")
        )
        let appShow = try XCTUnwrap(harmonyApp.range(of: "type: 'appShow'"))
        let pageShow = try XCTUnwrap(
            harmonyApp.range(of: "navigatorManager.dispatchPageShow(bridgeId)")
        )
        XCTAssertLessThan(pageHide.lowerBound, appHide.lowerBound)
        XCTAssertLessThan(appShow.lowerBound, pageShow.lowerBound)
    }

    func testServiceEngineResolversStayIsolatedAfterTargetDestroy() {
        var opener: DMPApp? = DMPApp(
            appConfig: DMPAppConfig(appName: "opener", appId: "opener-\(UUID().uuidString)"),
            appIndex: -1
        )
        var target: DMPApp? = DMPApp(
            appConfig: DMPAppConfig(appName: "target", appId: "target-\(UUID().uuidString)"),
            appIndex: -2
        )
        let openerService = DMPService(app: opener!)
        let targetService = DMPService(app: target!)
        opener?.service = openerService
        target?.service = targetService
        defer {
            openerService.destroy()
            targetService.destroy()
            opener?.destroy()
        }

        XCTAssertTrue(openerService.getEngine().resolveApp() === opener)
        XCTAssertTrue(targetService.getEngine().resolveApp() === target)

        target?.destroy()

        // The caller can still strongly retain a destroyed app while the old
        // engine drains. Its service generation must already be detached.
        XCTAssertNotNil(target)
        XCTAssertNil(targetService.getEngine().resolveApp())
        XCTAssertTrue(openerService.getEngine().resolveApp() === opener)
        target = nil
        opener = nil
    }

    func testOldContainerCallbackCannotReachReplacementService() async {
        let app = DMPApp(
            appConfig: DMPAppConfig(
                appName: "callback-generation",
                appId: "callback-generation-\(UUID().uuidString)"
            ),
            appIndex: -1
        )
        let replacementService = DMPService(app: app)
        app.service = replacementService
        defer {
            replacementService.destroy()
            app.service = nil
            app.container = nil
        }

        var oldContainer: DMPContainer? = DMPContainer(app: app)
        app.container = oldContainer
        let staleCallback = oldContainer?.makeBridgeCallback(
            param: DMPBridgeParam(value: [
                "success": "old-success",
                "complete": "old-complete",
            ])
        )
        weak var weakOldContainer: DMPContainer?
        weakOldContainer = oldContainer

        app.container = DMPContainer(app: app)
        oldContainer = nil
        XCTAssertNil(weakOldContainer)

        var replacementCallbackCount = 0
        replacementService.getEngine().registerMethod(name: "captureStaleCallback") { _ in
            replacementCallbackCount += 1
            return nil
        }
        _ = await replacementService.evaluateScript(
            "DiminaServiceBridge.onMessage = function(message) { captureStaleCallback(message); };"
        )

        staleCallback?(DMPMap(["errMsg": "stale:ok"]), .success)
        staleCallback?(DMPMap(["errMsg": "stale:ok"]), .complete)
        await replacementService.drainPendingContainerMessages()

        XCTAssertEqual(replacementCallbackCount, 0)
    }

    func testClearingAppInvalidatesUploadEventOwnerTokens() {
        let appId = "upload-generation-\(UUID().uuidString)"
        let taskId = "task"
        let ownerToken = NetworkAPI.activateUploadTask(appId: appId, taskId: taskId)
        defer { NetworkAPI.clearApp(appId) }

        XCTAssertTrue(
            NetworkAPI.isUploadTaskActive(
                appId: appId,
                taskId: taskId,
                ownerToken: ownerToken
            )
        )

        NetworkAPI.clearApp(appId)

        XCTAssertFalse(
            NetworkAPI.isUploadTaskActive(
                appId: appId,
                taskId: taskId,
                ownerToken: ownerToken
            )
        )
    }

    func testAcceptedCallbackDrainsBeforeEngineTeardown() async {
        let engine = DMPEngine()
        let received = expectation(description: "accepted callbacks run before teardown")
        received.expectedFulfillmentCount = 2
        var events: [String] = []
        engine.registerMethod(name: "restartAccepted") { value in
            events.append(value.toString() ?? "")
            received.fulfill()
            return nil
        }

        // RouteAPI enqueues success and complete synchronously at the restart
        // commit point, then DMPApp destroys the old engine immediately.
        engine.enqueueScript("restartAccepted('success')")
        engine.enqueueScript("restartAccepted('complete')")
        engine.destroy()

        await fulfillment(of: [received], timeout: 1)
        XCTAssertEqual(events, ["success", "complete"])
    }

    func testServiceDrainWaitsForCallbacksBeforeNativeTeardown() async {
        let app = DMPApp(
            appConfig: DMPAppConfig(appName: "drain", appId: "drain-\(UUID().uuidString)"),
            appIndex: -1
        )
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }

        var resolverWasLive = false
        service.getEngine().registerMethod(name: "callbackBeforeTeardown") { _ in
            resolverWasLive = service.getEngine().resolveApp() === app
            return nil
        }
        _ = await service.evaluateScript(
            "DiminaServiceBridge.onMessage = function() { callbackBeforeTeardown({}); };"
        )

        service.fromContainer(data: DMPMap(["type": "triggerCallback", "body": [:]]))
        await service.drainPendingContainerMessages()

        XCTAssertTrue(resolverWasLive)
    }

    func testMiniProgramOperationGuardRejectsOverlapAndReleases() async throws {
        let manager = DMPAppManager.sharedInstance()
        let entered = expectation(description: "first operation entered")
        var releaseFirst: CheckedContinuation<Void, Never>?

        let firstOperation = Task { @MainActor in
            try await manager.withMiniProgramOperation {
                entered.fulfill()
                await withCheckedContinuation { continuation in
                    releaseFirst = continuation
                }
            }
        }
        await fulfillment(of: [entered], timeout: 1)

        do {
            try await manager.withMiniProgramOperation {}
            XCTFail("overlapping operation must be rejected")
        } catch {
            XCTAssertEqual(
                error.localizedDescription,
                "another mini program operation is in progress"
            )
        }

        releaseFirst?.resume()
        releaseFirst = nil
        try await firstOperation.value

        try await manager.withMiniProgramOperation {}
    }

    func testPageRouteIsRejectedWhileMiniProgramOperationIsInFlight() async throws {
        _ = RouteAPI()
        let manager = DMPAppManager.sharedInstance()
        let appId = "route-during-mini-op-\(UUID().uuidString)"
        let app = manager.newAppWithConfig(
            appConfig: DMPAppConfig(appName: "source", appId: appId)
        )
        defer { manager.removeApp(appId: appId) }

        let existingPage = UIViewController()
        let navigationController = UINavigationController(rootViewController: existingPage)
        app.getNavigator()?.setup(navigationController: navigationController)
        let handler = try XCTUnwrap(DMPContainerApi.getHandler(for: "navigateTo"))

        let entered = expectation(description: "mini operation entered")
        var releaseOperation: CheckedContinuation<Void, Never>?
        let operation = Task { @MainActor in
            try await manager.withMiniProgramOperation {
                entered.fulfill()
                await withCheckedContinuation { continuation in
                    releaseOperation = continuation
                }
            }
        }
        await fulfillment(of: [entered], timeout: 1)

        let completed = expectation(description: "page route rejected")
        var callbackTypes: [DMPBridgeCallbackType] = []
        var failure: DMPMap?
        _ = handler(
            DMPBridgeParam(value: ["url": "pages/race/index"]),
            DMPBridgeEnv(appIndex: app.getAppIndex(), appId: appId, webViewId: 1)
        ) { result, callbackType in
            callbackTypes.append(callbackType)
            if callbackType == .fail {
                failure = result
            } else if callbackType == .complete {
                completed.fulfill()
            }
        }
        await fulfillment(of: [completed], timeout: 1)

        XCTAssertEqual(callbackTypes, [.fail, .complete])
        XCTAssertEqual(
            failure?.get("errMsg") as? String,
            "navigateTo:fail another mini program operation is in progress"
        )
        XCTAssertEqual(navigationController.viewControllers.count, 1)
        XCTAssertTrue(navigationController.viewControllers[0] === existingPage)

        releaseOperation?.resume()
        releaseOperation = nil
        try await operation.value
    }

    func testBundledTargetConfigIsResolvedByResourceManager() throws {
        // Use a checked-in shared/jsapp fixture. Locally installed mini programs
        // are gitignored and therefore do not exist in a clean CI checkout.
        let config = try XCTUnwrap(
            DMPResourceManager.getDMPAppConfig(appId: "wxe5f52902cf4de896")
        )

        XCTAssertEqual(config.appId, "wxe5f52902cf4de896")
        XCTAssertEqual(config.path, "page/tabBar/component/index")
    }

    func testContainerReloadResetClearsTransientLoadingAndNavigationState() {
        let container = DMPContainer()
        container.isNavigating = true
        container.hasLoadResource(webViewId: 7, type: .serviceLoaded)
        container.hasLoadResource(webViewId: 7, type: .renderLoaded)

        XCTAssertTrue(container.isResourceLoaded(webViewId: 7))

        container.resetForReload()

        XCTAssertFalse(container.isNavigating)
        XCTAssertFalse(container.isResourceLoaded(webViewId: 7))
    }

    func testStalePageCannotClearLoadingObserverOfReusedWebView() {
        let webview = DMPWebview(delegate: nil, appName: "test", appId: "test")
        let oldPageToken = UUID()
        let newPageToken = UUID()
        var loadingStates: [Bool] = []

        webview.setLoadingStateObserver(ownerToken: oldPageToken) { _ in
            XCTFail("The old page observer must be replaced")
        }
        webview.setLoadingStateObserver(ownerToken: newPageToken) { isLoading in
            loadingStates.append(isLoading)
        }

        webview.clearLoadingStateObserver(ownerToken: oldPageToken)
        webview.poolState = .loading
        webview.poolState = .ready

        XCTAssertEqual(loadingStates, [true, false])

        webview.clearLoadingStateObserver(ownerToken: newPageToken)
        webview.poolState = .loading

        XCTAssertEqual(loadingStates, [true, false])
    }

    private final class ContainerMessageRecorder {
        var types: [String] = []
        var messages: [[String: Any]] = []

        func bridgeIds(for type: String) -> [Int] {
            return messages.compactMap { message in
                guard message["type"] as? String == type,
                      let body = message["body"] as? [String: Any]
                else {
                    return nil
                }
                return (body["bridgeId"] as? NSNumber)?.intValue
            }
        }
    }

    private struct RoutingFixture {
        let app: DMPApp
        let service: DMPService
        let navigator: DMPNavigator
        let navigationController: UINavigationController
        let recorder: ContainerMessageRecorder
    }

    private func makeRoutingFixture(
        name: String,
        includesHost: Bool = true,
        bundleConfig: DMPBundleAppConfig? = nil,
        registeredWithManager: Bool = false,
        navigation: UINavigationController? = nil
    ) async -> RoutingFixture {
        let appConfig = DMPAppConfig(appName: name, appId: "\(name)-\(UUID().uuidString)")
        let app = registeredWithManager
            ? DMPAppManager.sharedInstance().appWithConfig(appConfig: appConfig)
            : DMPApp(appConfig: appConfig, appIndex: -1)
        app.setBundleAppConfigForTesting(bundleConfig)
        let service = DMPService(app: app)
        app.service = service
        app.render = DMPRender(app: app)
        let methodName = "capture_\(name.replacingOccurrences(of: "-", with: "_"))"
        let recorder = await recordContainerMessages(on: service, as: methodName)
        app.markAppRuntimeReady()

        let navigator = app.getNavigator()!
        let navigationController = navigation ?? UINavigationController()
        if includesHost {
            navigationController.setViewControllers([UIViewController()], animated: false)
        }
        navigator.setup(navigationController: navigationController)

        return RoutingFixture(
            app: app,
            service: service,
            navigator: navigator,
            navigationController: navigationController,
            recorder: recorder
        )
    }

    private func destroyRoutingFixture(_ fixture: RoutingFixture) {
        fixture.navigationController.viewControllers.forEach { controller in
            if let pageController = controller as? DMPPageController {
                pageController.markTeardownReason(.exit)
                pageController.destroy()
            }
            if let tabBarController = controller as? DMPTabBarContainerController {
                tabBarController.markTeardownReason(.exit)
                tabBarController.destroy()
            }
        }
        fixture.app.service = nil
        fixture.service.destroy()
        fixture.app.render = nil
    }

    private func makeTabbedBundleConfig() -> DMPBundleAppConfig {
        let pagePaths = [
            "pages/home/index",
            "pages/settings/index",
            "pages/detail/index",
        ]
        let modules = Dictionary(uniqueKeysWithValues: pagePaths.map {
            ($0, ["root": "main"] as [String: Any])
        })
        return DMPBundleAppConfig(data: [
            "app": [
                "pages": pagePaths,
                "entryPagePath": "pages/home/index",
                "tabBar": [
                    "list": [
                        ["pagePath": "pages/home/index", "text": "Home"],
                        ["pagePath": "pages/settings/index", "text": "Settings"],
                    ],
                ],
            ] as [String: Any],
            "modules": modules,
        ])
    }

    /// 容器发往 service 的全部消息类型，按到达顺序记录——断言「没有派发某个生命周期」
    /// 需要看到完整序列，只挑白名单会让多余的一条消息静默通过。
    private func recordContainerMessages(
        on service: DMPService,
        as methodName: String
    ) async -> ContainerMessageRecorder {
        let recorder = ContainerMessageRecorder()
        service.getEngine().registerMethod(name: methodName) { value in
            if let message = value.toDictionary() as? [String: Any] {
                recorder.messages.append(message)
                guard let type = message["type"] as? String else { return nil }
                recorder.types.append(type)
            }
            return nil
        }
        _ = await service.evaluateScript(
            "DiminaServiceBridge.onMessage = function(message) { \(methodName)(message); };"
        )
        return recorder
    }

    private func captureMiniProgramLifecycle(
        rounds: [(scene: Int?, referrerInfo: [String: Any]?)]
    ) async -> [String] {
        let app = DMPApp(
            appConfig: DMPAppConfig(appName: "lifecycle", appId: "lifecycle-\(UUID().uuidString)"),
            appIndex: -1
        )
        let service = DMPService(app: app)
        app.service = service
        defer {
            app.service = nil
            service.destroy()
        }

        var events: [String] = []
        service.getEngine().registerMethod(name: "captureMiniProgramLifecycle") { value in
            let message = value.toDictionary() as? [String: Any]
            if let type = message?["type"] as? String,
               ["appHide", "pageHide", "appShow", "pageShow"].contains(type)
            {
                events.append(type)
            }
            return nil
        }
        _ = await service.evaluateScript(
            "DiminaServiceBridge.onMessage = function(message) { captureMiniProgramLifecycle(message); };"
        )
        app.markAppRuntimeReady()

        for round in rounds {
            app.notifyMiniProgramHide(webViewId: 7)
            app.notifyMiniProgramShow(
                webViewId: 7,
                scene: round.scene,
                referrerInfo: round.referrerInfo
            )
        }
        await service.drainPendingContainerMessages()
        return events
    }

    /// Wires a real `DMPService` onto `app` and captures every lifecycle
    /// message it receives, so a test can drive `app` through the real
    /// `DMPAppManager` navigation paths and observe what actually reaches
    /// the service layer instead of asserting on internal call sites.
    private func attachLifecycleCapture(to app: DMPApp) async -> () -> [[String: Any]] {
        let service = DMPService(app: app)
        app.service = service
        var events: [[String: Any]] = []
        service.getEngine().registerMethod(name: "captureMiniProgramLifecycle") { value in
            if let message = value.toDictionary() as? [String: Any],
               let type = message["type"] as? String,
               ["appHide", "pageHide", "appShow", "pageShow"].contains(type)
            {
                events.append(message)
            }
            return nil
        }
        _ = await service.evaluateScript(
            "DiminaServiceBridge.onMessage = function(message) { captureMiniProgramLifecycle(message); };"
        )
        app.markAppRuntimeReady()
        return { events }
    }

    /// The manager closes the target with an animated pop. A navigation controller that is not
    /// in a window can still report the pre-pop stack when `closeMiniProgram`'s CATransaction
    /// completion - and with it the manager's in-flight flag - has already run, because the
    /// transition itself only advances on the run loop. Spin it until the stack settles so the
    /// assertions measure the pop rather than the transition's timing; a pop that never lands
    /// still fails on the assertion that follows.
    private func waitForNavigationStack(
        _ navigationController: UINavigationController,
        toSettleAt count: Int
    ) {
        let deadline = Date().addingTimeInterval(2)
        while navigationController.viewControllers.count != count, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.01))
        }
    }

    /// 宿主前后台通知要经 NotificationCenter 的 main queue 和一次 MainActor Task 两跳才生效，
    /// 只能挂起等待——同步空转 run loop 不会让这两跳跑起来。条件始终不成立时超时返回，
    /// 由随后的断言给出失败。
    private func waitForHostVisible(
        _ expected: Bool,
        on manager: DMPAppManager,
        timeout: TimeInterval = 2
    ) async {
        let deadline = Date().addingTimeInterval(timeout)
        while manager.isHostVisibleForTesting() != expected, Date() < deadline {
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    private func renderedPixel(in snapshot: UIImage, at point: CGPoint) throws -> [UInt8] {
        let cgImage = try XCTUnwrap(snapshot.cgImage)
        let bounds = CGRect(
            x: floor(point.x * snapshot.scale),
            y: CGFloat(cgImage.height) - floor(point.y * snapshot.scale) - 1,
            width: 1, height: 1
        )
        let colorSpace = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let context = CIContext()
        var pixel = [UInt8](repeating: 0, count: 4)
        pixel.withUnsafeMutableBytes { bytes in
            context.render(CIImage(cgImage: cgImage), toBitmap: bytes.baseAddress!, rowBytes: 4,
                           bounds: bounds, format: .RGBA8, colorSpace: colorSpace)
        }
        return pixel
    }

    private func capsules(in view: UIView) -> [UIView] {
        let current = view.accessibilityIdentifier == "dimina.navigation.capsule" ? [view] : []
        return current + view.subviews.flatMap(capsules(in:))
    }
}
