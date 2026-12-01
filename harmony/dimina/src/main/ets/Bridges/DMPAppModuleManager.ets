import { DMPExportModule } from './DMPExportModule';
import { DMPContainerBridgesModuleExt } from './DMPContainerBridgesModule+Ext';
import { DMPExtModuleHandler } from './DMPExtModuleHandler';
import { DMPContainerBridgesModuleActionSheet } from './DMPContainerBridgesModule+ActionSheet';
import { DMPContainerBridgesModulePopUp } from './DMPContainerBridgesModule+Popup';
import { DMPContainerBridgesModuleNavigator } from './DMPContainerBridgesModule+Navigator';
import { DMPContainerBridgesModuleDom } from './DMPContainerBridgesModule+Dom';
import { DMPContainerBridgesModuleWeb } from './DMPContainerBridgesModule+Web';
import { DMPContainerBridgesModuleSystem } from './DMPContainerBridgesModule+System';
import { DMPContainerBridgesModuleAnalytics } from './DMPContainerBridgesModule+Analytics';
import { DMPContainerBridgesModuleComponentAPI } from './DMPContainerBridgesModule+ComponentAPI';
import { DMPContainerBridgesModuleContact } from './DMPContainerBridgesModule+Contact';
import { DMPContainerBridgesModuleShare } from './Share/DMPContainerBridgesModule+Share';
import { DMPContainerBridgesModuleCamera } from './DMPContainerBridgesModule+Camera';
import { DMPContainerBridgesModuleNetwork } from './Network/DMPContainerBridgesModule+Network';
import { DMPContainerBridgesModuleWebSocket } from './Network/DMPContainerBridgesModule+WebSocket';
import { DMPContainerBridgesModuleStorage } from './DMPContainerBridgesModule+Storage';
import { DMPContainerBridgesModuleMenu } from './DMPContainerBridgesModule+Menu';
import { DMPContainerBridgesModuleToast } from './DMPContainerBridgesModule+Toast';
import { DMPContainerBridgesModuleImage } from './DMPContainerBridgesModule+Image';
import { DMPContainerBridgesModuleVibrate } from './DMPContainerBridgesModule+Vibrate';
import { DMPContainerBridgesModuleCallPhone } from './DMPContainerBridgesModule+CallPhone';
import { DMPContainerBridgesModuleAudio } from './Audio/DMPContainerBridgesModule+Audio';
import { DMPContainerBridgesModuleClipBoard } from './DMPContainerBridgesModule+Clipboard';
import { DMPContainerBridgesModuleOpenSetting } from './DMPContainerBridgesModule+OpenSetting';
import { DMPContainerBridgesModuleScanCode } from './DMPContainerBridgesModule+ScanQRCode';
import { DMPContainerBridgesModuleLocation } from './DMPContainerBridgesModule+Location';
import DMPContainerBridgesModuleLoading from './DMPContainerBridgesModule+Loading';
import { DMPContainerBridgesModulePrivacy } from './DMPContainerBridgesModule+Privacy';
import { DMPContainerBridgesModuleScroll } from './DMPContainerBridgesModule+Scroll';
import { DMPContainerBridgesModuleMisc } from './DMPContainerBridgesModule+Misc';
import { DMPModuleManager } from './DMPModuleManager';
import { DMPContainerBridgesModuleNavigationBar } from './DMPContainerBridgesModule+NavigationBar';
import { DMPContainerBridgesModuleNavigateToMiniProgram } from './DMPContainerBridgesModule+NavigateToMiniProgram';
import { DMPApp } from '../DApp/DMPApp';
import { DMPContainerBridgesModuleBluetooth } from './DMPContainerBridgesModule+Bluetooth';
import { DMPContainerBridgesModuleVideo } from './DMPContainerBridgesModule+Video'
import { DMPContainerBridgesModuleTabBar } from './DMPContainerBridgesModule+TabBar';
import { DMPContainerBridgesModuleFile } from './DMPContainerBridgesModule+File';
import { DMPContainerBridgesModuleCanvas } from './DMPContainerBridgesModule+Canvas';
import { DMPContainerBridgesModuleLocalNetwork } from './Network/DMPContainerBridgesModule+LocalNetwork';
import { DMPContainerBridgesModuleScreen } from './DMPContainerBridgesModule+Screen';
import { DMPDisposableAppModuleManager } from './DMPAppModuleManagerLifecycle';


export class DMPAppModuleManager extends DMPModuleManager implements DMPDisposableAppModuleManager {
  exportModules: Map<string, DMPExportModule>;
  app: DMPApp;

  /** 宿主注册的第三方扩展模块表 */
  private extModules: Map<string, DMPExtModuleHandler> = new Map();
  /** 懒创建的 Ext Bridge 模块实例 */
  private extBridgeModule: DMPContainerBridgesModuleExt | null = null;
  private bluetoothModule: DMPContainerBridgesModuleBluetooth;
  private localNetworkModule: DMPContainerBridgesModuleLocalNetwork;
  private networkModule: DMPContainerBridgesModuleNetwork;
  private fileModule: DMPContainerBridgesModuleFile;
  private locationModule: DMPContainerBridgesModuleLocation;
  /** Screen 模块实例（含系统截图监听），销毁时需要清理系统监听 */
  private screenModule: DMPContainerBridgesModuleScreen;

  registerExtModule(moduleName: string, handler: DMPExtModuleHandler): void {
    this.extModules.set(moduleName, handler);
    // 若已有实例则直接更新模块表（extModules 是同一引用，自动生效）
    if (!this.extBridgeModule) {
      this.extBridgeModule = new DMPContainerBridgesModuleExt(this.app, this.extModules);
    }
  }

  getExtBridgeModule(): DMPContainerBridgesModuleExt | null {
    return this.extBridgeModule;
  }

  constructor(app: DMPApp) {
    super();
    this.app = app;
    this.exportModules = new Map();
    const module = new DMPExportModule('DMPContainerBridgesModule', 'DMPContainerBridgesModule')
    this.exportModules['DMPContainerBridgesModule'] = module

    this.registerModule(new DMPContainerBridgesModuleMisc(app))
    this.registerModule(new DMPContainerBridgesModuleActionSheet(app))
    this.bluetoothModule = new DMPContainerBridgesModuleBluetooth(app)
    this.registerModule(this.bluetoothModule)
    this.registerModule(new DMPContainerBridgesModuleComponentAPI(app))
    this.registerModule(new DMPContainerBridgesModulePopUp(app))
    this.registerModule(new DMPContainerBridgesModuleDom(app))
    this.registerModule(new DMPContainerBridgesModuleNavigator(app))
    this.registerModule(new DMPContainerBridgesModuleWeb(app))
    this.registerModule(new DMPContainerBridgesModuleSystem(app))

    this.registerModule(new DMPContainerBridgesModuleAnalytics(app))
    this.registerModule(new DMPContainerBridgesModuleContact(app))

    this.registerModule(new DMPContainerBridgesModuleShare(app))
    this.registerModule(new DMPContainerBridgesModuleCamera(app))
    this.networkModule = new DMPContainerBridgesModuleNetwork(app)
    this.registerModule(this.networkModule)
    this.localNetworkModule = new DMPContainerBridgesModuleLocalNetwork(app)
    this.registerModule(this.localNetworkModule)
    this.registerModule(new DMPContainerBridgesModuleWebSocket(app))
    this.registerModule(new DMPContainerBridgesModuleStorage(app))
    this.fileModule = new DMPContainerBridgesModuleFile(app)
    this.registerModule(this.fileModule)

    this.registerModule(new DMPContainerBridgesModuleMenu(app))
    this.registerModule(new DMPContainerBridgesModuleImage(app))
    this.registerModule(new DMPContainerBridgesModuleVideo(app))
    this.registerModule(new DMPContainerBridgesModuleToast(app))
    this.registerModule(new DMPContainerBridgesModuleVibrate(app))
    this.registerModule(new DMPContainerBridgesModuleCallPhone(app))
    this.registerModule(new DMPContainerBridgesModuleAudio(app))
    this.registerModule(new DMPContainerBridgesModuleClipBoard(app))
    this.registerModule(new DMPContainerBridgesModuleOpenSetting(app))

    this.registerModule(new DMPContainerBridgesModuleScanCode(app))
    this.locationModule = new DMPContainerBridgesModuleLocation(app)
    this.registerModule(this.locationModule)
    this.registerModule(new DMPContainerBridgesModuleLoading(app))
    this.registerModule(new DMPContainerBridgesModulePrivacy(app))
    this.registerModule(new DMPContainerBridgesModuleScroll(app))
    this.registerModule(new DMPContainerBridgesModuleNavigationBar(app))
    this.registerModule(new DMPContainerBridgesModuleNavigateToMiniProgram(app))
    this.registerModule(new DMPContainerBridgesModuleTabBar(app))
    this.registerModule(new DMPContainerBridgesModuleCanvas(app))
    this.screenModule = new DMPContainerBridgesModuleScreen(app)
    this.registerModule(this.screenModule)
  }

  cancelLocationPickerForPage(webViewId: number): void {
    this.locationModule.cancelForPage(webViewId)
  }

  setLocationForeground(foreground: boolean): void {
    this.locationModule.setForeground(foreground)
  }

  dispose(): void {
    this.bluetoothModule.dispose();
    this.localNetworkModule.dispose();
    this.networkModule.dispose();
    this.fileModule.dispose();
    this.locationModule.dispose();
    // 移除系统截图监听（onUserCaptureScreen）
    this.screenModule.dispose();
    this.extBridgeModule?.cancelAllSubscriptions();
  }
}
