//
//  DMPResourceManager.swift
//  dimina
//
//  Created by Lehem on 2025/4/17.
//

import Foundation
import SwiftUI
import ZIPFoundation

class DMPResourceManager {
    private init() {}

    public static func prepareApp(appId: String) {
        let bundlePath = DMPSandboxManager.appBundlePath(appId)
        guard let source = bundledApp(appId: appId) else {
            DMPLogger.debug("JSApp Bundle中不存在应用: \(appId)")
            return
        }
        let sourcePath = source.directory.path

        if FileManager.default.fileExists(atPath: bundlePath) {
            let config = DMPFileUtil.loadJSONFromFile(
                filePath: DMPSandboxManager.appBundleConfigPath(appId: appId))
            let versionCodeOld = config?["versionCode"] as? Int ?? 0

            let hostManaged = config?["hostManaged"] as? Bool == true &&
                (try? DMPRemoteUpdateManager.shared.getAppVersionInfo(appId: appId)) != nil
            if hostManaged || (versionCodeOld >= source.versionCode && hasAppFiles(at: URL(fileURLWithPath: bundlePath))) {
                DMPLogger.debug("App 目标路径已存在，跳过复制操作")
                return
            }
        }

        let artifactRoot = (DMPSandboxManager.sandboxPath() as NSString)
            .appendingPathComponent(".bundled/\(appId)")
        let stagingPath = (artifactRoot as NSString)
            .appendingPathComponent("staging-\(UUID().uuidString)")
        let backupPath = (artifactRoot as NSString)
            .appendingPathComponent("backup-\(UUID().uuidString)")
        defer { DMPFileUtil.removeItem(at: artifactRoot) }

        guard DMPFileUtil.copyContents(
            from: sourcePath,
            to: stagingPath,
            excludeItems: ["\(appId).zip"]
        ) else {
            DMPLogger.debug("复制JSApp资源失败")
            return
        }

        let appZipPath = (sourcePath as NSString).appendingPathComponent("\(appId).zip")
        if FileManager.default.fileExists(atPath: appZipPath),
           !DMPFileUtil.unzipFile(at: appZipPath, to: stagingPath, overwrite: false) {
            DMPLogger.debug("解压\(appId).zip失败")
            return
        }
        guard hasAppFiles(at: URL(fileURLWithPath: stagingPath)) else {
            DMPLogger.debug("JSApp 缺少入口文件: \(appId)")
            return
        }

        do {
            try DMPFileUtil.replaceDirectory(
                from: stagingPath,
                to: bundlePath,
                backupPath: backupPath,
                preserving: ["store", "resources/store"]
            )
            DMPSandboxManager.initBundleDirectoryForApp(appId: appId)
            DMPLogger.debug("成功安装JSApp资源到沙盒路径: \(bundlePath)")
        } catch {
            DMPLogger.debug("安装JSApp资源失败: \(error)")
        }
    }

    private static let sdkInstallLock = NSLock()

    private static func hasRuntime(at root: URL, config: [String: Any]) -> Bool {
        let entries = ["main/pageFrame.html", "main/assets/pageFrame.js", "main/assets/service.js"]
        // Older packages predate the build's list of Render dependencies.
        guard let manifest = config["files"] as? [String: Int] else {
            return config["files"] == nil && entries.allSatisfy { isFile(root.appendingPathComponent($0)) }
        }
        guard entries.allSatisfy({ (manifest[$0] ?? 0) > 0 }) else { return false }
        return manifest.allSatisfy { path, size in
            path.hasPrefix("main/") && !path.split(separator: "/").contains("..")
                && isFile(root.appendingPathComponent(path), size: size)
        }
    }

    private static func isFile(_ url: URL, size: Int? = nil) -> Bool {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let actual = attributes[.size] as? Int else { return false }
        return size.map { actual == $0 } ?? (actual > 0)
    }

    public static func prepareSdk() {
        guard let source = sdkResources else {
            DMPLogger.debug("无法获取 JSSDK 资源路径")
            return
        }
        installSdk(from: source, to: URL(fileURLWithPath: DMPSandboxManager.sdkBundlePath()))
    }

    static func installSdk(from source: URL, to destination: URL) {
        // Multiple mini programs can start concurrently and share one runtime.
        sdkInstallLock.lock()
        defer { sdkInstallLock.unlock() }

        let files = FileManager.default
        guard let config = DMPFileUtil.loadJSONFromFile(filePath: source.appendingPathComponent("config.json").path),
              let bundled = config["versionCode"] as? Int else { return }
        let installedConfig = destination.appendingPathComponent("config.json").path
        if files.fileExists(atPath: installedConfig),
           let current = DMPFileUtil.loadJSONFromFile(filePath: installedConfig),
           let installed = current["versionCode"] as? Int, installed >= bundled,
           hasRuntime(at: destination, config: installed == bundled ? config : current) {
            return
        }

        // Validate the staged runtime before replacing a working installation.
        let staging = destination.deletingLastPathComponent().appendingPathComponent(".sdk-\(UUID().uuidString)")
        defer { DMPFileUtil.removeItem(at: staging.path) }
        guard DMPFileUtil.copyContents(from: source.path, to: staging.path, excludeItems: ["main.zip"]) else { return }
        let archive = source.appendingPathComponent("main.zip")
        if files.fileExists(atPath: archive.path),
           !DMPFileUtil.unzipFile(at: archive.path, to: staging.path, overwrite: false) {
            return
        }
        guard hasRuntime(at: staging, config: config) else {
            DMPLogger.debug("JSSDK 运行时文件不完整")
            return
        }
        do {
            if files.fileExists(atPath: destination.path) {
                _ = try files.replaceItemAt(destination, withItemAt: staging)
            } else {
                try files.moveItem(at: staging, to: destination)
            }
        } catch {
            DMPLogger.debug("安装 JSSDK 失败: \(error)")
        }
    }

    static var jsappBundles: [Bundle] = {
        #if SWIFT_PACKAGE
        let containers = [Bundle.module, Bundle.main]
        #else
        let containers = [Bundle.main]
        #endif
        return containers.compactMap { container in
            container.url(forResource: "JsApp", withExtension: "bundle").flatMap { Bundle(url: $0) }
        }
    }()

    private static let sdkResources: URL? = {
        #if SWIFT_PACKAGE
        if let resources = Bundle.module.url(forResource: "jssdk", withExtension: nil) {
            return resources
        }
        #endif

        let url = Bundle(for: DMPResourceManager.self).url(forResource: "DiminaJsSdk", withExtension: "bundle")
            ?? Bundle.main.url(forResource: "JsSdk", withExtension: "bundle")
        return url.flatMap { Bundle(url: $0)?.resourceURL }
    }()

    public static var assetsBundle: Bundle? = {
        #if SWIFT_PACKAGE
        return Bundle.module
        #else
        if let bundleURL = Bundle(for: DMPResourceManager.self).url(forResource: "DiminaAssets", withExtension: "bundle") {
            return Bundle(url: bundleURL)
        }

        return Bundle.main
        #endif
    }()

    private struct BundledApp {
        let directory: URL
        let versionCode: Int
        let config: DMPAppConfig?
    }

    private static let appEntries = ["main/app-config.json", "main/logic.js"]

    private static func hasAppFiles(at directory: URL) -> Bool {
        appEntries.allSatisfy { isFile(directory.appendingPathComponent($0)) }
    }

    private static func hasAppPayload(at directory: URL, appId: String, checkEntries: Bool) -> Bool {
        let zip = directory.appendingPathComponent("\(appId).zip")
        guard FileManager.default.fileExists(atPath: zip.path) else { return hasAppFiles(at: directory) }
        guard let archive = try? Archive(url: zip, accessMode: .read, pathEncoding: nil) else { return false }
        // Scanning a ZIP is linear in its entry count. Only do it to choose between
        // conflicting sources. Every extracted package is checked before publication.
        return !checkEntries || appEntries.allSatisfy { path in
            guard let entry = archive[path] else { return false }
            return entry.type == .file && entry.uncompressedSize > 0
        }
    }

    // Listing, cross-app navigation and installation must agree on the same bundle.
    private static func bundledApp(appId: String) -> BundledApp? {
        guard !appId.isEmpty, appId != ".", appId != "..", !appId.contains("/") else { return nil }
        let candidates = jsappBundles.compactMap { $0.resourceURL?.appendingPathComponent(appId) }
            .filter { FileManager.default.fileExists(atPath: $0.appendingPathComponent("config.json").path) }
        var legacy: BundledApp?
        for directory in candidates {
            let path = directory.appendingPathComponent("config.json").path
            guard let metadata = DMPFileUtil.loadJSONFromFile(filePath: path),
                  metadata["appId"] == nil || metadata["appId"] as? String == appId,
                  let version = metadata["versionCode"] as? Int, version >= 0,
                  hasAppPayload(at: directory, appId: appId, checkEntries: candidates.count > 1) else { continue }

            guard let name = metadata["name"] as? String,
                  let entry = metadata["path"] as? String, !entry.isEmpty,
                  let versionName = metadata["versionName"] as? String else {
                // An explicit host launch can supply the missing display fields.
                if legacy == nil {
                    legacy = BundledApp(directory: directory, versionCode: version, config: nil)
                }
                continue
            }
            var config = DMPAppConfig(appName: name, appId: appId)
            config.path = entry
            config.versionCode = version
            config.versionName = versionName
            config.color = Color(red: .random(in: 0...1), green: .random(in: 0...1), blue: .random(in: 0...1))
            config.icon = name.isEmpty ? "?" : String(name.prefix(1))
            return BundledApp(directory: directory, versionCode: version, config: config)
        }
        return legacy
    }

    static func getDMPAppConfigs() -> [DMPAppConfig] {
        var seen = Set<String>()
        var configs = [DMPAppConfig]()
        for bundle in jsappBundles {
            guard let path = bundle.resourcePath,
                  let folders = try? FileManager.default.contentsOfDirectory(atPath: path) else { continue }
            for appId in folders where seen.insert(appId).inserted {
                if let config = bundledApp(appId: appId)?.config {
                    configs.append(config)
                }
            }
        }
        return configs
    }

    static func getDMPAppConfig(appId: String) -> DMPAppConfig? {
        bundledApp(appId: appId.trimmingCharacters(in: .whitespacesAndNewlines))?.config
    }
}
