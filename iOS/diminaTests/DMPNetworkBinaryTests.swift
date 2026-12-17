import Foundation
import JavaScriptCore
import Network
import Testing
@testable import dimina

@Suite("HTTP request binary bridge")
@MainActor
struct DMPNetworkBinaryTests {
    // The server holds the body until the main-queue callback runs. Leave room
    // for concurrent WebKit tests to start without turning that wait into a network failure.
    private static let heldResponseTimeout: TimeInterval = 30
    private let bytes = Data([0, 255, 128, 195, 40, 13, 10])

    @Test
    func rawBytesAndHttpErrorStatusReachSuccessAndComplete() async throws {
        let server = try BinaryHTTPServer(status: 503, response: bytes)
        defer { server.stop() }
        let url = try await server.start()
        let result = await invoke([
            "url": url.absoluteString, "method": "POST", "responseType": "arraybuffer",
            "data": ["__diminaArrayBufferBase64": bytes.base64EncodedString()],
        ])
        #expect(server.requestBody == bytes)
        #expect(result.values.map(\.1) == [.success, .complete])
        for (value, _) in result.values {
            #expect(value.getInt(key: "statusCode") == 503)
            #expect(value.getString(key: "errMsg") == "request:ok")
            let payload = try #require(value.get("data") as? [String: String])
            #expect(Data(base64Encoded: try #require(payload["__diminaArrayBufferBase64"])) == bytes)
            #expect(JSONSerialization.isValidJSONObject(value.toDictionary()))
        }
    }

    @Test(arguments: [200, 204])
    func emptyBodyIsStillAnArrayBuffer(_ status: Int) async throws {
        let server = try BinaryHTTPServer(status: status, response: Data())
        defer { server.stop() }
        let result = await invoke(["url": try await server.start().absoluteString, "responseType": "arraybuffer"])
        #expect(result.values.map(\.1) == [.success, .complete])
        let payload = try #require(result.values.first?.0.get("data") as? [String: String])
        #expect(payload["__diminaArrayBufferBase64"] == "")
    }

    @Test
    func forwardsAnEncodedFormStringUnchanged() async throws {
        let server = try BinaryHTTPServer(status: 200, response: Data("ok".utf8))
        defer { server.stop() }
        let url = try await server.start()
        let form = "key=a%20b%26%2B&list=1%2C2"
        let result = await invoke([
            "url": url.absoluteString, "method": "POST", "data": form,
            "header": ["Content-Type": "application/x-www-form-urlencoded; charset=utf-8"],
        ])
        #expect(result.values.map(\.1) == [.success, .complete])
        #expect(server.requestBody == Data(form.utf8))
    }

    @Test
    func requestJSONNumbersMatchJavaScriptParse() async throws {
        let body = #"{"a":0.314159000000000000,"b":0.012345000000000000}"#
        let server = try BinaryHTTPServer(status: 200, response: Data(body.utf8))
        defer { server.stop() }
        let url = try await server.start()
        let context = try #require(JSContext())
        for mode in ["json", "text"] {
            let result = await invoke(["url": url.absoluteString, "dataType": mode])
            #expect(result.values.map(\.1) == [.success, .complete])
            let response = try #require(result.values.first?.0)
            if mode == "json" {
                #expect(response.getDict(key: "data")?["a"] is NSNumber)
            } else {
                #expect(response.getString(key: "data") == body)
            }
            let value = DMPBinaryBridge.encode(response.toDictionary(), in: context)
            context.setObject(value, forKeyedSubscript: mode as NSString)
        }
        context.evaluateScript("const parsed = JSON.parse(text.data)")
        #expect(context.evaluateScript("json.data.a === parsed.a")?.toBool() == true)
        #expect(context.evaluateScript("json.data.b === parsed.b")?.toBool() == true)
        #expect(context.evaluateScript("String(json.data.a)")?.toString() == "0.314159")
        #expect(context.evaluateScript("String(json.data.b)")?.toString() == "0.012345")
    }

    @Test(arguments: [
        "-0.314159000000000000",
        "1.00000000000000011102230246251565404236316680908203126",
        "1e-324",
        "1e309",
        "-0",
        "9007199254740993",
        #"[{"n":1.23450000000000000e-156},true,null,"0.314159000000000000"]"#,
    ])
    func jsonNumberBoundariesMatchJavaScript(_ text: String) throws {
        let context = try #require(JSContext())
        let data = NetworkAPI.responseData(Data(text.utf8), dataType: "json", responseType: "text")
        context.setObject(DMPBinaryBridge.encode(data, in: context), forKeyedSubscript: "actual" as NSString)
        context.setObject(text, forKeyedSubscript: "raw" as NSString)
        let equal = try #require(context.evaluateScript("""
            const expected = JSON.parse(raw)
            Array.isArray(expected)
                ? JSON.stringify(actual) === JSON.stringify(expected)
                : Object.is(actual, expected)
            """))
        #expect(equal.toBool())
    }

    @Test(arguments: ["false", "[1,2]", "not-json", ""])
    func jsonPrimitivesAndInvalidJsonPreserveTheResponse(_ text: String) async throws {
        let server = try BinaryHTTPServer(status: 200, response: Data(text.utf8))
        defer { server.stop() }
        let result = await invoke(["url": try await server.start().absoluteString, "dataType": "json"])
        #expect(result.values.map(\.1) == [.success, .complete])
        let response = try #require(result.values.first?.0)
        let data = try #require(response.get("data"))
        if text == "false" { #expect((data as? NSNumber)?.boolValue == false) }
        else if text == "[1,2]" { #expect(data as? [Int] == [1, 2]) }
        else { #expect(data as? String == text) }

        let context = try #require(JSContext())
        let js = DMPBinaryBridge.encode(response.toDictionary(), in: context)
        let value = try #require(js.forProperty("data"))
        if text == "false" { #expect(value.isBoolean && !value.toBool()) }
        else if text == "[1,2]" { #expect(value.toArray() as? [Int] == [1, 2]) }
        else { #expect(value.isString && value.toString() == text) }
    }

    @Test
    func invalidUrlCompletesOnceWithTheFailure() async throws {
        let result = await invoke(["url": "http://["])
        #expect(result.values.map(\.1) == [.fail, .complete])
        #expect(result.values.first?.0.getString(key: "errMsg") == "request:fail invalid url")
        #expect(result.values.first?.0 === result.values.last?.0)
    }

    @Test
    func streamedHeadersArriveBeforeChunksAndPreserveBytes() async throws {
        let server = try BinaryHTTPServer(status: 200, response: bytes, withholdBody: true)
        defer { server.stop() }
        let url = try await server.start()
        let observed = TransferObservations()

        let body: Data? = await withCheckedContinuation { continuation in
            DMPNetwork.shared.request(url: url.absoluteString, method: .get, data: nil, header: nil,
                                      timeout: Self.heldResponseTimeout, dataType: "text", headersReceived: { response in
                observed.events.append("headers")
                #expect(response.statusCode == 200)
                server.releaseBody()
            }, chunkReceived: { data in
                observed.events.append("chunk")
                observed.data.append(data)
            }, success: { data, _, _, _ in
                observed.events.append("success")
                continuation.resume(returning: data)
            }, fail: { error, _ in
                Issue.record("\(error)")
                continuation.resume(returning: nil)
            })
        }

        #expect(observed.events.first == "headers")
        #expect(observed.events.last == "success")
        #expect(observed.data == bytes)
        #expect(body == bytes)
    }

    @Test
    func bridgeAbortProducesOneMatchingFailureAndComplete() async throws {
        let server = try BinaryHTTPServer(status: 200, response: bytes, withholdBody: true)
        defer { server.stop() }
        let url = try await server.start()
        _ = NetworkAPI()
        let start = try #require(DMPContainerApi.getHandler(for: "request"))
        let abort = try #require(DMPContainerApi.getHandler(for: "abortNetworkTask"))
        let container = DMPContainer()
        let owner = DMPBridgeEnv(appIndex: -1, appId: "http-task-regression", webViewId: 0, runtimeContainer: container)
        let result: Results = await withCheckedContinuation { continuation in
            let result = Results()
            _ = start(DMPBridgeParam(value: ["url": url.absoluteString, "__diminaTaskId": "request", "timeout": 500]), owner) { data, type in
                result.values.append((data, type))
                if type == .complete && !result.completed {
                    result.completed = true
                    continuation.resume(returning: result)
                }
            }
            let params = DMPBridgeParam(value: ["__diminaTaskId": "request"])
            _ = abort(params, owner, nil)
            _ = abort(params, owner, nil)
        }
        #expect(result.values.map(\.1) == [.fail, .complete])
        #expect(result.values.map { $0.0.getString(key: "errMsg") } == ["request:fail abort", "request:fail abort"])
    }

    @Test(arguments: [false, true])
    func downloadAtomicallyCommitsOrPreservesThePreviousFile(_ shouldAbort: Bool) async throws {
        let server = try BinaryHTTPServer(status: 503, response: bytes, withholdBody: true)
        defer { server.stop() }
        let url = try await server.start()
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let target = directory.appendingPathComponent("target")
        let previous = Data("previous".utf8)
        try previous.write(to: target)

        let tasks = NetworkTransferTasks()
        let ticket = try #require(tasks.begin("download"))
        let observed = TransferObservations()
        let outcome: String = await withCheckedContinuation { continuation in
            let transfer = DMPNetwork.shared.downloadFile(url: url.absoluteString, header: nil,
                                                          timeout: Self.heldResponseTimeout, filePath: target.path,
                                                          headersReceived: { _ in
                observed.events.append("headers")
                #expect((try? Data(contentsOf: target)) == previous)
                if shouldAbort { tasks.abort("download") }
                else { server.releaseBody() }
            }, progress: { percent, written, expected in
                observed.events.append("progress")
                observed.progress = [Int64(percent), written, expected]
            }, success: { status in
                continuation.resume(returning: "\(status)")
            }, fail: { error in
                continuation.resume(returning: error)
            })
            tasks.attach(transfer, to: ticket)
        }

        #expect(observed.events.first == "headers")
        #expect(outcome == (shouldAbort ? "downloadFile:fail abort" : "503"))
        #expect(try Data(contentsOf: target) == (shouldAbort ? previous : bytes))
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["target"])
        _ = tasks.finish(ticket)
        if !shouldAbort { #expect(observed.progress == [100, Int64(bytes.count), Int64(bytes.count)]) }
    }

    @Test(arguments: [false, true])
    func downloadWithNoContentLengthReportsFinalSize(_ empty: Bool) async throws {
        let data = empty ? Data() : bytes
        let server = try BinaryHTTPServer(status: 200, response: data, includeContentLength: false)
        defer { server.stop() }
        let url = try await server.start()
        let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: target) }

        let observed = TransferObservations()
        let status: Int? = await withCheckedContinuation { continuation in
            DMPNetwork.shared.downloadFile(url: url.absoluteString, header: nil, timeout: 5,
                                           filePath: target.path, headersReceived: { _ in
                observed.events.append("headers")
            }, progress: { percent, written, expected in
                if percent < 100 { #expect(expected == 0) }
                observed.progress = [Int64(percent), written, expected]
            }, success: { status in
                continuation.resume(returning: status)
            }, fail: { error in
                Issue.record("\(error)")
                continuation.resume(returning: nil)
            })
        }

        #expect(status == 200)
        #expect(observed.events == ["headers"])
        #expect(observed.progress == [100, Int64(data.count), Int64(data.count)])
        #expect(try Data(contentsOf: target) == data)
    }

    private final class TransferObservations: @unchecked Sendable {
        // Used on Alamofire's main callback queue.
        var events: [String] = []
        var progress: [Int64] = []
        var data = Data()
    }

    private final class Results {
        var values: [(DMPMap, DMPBridgeCallbackType)] = []
        var completed = false
    }

    private func invoke(_ options: [String: Any]) async -> Results {
        _ = NetworkAPI()
        return await withCheckedContinuation { continuation in
            let result = Results()
            guard let handler = DMPContainerApi.getHandler(for: "request") else {
                Issue.record("request bridge is not registered")
                continuation.resume(returning: result)
                return
            }
            _ = handler(DMPBridgeParam(value: options),
                        DMPBridgeEnv(appIndex: -1, appId: "http-binary-regression", webViewId: 0)) { data, type in
                result.values.append((data, type))
                if type == .complete && !result.completed {
                    result.completed = true
                    continuation.resume(returning: result)
                }
            }
        }
    }
}

/// A real loopback HTTP peer. Mutable state is protected by the lock; Network callbacks use one queue.
private final class BinaryHTTPServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "dimina.tests.binary-http")
    private let lock = NSLock()
    private let status: Int
    private let response: Data
    private let withholdBody: Bool
    private let includeContentLength: Bool
    private var startup: CheckedContinuation<URL, Error>?
    private var received = Data()
    private var heldConnection: NWConnection?

    var requestBody: Data {
        lock.lock()
        defer { lock.unlock() }
        return received
    }

    init(status: Int, response: Data, withholdBody: Bool = false, includeContentLength: Bool = true) throws {
        self.status = status
        self.response = response
        self.withholdBody = withholdBody
        self.includeContentLength = includeContentLength
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters, on: .any)
    }

    func start() async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            lock.lock()
            startup = continuation
            lock.unlock()
            listener.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                if case .ready = state, let port = listener.port {
                    finishStartup(.success(URL(string: "http://127.0.0.1:\(port.rawValue)/bytes")!))
                } else if case .failed(let error) = state {
                    finishStartup(.failure(error))
                }
            }
            listener.newConnectionHandler = { [weak self] connection in
                guard let self else { connection.cancel(); return }
                connection.start(queue: queue)
                receive(connection, bytes: Data())
            }
            listener.start(queue: queue)
        }
    }

    func stop() {
        listener.cancel()
        queue.async {
            self.heldConnection?.cancel()
            self.heldConnection = nil
        }
    }

    func releaseBody() {
        queue.async {
            guard let connection = self.heldConnection else { return }
            self.heldConnection = nil
            connection.send(content: Data(self.response.dropFirst()), completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    private func finishStartup(_ result: Result<URL, Error>) {
        lock.lock()
        let continuation = startup
        startup = nil
        lock.unlock()
        continuation?.resume(with: result)
    }

    private func receive(_ connection: NWConnection, bytes: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, ended, error in
            guard let self else { connection.cancel(); return }
            var request = bytes
            if let data { request.append(data) }
            if let end = request.range(of: Data("\r\n\r\n".utf8)) {
                let headers = String(decoding: request[..<end.lowerBound], as: UTF8.self)
                let length = headers.components(separatedBy: "\r\n").first {
                    $0.lowercased().hasPrefix("content-length:")
                }.flatMap { Int($0.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                if request.count - end.upperBound >= length {
                    lock.lock()
                    received = Data(request[end.upperBound..<end.upperBound + length])
                    lock.unlock()
                    let lengthHeader = includeContentLength ? "Content-Length: \(response.count)\r\n" : ""
                    var packet = Data("HTTP/1.1 \(status) Result\r\n\(lengthHeader)Content-Type: application/octet-stream\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n".utf8)
                    if withholdBody {
                        packet.append(response.prefix(1))
                        heldConnection = connection
                        connection.send(content: packet, completion: .contentProcessed { _ in })
                    } else {
                        packet.append(response)
                        connection.send(content: packet, completion: .contentProcessed { _ in connection.cancel() })
                    }
                    return
                }
            }
            if ended || error != nil { connection.cancel(); return }
            receive(connection, bytes: request)
        }
    }
}
