import Testing
import UIKit
@testable import dimina

extension DMPUIIntegrationTests {
    @Suite
    @MainActor
    struct LoadingSequenceTests {
        private let api = InteractionAPI()
        private let env = DMPBridgeEnv(appIndex: -1, appId: "loading-sequence", webViewId: 1)

        private func call(_ name: String, title: String = "Loading") {
            let handler = name == "showLoading" ? api.showLoading : api.hideLoading
            _ = handler(DMPBridgeParam(value: ["title": title, "mask": true]), env, nil)
        }
        private func drainMainQueue() async {
            // Both the bridge and presenter enqueue UI work in the existing implementation.
            for _ in 0..<3 {
                await withCheckedContinuation { continuation in
                    DispatchQueue.main.async { continuation.resume() }
                }
            }
        }
        private func windows() -> [UIWindow] {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows).filter { $0.windowLevel == .alert + 1 && !$0.isHidden }
        }
        private func contains(_ view: UIView, title: String) -> Bool {
            (view as? UILabel)?.text == title || view.subviews.contains { contains($0, title: title) }
        }
        private func setAnimationSpeed(_ speed: Float, for layer: CALayer) {
            // Keep local time continuous: changing speed alone rewinds an active
            // animation by a fraction of system uptime on long-running devices.
            let now = CACurrentMediaTime()
            let localTime = layer.convertTime(now, from: nil)
            let parentTime = layer.superlayer?.convertTime(now, from: nil) ?? now
            layer.speed = speed
            layer.beginTime = parentTime - (localTime - layer.timeOffset) / Double(speed)
        }
        private func settleAnimations(expectingHidden: Bool = false) async throws {
            let clock = ContinuousClock()
            let deadline = clock.now.advanced(by: .seconds(10))
            while true {
                // Commit queued UIKit animations before checking their actual state.
                CATransaction.flush()
                let visible = windows()
                let animating = visible.contains { !($0.layer.animationKeys() ?? []).isEmpty }
                if !animating && (!expectingHidden || visible.isEmpty) {
                    await drainMainQueue() // Deliver any interrupted animation's completion.
                    return
                }
                try #require(clock.now < deadline, "Toast windows did not settle: \(visible)")
                // Yield for UIKit; elapsed time alone never satisfies this wait.
                try await clock.sleep(for: .milliseconds(10))
            }
        }

        @Test(arguments: [Float(1), Float(0.25)])
        func secondLoadingSurvivesFirstHideAnimationAndCanBeHidden(animationSpeed: Float) async throws {
            call("showLoading", title: "First")
            await drainMainQueue()
            let firstWindow = try #require(windows().first { contains($0, title: "First") })
            // Exercise slower animation completion without blocking the main thread.
            setAnimationSpeed(animationSpeed, for: firstWindow.layer)
            defer { setAnimationSpeed(1, for: firstWindow.layer) }
            try await settleAnimations()
            #expect(windows().contains { contains($0, title: "First") })
            call("hideLoading")
            await drainMainQueue() // Start fade-out, then replace it before completion.
            call("showLoading", title: "Second")
            await drainMainQueue()
            try await settleAnimations()
            let visible = windows().filter { contains($0, title: "Second") && $0.alpha == 1 }
            #expect(visible.count == 1)
            if let window = visible.first {
                let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                    window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("loading-second-show.png")
                try image.pngData()?.write(to: url)
                print("LOADING_SCREENSHOT=\(url.path)")
            }
            call("hideLoading")
            await drainMainQueue()
            try await settleAnimations(expectingHidden: true)
            #expect(windows().isEmpty)
        }

        @Test func rapidDoubleCycleEndsHiddenAndNextShowWorks() async throws {
            call("showLoading"); call("hideLoading")
            call("showLoading"); call("hideLoading")
            await drainMainQueue()
            try await settleAnimations(expectingHidden: true)
            #expect(windows().isEmpty)
            call("showLoading", title: "Fresh")
            await drainMainQueue()
            try await settleAnimations()
            #expect(windows().filter { contains($0, title: "Fresh") }.count == 1)
            call("hideLoading")
            await drainMainQueue()
            try await settleAnimations(expectingHidden: true)
            #expect(windows().isEmpty)
        }

        @Test func oldToastTimeoutCannotHideReplacementLoading() async throws {
            _ = api.showToast(DMPBridgeParam(value: ["title": "Toast", "duration": 50]), env, nil)
            await drainMainQueue()
            call("showLoading", title: "Persistent")
            await drainMainQueue()
            try await settleAnimations()
            #expect(windows().filter { contains($0, title: "Persistent") && $0.alpha == 1 }.count == 1)
            call("hideLoading")
            await drainMainQueue()
            try await settleAnimations(expectingHidden: true)
            #expect(windows().isEmpty)
        }

        @Test func repeatedShowReplacesThePreviousWindow() async throws {
            call("showLoading", title: "Old")
            await drainMainQueue()
            call("showLoading", title: "New")
            await drainMainQueue()
            try await settleAnimations()
            #expect(windows().count == 1)
            #expect(windows().contains { contains($0, title: "New") })
            call("hideLoading"); call("hideLoading")
            await drainMainQueue()
            try await settleAnimations(expectingHidden: true)
            #expect(windows().isEmpty)
        }

        @Test func showActionSheetRejectsEmptyAndOverSixItems() {
            var emptyCallbacks: [(DMPBridgeCallbackType, String)] = []
            _ = api.showActionSheet(DMPBridgeParam(value: ["itemList": []]), env) { result, type in
                emptyCallbacks.append((type, result.get("errMsg") as? String ?? ""))
            }
            #expect(emptyCallbacks.contains { $0.0 == .fail && $0.1.contains("itemList is empty") })

            var tooManyCallbacks: [(DMPBridgeCallbackType, String)] = []
            _ = api.showActionSheet(
                DMPBridgeParam(value: ["itemList": ["1", "2", "3", "4", "5", "6", "7"]]),
                env
            ) { result, type in
                tooManyCallbacks.append((type, result.get("errMsg") as? String ?? ""))
            }
            #expect(tooManyCallbacks.contains { $0.0 == .fail && $0.1.contains("itemList should not be large than 6") })
        }

        @Test func showActionSheetCancelInvokesFailCancelAndRendersAlertText() async throws {
            var callbacks: [(DMPBridgeCallbackType, String)] = []
            _ = api.showActionSheet(
                DMPBridgeParam(value: ["itemList": ["A", "B"], "alertText": "请选择操作"]),
                env
            ) { result, type in
                callbacks.append((type, result.get("errMsg") as? String ?? ""))
            }
            await drainMainQueue()
            try await settleAnimations()

            let sheetWindow = try #require(windows().first { contains($0, title: "请选择操作") })
            func findButton(in view: UIView, title: String) -> UIButton? {
                if let button = view as? UIButton, button.title(for: .normal) == title {
                    return button
                }
                for subview in view.subviews {
                    if let found = findButton(in: subview, title: title) {
                        return found
                    }
                }
                return nil
            }
            let cancelButton = try #require(findButton(in: sheetWindow, title: "取消"))
            cancelButton.sendActions(for: .touchUpInside)

            try await settleAnimations(expectingHidden: true)
            #expect(!callbacks.contains { $0.0 == .success })
            #expect(callbacks.contains { $0.0 == .fail && $0.1 == "showActionSheet:fail cancel" })
        }

        @Test func showModalEditableReturnsEditedContentOnConfirm() async throws {
            var modalResult: DMPMap?
            _ = api.showModal(
                DMPBridgeParam(value: [
                    "title": "输入备注",
                    "content": "初始内容",
                    "editable": true,
                    "placeholderText": "请输入",
                ]),
                env
            ) { result, type in
                if type == .success {
                    modalResult = result
                }
            }
            await drainMainQueue()
            try await settleAnimations()

            let modalWindow = try #require(windows().first { contains($0, title: "输入备注") })
            func findTextField(in view: UIView) -> UITextField? {
                if let field = view as? UITextField, field.accessibilityIdentifier == "dimina.modal.input" {
                    return field
                }
                for subview in view.subviews {
                    if let found = findTextField(in: subview) { return found }
                }
                return nil
            }
            func findButton(in view: UIView, title: String) -> UIButton? {
                if let button = view as? UIButton, button.title(for: .normal) == title {
                    return button
                }
                for subview in view.subviews {
                    if let found = findButton(in: subview, title: title) { return found }
                }
                return nil
            }

            let textField = try #require(findTextField(in: modalWindow))
            #expect(textField.text == "初始内容")
            #expect(textField.placeholder == "请输入")
            textField.text = "新内容"

            let confirmButton = try #require(findButton(in: modalWindow, title: "确定"))
            confirmButton.sendActions(for: .touchUpInside)

            try await settleAnimations(expectingHidden: true)
            let res = try #require(modalResult)
            #expect(res.get("confirm") as? Bool == true)
            #expect(res.get("cancel") as? Bool == false)
            #expect(res.get("content") as? String == "新内容")
            #expect(res.get("errMsg") as? String == "showModal:ok")
        }

        @Test func enableAlertBeforeUnloadValidatesMessage() {
            let navApi = NavigationBarAPI()
            var callbacks: [(DMPBridgeCallbackType, String)] = []
            _ = navApi.enableAlertBeforeUnload(DMPBridgeParam(value: ["message": ""]), env) { result, type in
                callbacks.append((type, result.get("errMsg") as? String ?? ""))
            }
            #expect(callbacks.contains { $0.0 == .fail && $0.1.contains("parameter.message should be String") })
        }
    }
}
