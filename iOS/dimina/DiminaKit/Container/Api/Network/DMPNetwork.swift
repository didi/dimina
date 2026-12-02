//
//  DMPNetwork.swift
//  dimina
//
//  Created by Lehem on 2025/5/14.
//

import Foundation
import Alamofire

/**
 * DMPNetwork
 * A network utility class that encapsulates Alamofire networking operations
 * Provides methods for HTTP requests, file downloads, and file uploads
 * Supports various data types and content types
 */
class DMPNetwork {
    
    // Singleton instance for shared network operations
    static let shared = DMPNetwork()
    private let downloadQueue = DispatchQueue(label: "dimina.network.download", qos: .utility)
    
    // Private initializer to prevent direct instantiation
    private init() {}
    
    /**
     * Performs an HTTP request with flexible configuration
     *
     * @param url The target URL for the request
     * @param method HTTP method (GET, POST, PUT, DELETE, etc.)
     * @param data Request payload data
     * @param header Custom HTTP headers
     * @param timeout Request timeout interval
     * @param dataType Expected response data type (e.g., JSON)
     * @param success Callback for successful request
     * @param fail Callback for request failure
     * @param complete Callback for request completion
     */
    @discardableResult
    func request(
        url: String,
        method: HTTPMethod,
        data: Any?,
        header: [String: String]?,
        timeout: TimeInterval,
        dataType: String,
        headersReceived: (@Sendable (HTTPURLResponse) -> Void)? = nil,
        chunkReceived: (@Sendable (Data) -> Void)? = nil,
        success: @escaping (Data?, Int, [String: String], [String]) -> Void,
        fail: @escaping (String, Int?) -> Void
    ) -> Request? {
        // 默认为application/json
        var headers: HTTPHeaders = header.map { HTTPHeaders($0) } ?? []
        if headers["content-type"] == nil {
            headers["content-type"] = "application/json"
        }
        
        // 创建请求配置
        guard let parsedURL = URL(string: url) else {
            fail("request:fail invalid url", nil)
            return nil
        }
        var request = URLRequest(url: parsedURL)
        request.method = method
        request.headers = headers
        request.timeoutInterval = timeout
        
        // 处理请求数据
        if let binary = NetworkAPI.decodeRequestBody(data) {
            request.httpBody = binary
        } else if let text = data as? String {
            request.httpBody = Data(text.utf8)
        } else if let requestData = data {
            // 根据content-type处理请求数据
            let contentType = headers["content-type"]?.lowercased() ?? "application/json"
            
            if contentType.contains("application/json") {
                // JSON数据
                if let parameters = requestData as? [String: Any] {
                    do {
                        let jsonData = try JSONSerialization.data(withJSONObject: parameters)
                        request.httpBody = jsonData
                    } catch {
                        fail("request:fail invalid JSON data", nil)
                        return nil
                    }
                }
            } else if contentType.contains("application/x-www-form-urlencoded") {
                // 表单数据
                if let parameters = requestData as? [String: Any] {
                    let formData = parameters.map { key, value in
                        let valueString = "\(value)"
                        return "\(key)=\(valueString.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"
                    }.joined(separator: "&")
                    request.httpBody = formData.data(using: .utf8)
                }
            }
        }
        
        let complete: (Data, HTTPURLResponse?) -> Void = { data, response in
            success(data, response?.statusCode ?? 200, Self.headers(response), Self.cookies(response))
        }
        func reportFailure(_ error: AFError) {
            let message = error.isExplicitlyCancelledError ? "abort" : error.localizedDescription
            fail("request:fail \(message)", error.responseCode)
        }

        if let chunkReceived {
            let buffer = StreamBuffer()
            let transfer = AF.streamRequest(request, shouldAutomaticallyResume: false)
            if let headersReceived { transfer.onHTTPResponse(perform: headersReceived) }
            return transfer.responseStream { stream in
                switch stream.event {
                case .stream(.success(let data)):
                    buffer.data.append(data)
                    chunkReceived(data)
                case .complete(let result):
                    if let error = result.error { reportFailure(error) }
                    else { complete(buffer.data, result.response) }
                }
            }.resume()
        }

        let transfer = AF.request(request, shouldAutomaticallyResume: false)
        if let headersReceived { transfer.onHTTPResponse(perform: headersReceived) }
        return transfer.responseData(emptyResponseCodes: Set(100..<600)) { response in
            switch response.result {
            case .success(let data): complete(data, response.response)
            case .failure(let error): reportFailure(error)
            }
        }.resume()
    }

    static func headers(_ response: HTTPURLResponse?) -> [String: String] {
        response?.allHeaderFields.reduce(into: [:]) { fields, entry in
            fields[String(describing: entry.key)] = String(describing: entry.value)
        } ?? [:]
    }

    static func cookies(_ response: HTTPURLResponse?) -> [String] {
        response?.value(forHTTPHeaderField: "Set-Cookie")?.components(separatedBy: "; ") ?? []
    }
    
    /**
     * Downloads a file from a specified URL
     *
     * @param url The URL of the file to download
     * @param header Custom HTTP headers
     * @param timeout Download timeout interval
     * @param filePath Resolved destination in the mini program's writable storage
     * @param success Callback with the HTTP status code after saving the file
     * @param fail Callback for download failure
     */
    @discardableResult
    func downloadFile(
        url: String,
        header: [String: String]?,
        timeout: TimeInterval,
        filePath: String,
        headersReceived: (@Sendable (HTTPURLResponse) -> Void)? = nil,
        progress: (@Sendable (Int, Int64, Int64) -> Void)? = nil,
        success: @escaping (Int) -> Void,
        fail: @escaping (String) -> Void
    ) -> Request? {
        if let headersReceived, let progress {
            return streamDownload(url: url, header: header, timeout: timeout, filePath: filePath,
                                  headersReceived: headersReceived, progress: progress, success: success, fail: fail)
        }
        let destination: DownloadRequest.Destination = { _, _ in
            (URL(fileURLWithPath: filePath), [.createIntermediateDirectories, .removePreviousFile])
        }
        
        // 创建请求头
        let headers: HTTPHeaders? = header.map { HTTPHeaders($0) }
        
        // 开始下载
        return AF.download(url, method: .get, headers: headers, requestModifier: { request in
            request.timeoutInterval = timeout
        }, to: destination)
        .responseURL { response in
            switch response.result {
            case .success(_):
                // 成功下载文件
                let statusCode = response.response?.statusCode ?? 200
                success(statusCode)
                
            case .failure(let error):
                // 下载失败
                let errorMessage = "downloadFile:fail \(error.localizedDescription)"
                fail(errorMessage)
            }
            

        }
    }

    private func streamDownload(
        url: String,
        header: [String: String]?,
        timeout: TimeInterval,
        filePath: String,
        headersReceived: @escaping @Sendable (HTTPURLResponse) -> Void,
        progress: @escaping @Sendable (Int, Int64, Int64) -> Void,
        success: @escaping (Int) -> Void,
        fail: @escaping (String) -> Void
    ) -> Request? {
        guard let parsedURL = URL(string: url) else {
            fail("downloadFile:fail invalid url")
            return nil
        }
        let sink: DownloadSink
        do {
            sink = try DownloadSink(destination: URL(fileURLWithPath: filePath))
        } catch {
            fail("downloadFile:fail \(error.localizedDescription)")
            return nil
        }
        var request = URLRequest(url: parsedURL, timeoutInterval: timeout)
        request.headers = header.map { HTTPHeaders($0) } ?? []
        return AF.streamRequest(request, shouldAutomaticallyResume: false)
            .onHTTPResponse(on: downloadQueue) { response in
                sink.expected = max(0, response.expectedContentLength)
                DispatchQueue.main.async { headersReceived(response) }
            }
            .responseStream(on: downloadQueue) { stream in
                switch stream.event {
                case .stream(.success(let data)):
                    guard sink.failure == nil else { return }
                    do {
                        try sink.write(data)
                        let (written, expected) = (sink.written, sink.expected)
                        let percent = expected > 0 ? Int(min(Double(written) / Double(expected) * 100, 100)) : 0
                        DispatchQueue.main.async { progress(percent, written, expected) }
                    } catch {
                        sink.failure = error
                        stream.cancel()
                    }
                case .complete(let result):
                    do {
                        if let error = sink.failure ?? result.error { throw error }
                        try sink.commit()
                        let (written, expected) = (sink.written, sink.expected)
                        DispatchQueue.main.async {
                            if expected == 0 { progress(100, written, written) }
                            success(result.response?.statusCode ?? 200)
                        }
                    } catch {
                        sink.discard()
                        let message = (error as? AFError)?.isExplicitlyCancelledError == true ? "abort" : error.localizedDescription
                        DispatchQueue.main.async { fail("downloadFile:fail \(message)") }
                    }
                }
            }.resume()
    }

    // Alamofire delivers request stream callbacks serially on its main callback queue.
    private final class StreamBuffer: @unchecked Sendable {
        var data = Data()
    }

    // Accessed by the serial download queue after initialization.
    private final class DownloadSink: @unchecked Sendable {
        private static let sizeLimit: Int64 = 200 * 1024 * 1024
        private let destination: URL
        private let temporary: URL
        private let file: FileHandle
        private(set) var written: Int64 = 0
        var expected: Int64 = 0
        var failure: Error?

        init(destination: URL) throws {
            self.destination = destination
            let directory = destination.deletingLastPathComponent()
            temporary = directory.appendingPathComponent(".download-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            guard FileManager.default.createFile(atPath: temporary.path, contents: nil) else {
                throw CocoaError(.fileWriteUnknown)
            }
            do {
                file = try FileHandle(forWritingTo: temporary)
            } catch {
                try? FileManager.default.removeItem(at: temporary)
                throw error
            }
        }

        func write(_ data: Data) throws {
            guard written + Int64(data.count) <= Self.sizeLimit else {
                throw CocoaError(.fileWriteOutOfSpace, userInfo: [NSLocalizedDescriptionKey: "file exceeds 200 MB"])
            }
            try file.write(contentsOf: data)
            written += Int64(data.count)
        }

        func commit() throws {
            try file.close()
            let files = FileManager.default
            if files.fileExists(atPath: destination.path) {
                _ = try files.replaceItemAt(destination, withItemAt: temporary)
            } else {
                try files.moveItem(at: temporary, to: destination)
            }
        }

        func discard() {
            try? file.close()
            try? FileManager.default.removeItem(at: temporary)
        }
    }
    
    /**
     * Uploads a file to a specified URL
     *
     * @param url The target upload URL
     * @param filePath Path to the file to be uploaded
     * @param name The name of the file in the form data
     * @param header Custom HTTP headers
     * @param formData Additional form data to be sent with the file
     * @param timeout Upload timeout interval
     * @param success Callback with server response and status code
     * @param fail Callback for upload failure
     * @param progress Callback for upload progress
     * @param headersReceived Callback for response headers
     */
    @discardableResult
    func uploadFile(
        url: String,
        filePath: String,
        name: String,
        header: [String: String]?,
        formData: [String: Any]?,
        timeout: TimeInterval,
        progress: @escaping (Int64, Int64) -> Void,
        headersReceived: @escaping ([String: String]) -> Void,
        success: @escaping (String, Int) -> Void,
        fail: @escaping (String) -> Void
    ) -> UploadRequest {
        // 创建文件URL
        let fileURL = URL(fileURLWithPath: filePath)
        
        // 创建请求头，默认是multipart/form-data
        let headers: HTTPHeaders = header.map { HTTPHeaders($0) } ?? []
        
        // 开始上传
        let request = AF.upload(multipartFormData: { multipartFormData in
            // 添加文件
            multipartFormData.append(fileURL, withName: name)
            
            // 添加额外的表单数据
            if let formData = formData {
                for (key, value) in formData {
                    if let stringValue = value as? String {
                        if let data = stringValue.data(using: .utf8) {
                            multipartFormData.append(data, withName: key)
                        }
                    } else if let intValue = value as? Int {
                        if let data = "\(intValue)".data(using: .utf8) {
                            multipartFormData.append(data, withName: key)
                        }
                    } else if let boolValue = value as? Bool {
                        if let data = "\(boolValue)".data(using: .utf8) {
                            multipartFormData.append(data, withName: key)
                        }
                    }
                }
            }
        }, to: url, method: .post, headers: headers, requestModifier: { request in
            request.timeoutInterval = timeout
        })
        .uploadProgress { uploadProgress in
            progress(uploadProgress.completedUnitCount, uploadProgress.totalUnitCount)
        }
        .onHTTPResponse { response in
            var responseHeaders: [String: String] = [:]
            response.allHeaderFields.forEach { key, value in
                responseHeaders[String(describing: key)] = String(describing: value)
            }
            headersReceived(responseHeaders)
        }
        .responseData { response in
            switch response.result {
            case .success(let data):
                // 成功上传文件并获得响应
                let statusCode = response.response?.statusCode ?? 200
                
                // 将服务器返回数据转换为字符串
                let responseString = String(data: data, encoding: .utf8) ?? ""
                success(responseString, statusCode)
                
            case .failure(let error):
                // 上传失败
                let errorMessage = error.isExplicitlyCancelledError
                    ? "uploadFile:fail abort"
                    : "uploadFile:fail \(error.localizedDescription)"
                fail(errorMessage)
            }
        }

        return request
    }
}
