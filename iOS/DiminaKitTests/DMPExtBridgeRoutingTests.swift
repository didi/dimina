import JavaScriptCore
import Testing
@testable import dimina

@Suite("Extension bridge routing")
@MainActor
struct DMPExtBridgeRoutingTests {
    @Test(arguments: ["canIUse", "FileSystemManager.readFileSync"])
    func markedExtensionTakesPriorityOverNativeAPI(_ event: String) async throws {
        let app = makeApp()
        let container = try #require(app.container)
        _ = BaseAPI()
        _ = FileAPI(app: app)
        container.registerExtModule("DeviceDiagnostics") { name, data, callback in
            if data.getBool(key: "shouldFail") == true {
                callback.onFail(DMPMap(["receivedEvent": name]))
            } else {
                callback.onSuccess(DMPMap(["receivedEvent": name, "origin": data.get("origin") as? String ?? ""]))
            }
            return nil
        }

        let service = DMPService(app: app)
        app.service = service
        defer { service.destroy() }
        let engine = service.getEngine()

        let result = await engine.evaluateScript("""
            var callbacks = [];
            DiminaServiceBridge.onMessage = function(msg) {
                if (msg.type === 'triggerCallback') callbacks.push(msg.body);
            };
            function callExt(module, shouldFail, prefix) {
                return DiminaServiceBridge.invoke({type: 'invokeAPI', target: 'container', body: {
                    name: '\(event)', bridgeId: 0, extBridge: true,
                    params: {module, data: {shouldFail, origin: 'miniProgram'},
                        success: prefix + ':success', fail: prefix + ':fail', complete: prefix + ':complete'}
                }});
            }
            var success = callExt('DeviceDiagnostics', false, 'ok');
            var failure = callExt('DeviceDiagnostics', true, 'error');
            var missing = callExt('MissingModule', false, 'missing');
            success === null && failure === null && missing === null;
            """)
        #expect(result?.toBool() == true)
        await service.drainPendingContainerMessages()
        let callbacks = await engine.evaluateScript("""
            callbacks.map(entry => entry.id).join(',') ===
                'ok:success,ok:complete,error:fail,error:complete,missing:fail,missing:complete' &&
                callbacks[0].args.receivedEvent === '\(event)' &&
                callbacks[0].args.origin === 'miniProgram' &&
                callbacks[2].args.receivedEvent === '\(event)' &&
                callbacks[4].args.errMsg.includes('MissingModule');
            """)
        #expect(callbacks?.toBool() == true)
    }

    @Test func bundledServiceCancelsOnceAndIgnoresOldCallbacksAfterResubscription() async throws {
        let app = makeApp()
        let container = try #require(app.container)
        var listeners: [DMPExtCallback] = []
        var cancellations = 0
        container.registerExtModule("UserModule") { _, _, callback in
            listeners.append(callback)
            return { cancellations += 1 }
        }
        let service = DMPService(app: app)
        app.service = service
        defer { service.destroy() }
        DMPResourceManager.prepareSdk()
        await service.loadFile(path: DMPSandboxManager.sdkServicePath())
        await service.evaluateScript("""
            var received = [], key = {module: 'UserModule', event: 'onStatusChange'};
            function subscribe() { wx.extOnBridge({...key, callBack: res => received.push(res.value)}) }
            subscribe();
            wx.extOffBridge(key);
            wx.extOffBridge(key);
            subscribe();
            """)
        try #require(listeners.count == 2)
        #expect(cancellations == 1)
        listeners[0].onSuccess(DMPMap(["value": "late"]))
        listeners[1].onSuccess(DMPMap(["value": "active"]))
        await service.drainPendingContainerMessages()
        let result = await service.evaluateScript("wx.extOffBridge(key); received.join(',')")
        #expect(result?.toString() == "active")
        #expect(cancellations == 2)
    }

    @Test func ordinaryBusinessModuleAndUnmarkedLegacyMessageUseTheirOwnRoutes() throws {
        let app = makeApp()
        let container = try #require(app.container)
        _ = BaseAPI()
        var events: [String] = []
        container.registerExtModule("Orders") { event, _, _ in
            events.append(event)
            return nil
        }

        let context = try #require(JSContext())
        context.evaluateScript("var DiminaServiceBridge = {};")
        DMPEngineInvoke.registerInvoke(to: context, appResolver: { app })
        let unhandled = context.evaluateScript("DiminaServiceBridge.invoke({type: 'unhandled', target: 'render'})")
        #expect(unhandled?.isNull == true)
        #expect(context.exception == nil)
        let result = context.evaluateScript("""
            function dispatch(name, params, extBridge) {
                const body = {name, bridgeId: 0, params};
                if (extBridge !== undefined) body.extBridge = extBridge;
                return DiminaServiceBridge.invoke({type: 'invokeAPI', target: 'container', body});
            }
            var ordinary = dispatch('canIUse', {module: 'Orders', schema: 'canIUse'}, false);
            var legacyCollision = dispatch('canIUse', {module: 'Orders', schema: 'canIUse'});
            var unsupported = dispatch('checkoutStatus', {module: 'Orders'}, false);
            var unsupportedFile = dispatch('FileSystemManager.checkoutStatus', {module: 'Orders'}, false);
            var legacyExtension = dispatch('checkoutStatus', {module: 'Orders'});
            ordinary === true && legacyCollision === true &&
                typeof unsupported?.error === 'string' && typeof unsupportedFile?.error === 'string' &&
                legacyExtension === null;
            """)
        #expect(result?.toBool() == true)
        #expect(events == ["checkoutStatus"])
    }

    private func makeApp() -> DMPApp {
        let app = DMPApp(appConfig: DMPAppConfig(appName: "extension routing", appId: "ext-routing"), appIndex: 0)
        app.container = DMPContainer(app: app)
        return app
    }
}
