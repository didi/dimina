import { DMPBundleLoader } from './DMPBundleLoader';
import { DMPBundleInstallConfig } from '../Model/DMPBundleInstallConfig';
import { DMPBundleLoadInfo } from '../Model/DMPBundleLoadInfo';
import bundleManager from '@ohos.bundle.bundleManager';
import { DMPPreference } from '../../Utils/DMPPreference';
import { DMPFileManager } from '../Util/DMPFileManager';
import { DMJSAppBundleConfig } from '../Model/DMJSAppBundleConfig';
import { DMPJSSdkBundleConfig } from '../Model/DMPJSSdkBundleConfig';
import { DMPContextUtils } from '../../Utils/DMPContextUtils';
import { DMPRawFileUtils } from '../../Utils/DMPRawFileUtils';
import { DMPStringUtils } from '../../Utils/DMPStringUtils';
import { DMPLogger } from '../../EventTrack/DMPLogger';
import { Tags } from '../../EventTrack/Tags';
import { ErrorCode } from '../Model/DMPBundleError';
import { DMPAppManager } from '../../DApp/DMPAppManager';
import { DMPApp } from '../../DApp/DMPApp';
import { DMPMap } from '../../Utils/DMPMap';
import { DMPTextUtils } from '../../Utils/DMPTextUtils';
import { DialogManager } from '../../Bridges/Widget/DialogManager';
import { EngineStatus } from '../../DApp/utils/DMPStatusMonitor';
import { DMPRemoteUpdateManager } from '../DMPRemoteUpdateManager';

const VERSION_READ_TIMEOUT_MS = 5000;

interface DMPSharedSdkInstall {
  versionCode: number;
  ready: Promise<void>;
}

// Only bound local metadata reads. Downloads and installation have their own lifetimes.
async function readVersion<T>(request: Promise<T>): Promise<T> {
  let timer = -1;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Host version lookup timed out')), VERSION_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class DMPReleaseBundleLoader implements DMPBundleLoader {
  // Share only a completed lookup. A cold launch must have its own timeout
  // even if another mini program is still waiting for Bundle Manager.
  private static hostBundle?: bundleManager.BundleInfo;
  // All apps in this host publish to the same jssdk/config.json. Only the SDK
  // writer is shared. App bundles, manifest checks and launches stay independent.
  private static sdkInstall?: DMPSharedSdkInstall;
  //文件管理
  private fileManager: DMPFileManager = DMPFileManager.sharedInstance();
  installConfig: DMPBundleInstallConfig | null = null;
  installBundleInfo: DMPBundleLoadInfo | null = null;
  _launchBundleReady: ((config: DMPBundleLoadInfo) => void) | null = null;
  _loadError: ((code: number, errMsg: string) => void) | null = null;
  //启动包准备好
  private isLaunchBundleReady = false
  private app: DMPApp

  constructor(app: DMPApp) {
    this.app = app;
  }

  async install(installConfig: DMPBundleInstallConfig, launchBundleReady: (config: DMPBundleLoadInfo) => void,
    loadComplete?: (config: DMPBundleLoadInfo) => void,
    loadError?: (code: number, errMsg: string) => void): Promise<DMPBundleLoadInfo> {
    DMPLogger.i(Tags.BUNDLE, "ReleaseBundleLoader install start");
    this.isLaunchBundleReady = false;
    this._launchBundleReady = launchBundleReady;
    this._loadError = this.loadErrorProxy(loadError)
    let bundleLoadInfo = new DMPBundleLoadInfo();
    this.installBundleInfo = bundleLoadInfo;
    bundleLoadInfo.appId = installConfig.appId
    bundleLoadInfo.appIndex = installConfig.appIndex;
    this.installConfig = installConfig;
    const generation = this.app.runtimeGeneration;
    try {
      this.fileManager.initRootDir(this.installConfig!.appId)
      await this.loadAppVersion(bundleLoadInfo);
      if (generation !== this.app.runtimeGeneration) return bundleLoadInfo;
      await this.loadLocalPackage(bundleLoadInfo);
      // 只有完整启动配置已交付，才允许清理历史版本。
      if (this.isLaunchBundleReady) {
        await this.clearHistoryVersion(bundleLoadInfo)
        loadComplete?.(bundleLoadInfo)
      }
    } catch (error) {
      this.handleException(Tags.LOAD_LOCAL_BUNDLE, ErrorCode.LOAD_LOCAL_BUNDLE_FAILED, error);
    }
    DMPLogger.i(Tags.BUNDLE, "ReleaseBundleLoader install end");
    return bundleLoadInfo;
  }

  private loadErrorProxy(loadError: ((code: number, errMsg: string) => void) | undefined): ((code: number,
    errMsg: string) => void) | null {
    return (code: number, msg: string) => {
      loadError?.(code, msg);
    };
  }

  showLaunchFailDialog(msg: string) {
    DialogManager.getInstance().showDialog({
      title: "提示",
      confirmText: "重试",
      content: msg,
      showCancel: true,
      cancelText: '取消',
      cancelColor: "#000000",
      confirmColor: '#576B95',
      cancel: () => {
        this.app.engineStatus.setStatus(EngineStatus.STOP)
      },
      confirm: () => {
        this.app.engineStatus.setStatus(EngineStatus.STOP)
        this.app.startPackageLoader(DMPContextUtils.getUIAbilityContext())
      }
    })
  }

  async loadAppVersion(bundleLoadInfo: DMPBundleLoadInfo) {
    DMPLogger.i(Tags.BUNDLE, "加载应用版本");
    const bundle = DMPReleaseBundleLoader.hostBundle ?? await readVersion(
      bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT)
    );
    DMPReleaseBundleLoader.hostBundle ??= bundle;
    bundleLoadInfo.appVersionName = bundle.versionName;
    bundleLoadInfo.appVersionCode = bundle.versionCode;
    const preferences = DMPPreference.getInstance();
    bundleLoadInfo.cacheVersionName = await readVersion(preferences.get<string>(bundleLoadInfo.appId + "_versionName", "1.0.0"));
    bundleLoadInfo.cacheVersionCode = await readVersion(preferences.get<number>(bundleLoadInfo.appId + "_versionCode", 0));
    DMPLogger.i(Tags.BUNDLE,
      `appVersionName=${bundleLoadInfo.appVersionName} appVersionCode=${bundleLoadInfo.appVersionCode}`);
    DMPLogger.i(Tags.BUNDLE,
      `cacheVersionName=${bundleLoadInfo.cacheVersionName} cacheVersionCode=${bundleLoadInfo.cacheVersionCode}`);
  }

  //加载底包
  async loadLocalPackage(bundleLoadInfo: DMPBundleLoadInfo) {
    try {
      // 先读取沙箱中已安装的版本；调试开关不参与发布包的安装和版本决策。
      this.loadCacheConfig(bundleLoadInfo);
      // 资源版本独立于宿主版本，每次准备启动包时都比较；同版和旧版不会重复解压。
      this.loadLocalBundleConfig(bundleLoadInfo);
      await this.installLocalJsAppBundle(bundleLoadInfo);
      await this.installLocalJSSDKBundle(bundleLoadInfo);
      if (bundleLoadInfo.isAppUpdate()) {
        DMPLogger.i(Tags.LOAD_LOCAL_BUNDLE, '应用有更新');
        //安装成功以后，存储version
        DMPPreference.getInstance().put(bundleLoadInfo.appId + "_versionName", bundleLoadInfo.appVersionName!)
        DMPPreference.getInstance().put(bundleLoadInfo.appId + "_versionCode", bundleLoadInfo.appVersionCode!)
      }
      await this.installManifestPackageIfNeeded(bundleLoadInfo);
      this.tryLaunchApp(bundleLoadInfo);
    } catch (e) {
      this.handleException(Tags.LOAD_LOCAL_BUNDLE, ErrorCode.LOAD_LOCAL_BUNDLE_FAILED, e);
    }
  }

  private async installManifestPackageIfNeeded(bundleLoadInfo: DMPBundleLoadInfo): Promise<void> {
    const installed = await DMPRemoteUpdateManager.sharedInstance()
      .installInitialPackageIfNeeded(this.app);
    const cacheJSAppConfig = this.fileManager.loadJSAppConfig(bundleLoadInfo.appId);
    bundleLoadInfo.cacheJSAppBundleConfig = DMJSAppBundleConfig.fromJson(cacheJSAppConfig);
    if (bundleLoadInfo.cacheJSAppBundleConfig == null) {
      throw new Error('mini program package has no valid cached config');
    }
    if (installed) DMPLogger.i(Tags.LOAD_REMOTE_BUNDLE, 'ManifestUrl 首次安装完成');
  }

  private loadCacheConfig(bundleLoadInfo: DMPBundleLoadInfo) {
    bundleLoadInfo.cacheJSAppBundleConfig = DMJSAppBundleConfig.fromJson(
      this.fileManager.loadJSAppConfig(bundleLoadInfo.appId));
    bundleLoadInfo.cacheJSSdkBundleConfig = DMPJSSdkBundleConfig.fromJson(
      this.fileManager.loadJSSdkConfig());
  }

  private tryLaunchApp(bundleLoadInfo: DMPBundleLoadInfo) {
    try {
      DMPLogger.i(Tags.BUNDLE, '尝试启动小程序');
      if (this._launchBundleReady == null) {
        DMPLogger.i(Tags.BUNDLE, '小程序已启动');
      } else if (!this.checkCacheConfigExist(bundleLoadInfo)) {
        this.waitLoadError(ErrorCode.LAUNCH_FAILED, '小程序配置不完整不允许启动');
      } else {
        DMPLogger.i(Tags.BUNDLE, '启动包已准备好,确认可以启动');
        DMPLogger.i(Tags.BUNDLE,
          '启动配置：jsApp:versionCode=' + bundleLoadInfo.cacheJSAppBundleConfig?.versionCode + " versionName=" +
            bundleLoadInfo.cacheJSAppBundleConfig?.versionName);
        DMPLogger.i(Tags.BUNDLE,
          '启动配置：jsSdk:versionCode=' + bundleLoadInfo.cacheJSSdkBundleConfig?.versionCode + " versionName=" +
            bundleLoadInfo.cacheJSSdkBundleConfig?.versionName);
        bundleLoadInfo.currentJsAppBundleConfig = bundleLoadInfo.cacheJSAppBundleConfig
        bundleLoadInfo.currentJsSdkBundleConfig = bundleLoadInfo.cacheJSSdkBundleConfig
        const ready = this._launchBundleReady;
        this._launchBundleReady = null;
        ready(bundleLoadInfo);
        this.isLaunchBundleReady = true;
      }
    } catch (e) {
      this.handleException(Tags.LAUNCH, ErrorCode.LAUNCH_FAILED, e)
    }
  }

  private checkCacheConfigExist(bundleLoadInfo: DMPBundleLoadInfo): boolean {
    return bundleLoadInfo.cacheJSAppBundleConfig != null && bundleLoadInfo.cacheJSSdkBundleConfig != null;
  }

  private async installLocalJSSDKBundle(bundleLoadInfo: DMPBundleLoadInfo): Promise<void> {
    const local = bundleLoadInfo.localJSSdkBundleConfig;
    if (!local) return;
    const cached = DMPJSSdkBundleConfig.fromJson(this.fileManager.loadJSSdkConfig());
    if (cached && cached.versionCode >= local.versionCode) {
      bundleLoadInfo.cacheJSSdkBundleConfig = cached;
      return;
    }

    const pending = DMPReleaseBundleLoader.sdkInstall;
    if (pending && pending.versionCode !== local.versionCode) {
      // Do not inherit a different version's failure. Recheck disk so an older
      // request never replaces a newer version that just finished publishing.
      await pending.ready.catch((): void => {});
      return this.installLocalJSSDKBundle(bundleLoadInfo);
    }
    if (pending) {
      await pending.ready;
    } else {
      const ready = this.fileManager.copyJSSDKAndUnZip(String(local.versionCode));
      DMPReleaseBundleLoader.sdkInstall = { versionCode: local.versionCode, ready };
      try {
        await ready;
      } finally {
        DMPReleaseBundleLoader.sdkInstall = undefined;
      }
    }
    const installed = DMPJSSdkBundleConfig.fromJson(this.fileManager.loadJSSdkConfig());
    if (!installed || installed.versionCode < local.versionCode) {
      throw new Error('Bundled SDK installation did not publish its config');
    }
    bundleLoadInfo.cacheJSSdkBundleConfig = installed;
  }

  private async installLocalJsAppBundle(bundleLoadInfo: DMPBundleLoadInfo) {

    if (bundleLoadInfo.localJSAppBundleConfig != null) {
      let cacheJSAppConfig = this.fileManager.loadJSAppConfig(bundleLoadInfo.appId);
      bundleLoadInfo.cacheJSAppBundleConfig = DMJSAppBundleConfig.fromJson(cacheJSAppConfig);
      if (cacheJSAppConfig?.getBoolean('hostManaged') &&
        DMPRemoteUpdateManager.sharedInstance().getAppVersionInfo(bundleLoadInfo.appId)) {
        return;
      }
      if (bundleLoadInfo.cacheJSAppBundleConfig == null
        || bundleLoadInfo.localJSAppBundleConfig.versionCode > bundleLoadInfo.cacheJSAppBundleConfig.versionCode) {
        await this.fileManager.copyJSAppAndUnZip(this.installConfig!.appId,
          `${bundleLoadInfo.localJSAppBundleConfig.versionCode}`);
        bundleLoadInfo.cacheJSAppBundleConfig = bundleLoadInfo.localJSAppBundleConfig;
        DMPLogger.i(Tags.LOAD_LOCAL_BUNDLE, '复制jsApp底包完成');
      } else {
        DMPLogger.i(Tags.LOAD_LOCAL_BUNDLE, 'jsApp缓存版本已是最新版');
      }
    }
    if (bundleLoadInfo.localJSAppBundleConfig == null) {
      DMPLogger.i(Tags.LOAD_LOCAL_BUNDLE, '无底包模式');
    }
  }


  private loadLocalBundleConfig(bundleLoadInfo: DMPBundleLoadInfo) {
    let localJSAppConfigJson = DMPRawFileUtils.loadFile(DMPContextUtils.getUIAbilityContext(),
      `jsapp/${this.installConfig!.appId}/config.json`);
    if (DMPStringUtils.isNotEmpty(localJSAppConfigJson)) {
      bundleLoadInfo.localJSAppBundleConfig =
        DMJSAppBundleConfig.fromJson(DMPMap.createFromString(localJSAppConfigJson));
    }
    let localJSSdkConfigJson =
      DMPRawFileUtils.loadFile(DMPContextUtils.getUIAbilityContext(), 'jssdk/config.json');
    if (DMPStringUtils.isNotEmpty(localJSSdkConfigJson)) {
      bundleLoadInfo.localJSSdkBundleConfig =
        DMPJSSdkBundleConfig.fromJson(DMPMap.createFromString(localJSSdkConfigJson));
    }
    DMPLogger.i(Tags.LOAD_LOCAL_BUNDLE, "loadLocalBundleConfig complete")
  }

  //清理历史版本
  async clearHistoryVersion(bundleLoadInfo: DMPBundleLoadInfo) {
    DMPLogger.i(Tags.BUNDLE, "清理历史版本")
    if (bundleLoadInfo.cacheJSAppBundleConfig != null) {
      await this.fileManager.clearJSAppHistoryBundle(bundleLoadInfo);
    }
    if (bundleLoadInfo.cacheJSSdkBundleConfig != null) {
      await this.fileManager.clearJSSdkHistoryBundle(bundleLoadInfo);
    }
  }

  waitLaunchReady(launchReady: (config: DMPBundleLoadInfo) => void) {
    this._launchBundleReady = launchReady;

  }

  waitLoadError(code: number, errMsg: string) {
    const loadError = this._loadError;
    this._loadError = null;
    this._launchBundleReady = null;
    loadError?.(code, errMsg)
    if (this.isLaunchBundleReady) {
      this.onUpdateFailed()
    }
  }

  async requestModuleService(module: string): Promise<string> {
    let data = this.readModuleFileToString(module, 'logic.js');
    return data;
  }

  private readModuleFileToString(module: string, fileName: string) {
    let filePath: string = this.readModuleFilePath(module, fileName);
    // DMPLogger.d(Tags.LOAD_LOCAL_BUNDLE, "filePath=" + filePath)
    let data = this.fileManager.readFileToText(filePath);
    return data;
  }

  private readModuleFilePath(module: string, fileName: string) {
    const appId = this.installBundleInfo?.appId!;
    const code = this.installBundleInfo?.cacheJSAppBundleConfig?.versionCode!;
    const dir = this.fileManager.getJSAppVersionDir(appId, code.toString());
    let filePath: string;
    if (module === "/" || module === "") {
      filePath = `${dir}/${fileName}`;
    } else {
      filePath = `${dir}/${module}/${fileName}`;
    }
    return filePath;
  }

  async requestServiceJsUri(): Promise<string> {
    DMPLogger.i(Tags.LAUNCH, "requestMainJsUri start")
    const version = this.installBundleInfo?.cacheJSSdkBundleConfig?.versionCode!;
    const dir = this.fileManager.getJSSdkVersionDevDir(`${version}`);
    const path: string = `${dir}/assets/service.js`;
    DMPLogger.i(Tags.LAUNCH, "requestMainJsUri end")
    return path;
  }

  async requestLogicJsUri(): Promise<string> {
    DMPLogger.i(Tags.LAUNCH, "requestLogicJsUri start")
    let path = this.readModuleFilePath('main', 'logic.js')
    DMPLogger.i(Tags.LAUNCH, "requestLogicJsUri end")
    return path;
  }

  async requestConfigFile(): Promise<string> {
    DMPLogger.i(Tags.LAUNCH, "requestConfigFile start")
    let data = this.readModuleFileToString('main', 'app-config.json');
    if (DMPTextUtils.isEmpty(data)) {
      DMPLogger.e(Tags.LAUNCH, "request config is null")
    }
    DMPLogger.i(Tags.LAUNCH, "requestConfigFile end")
    return data
  }

  //获取当前jsApp 目录
  getJsAppDir(): string {
    const appId = this.installBundleInfo!.appId;
    const code = this.installBundleInfo?.currentJsAppBundleConfig?.versionCode!;
    return DMPFileManager.sharedInstance().getJSAppVersionDir(appId, code.toString());
  }

  //获取当前jsApp 版本
  getJsAppVersion(): string {
    return this.installBundleInfo?.currentJsAppBundleConfig?.versionCode?.toString()!;
  }

  //获取当前jssdk 目录
  getJSSdkDir(): string {
    const version = this.installBundleInfo?.currentJsSdkBundleConfig?.versionCode!;
    return DMPFileManager.sharedInstance().getJSSdkVersionDevDir(`${version}`);
  }

  //小程序根目录
  getAppRootDir(): string {
    return this.fileManager.getJSAppDir(this.installBundleInfo!.appId)
  }

  private onUpdateFailed() {
    DMPLogger.d(Tags.LOAD_REMOTE_BUNDLE, "通知小程序获取最新版本失败");
    let param: DMPMap = new DMPMap()
    param.set('event', 'updatefail');
    this.onUpdateManagerCall('onUpdateStatusChange', param)
  }

  private onUpdateManagerCall(method: string, arg: DMPMap) {
    // 需要移交给APP去执行
    const app = DMPAppManager.sharedInstance().getApp(this.installConfig!.appIndex)
    if (app) {
      app.onUpdateManagerCall(method, arg)
    }
  }

  private handleException(tag: string, errCode: number, e: object) {
    const errMsg: string = e.toString();
    DMPLogger.e(tag, `errCode :${errCode}, errMsg :${errMsg}`);
    this.waitLoadError(errCode, errMsg);
  }
}
