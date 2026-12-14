//
//  DMPResourceManager.swift
//  dimina
//
//  Created by Lehem on 2025/4/17.
//

import Foundation
import SwiftUI

class DMPResourceManager {
    private init() {}

    public static func prepareApp(appId: String) {
        let bundlePath = DMPSandboxManager.appBundlePath(appId)
        // A Swift package can contain a placeholder bundle or only some of the host's apps.
        guard let source = jsappBundles.compactMap({ $0.resourceURL?.appendingPathComponent(appId) })
            .first(where: { FileManager.default.fileExists(atPath: $0.appendingPathComponent("config.json").path) })
        else {
            DMPLogger.debug("JSApp Bundle中不存在应用: \(appId)")
            return
        }
        let sourcePath = source.path
        let sourceConfigPath = source.appendingPathComponent("config.json").path

        if FileManager.default.fileExists(atPath: bundlePath) {
            let config = DMPFileUtil.loadJSONFromFile(
                filePath: DMPSandboxManager.appBundleConfigPath(appId: appId))
            let versionCodeOld = config?["versionCode"] as? Int ?? 0

            let configBundle = DMPFileUtil.loadJSONFromFile(
                filePath: sourceConfigPath)
            let versionCodeNew = configBundle?["versionCode"] as? Int ?? 0

            if (config?["hostManaged"] as? Bool == true &&
                (try? DMPRemoteUpdateManager.shared.getAppVersionInfo(appId: appId)) != nil) || versionCodeOld >= versionCodeNew {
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
        func version(at root: URL) -> Int? {
            let path = root.appendingPathComponent("config.json").path
            return DMPFileUtil.loadJSONFromFile(filePath: path)?["versionCode"] as? Int
        }
        func hasRuntime(at root: URL) -> Bool {
            files.fileExists(atPath: root.appendingPathComponent("main/pageFrame.html").path)
                && files.fileExists(atPath: root.appendingPathComponent("main/assets/service.js").path)
        }
        guard let bundled = version(at: source) else { return }
        if hasRuntime(at: destination), let installed = version(at: destination), installed >= bundled {
            return
        }

        // Keep the version and both runtime entry points together. Never unpack
        // over the running SDK or replace a working installation with a partial one.
        let staging = destination.deletingLastPathComponent().appendingPathComponent(".sdk-\(UUID().uuidString)")
        defer { DMPFileUtil.removeItem(at: staging.path) }
        guard DMPFileUtil.copyContents(from: source.path, to: staging.path, excludeItems: ["main.zip"]) else { return }
        let archive = source.appendingPathComponent("main.zip")
        if files.fileExists(atPath: archive.path),
           !DMPFileUtil.unzipFile(at: archive.path, to: staging.path, overwrite: false) {
            return
        }
        guard hasRuntime(at: staging) else {
            DMPLogger.debug("JSSDK 缺少运行时入口文件")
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


    /// 获取所有JSAppBundle下的config.json文件
    /// - Returns: DMPAppConfig数组
    static func getDMPAppConfigs() -> [DMPAppConfig] {
        var seen = Set<String>()
        return jsappBundles.compactMap(\.resourcePath)
            .flatMap { appConfigs(at: $0) }
            .filter { seen.insert($0.appId).inserted }
    }

    private static func appConfigs(at jsappPath: String) -> [DMPAppConfig] {
        var appItems = [DMPAppConfig]()
        do {
            // 直接获取bundle中所有应用目录
            let folderContents = try FileManager.default.contentsOfDirectory(atPath: jsappPath)

            for folder in folderContents {
                let folderPath = (jsappPath as NSString).appendingPathComponent(folder)
                var isDir: ObjCBool = false

                if FileManager.default.fileExists(atPath: folderPath, isDirectory: &isDir),
                    isDir.boolValue
                {
                    // 检查应用目录中的config.json文件
                    let configPath = (folderPath as NSString).appendingPathComponent("config.json")

                    if FileManager.default.fileExists(atPath: configPath) {
                        // 读取并解析config.json
                        if let jsonObject = DMPFileUtil.loadJSONFromFile(filePath: configPath),
                            let name = jsonObject["name"] as? String,
                            let path = jsonObject["path"] as? String,
                            let versionCode = jsonObject["versionCode"] as? Int,
                            let versionName = jsonObject["versionName"] as? String
                        {

                            // 生成应用图标颜色和文字
                            let randomColor = Color(
                                red: Double.random(in: 0...1),
                                green: Double.random(in: 0...1),
                                blue: Double.random(in: 0...1)
                            )
                            let icon = name.isEmpty ? "?" : String(name.prefix(1))

                            // 创建DMPAppConfig并添加到列表
                            var appItem = DMPAppConfig(
                                appName: name, appId: folder
                            )
                            appItem.path = path
                            appItem.versionCode = versionCode
                            appItem.versionName = versionName
                            appItem.color = randomColor
                            appItem.icon = icon

                            appItems.append(appItem)
                        }
                    }
                }
            }
        } catch {
            DMPLogger.debug("读取JSAppBundle目录失败: \(error)")
        }

        return appItems
    }

    /// Resolve a launchable mini program from the app bundle. Cross-app
    /// navigation deliberately uses this source of truth instead of inventing
    /// a config from the caller-provided appId.
    static func getDMPAppConfig(appId: String) -> DMPAppConfig? {
        let normalizedAppId = appId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedAppId.isEmpty else {
            return nil
        }
        return getDMPAppConfigs().first(where: { $0.appId == normalizedAppId })
    }
}
