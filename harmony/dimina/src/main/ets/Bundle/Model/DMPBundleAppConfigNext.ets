import { DMPMap } from '../../Utils/DMPMap';

// TabBar item configuration
export interface DMPTabBarItem {
  pagePath: string;
  text: string;
  iconPath?: string;
  selectedIconPath?: string;
}

// TabBar configuration
export interface DMPTabBarConfig {
  color: string;
  selectedColor: string;
  backgroundColor: string;
  borderStyle: string;  // "black" or "white"
  list: DMPTabBarItem[];
}

//app-config.json
export class DMPBundleAppConfigNext {
  data: object;
  app: object;
  modules: object;
  pages: string[] | null;
  style: string;
  sitemapLocation: string;
  subPackages: SubPackageConfig[];
  _entryPagePath: string;
  runtimeType: string;
  moduleMaps: Map<string, ModuleConfig>
  tabBar?: DMPTabBarConfig;

  constructor(data: object) {
    this.data = data
    this.app = data['app']
    this.modules = data['modules']
    this.moduleMaps = DMPMap.toMap<string, ModuleConfig>(this.modules)

    this.pages = this.app['pages'];
    this.style = this.app['style'];
    this.sitemapLocation = this.app['sitemapLocation'];
    this.subPackages = this.app['subPackages'];
    this._entryPagePath = this.app['entryPagePath'];
    this.runtimeType = this.app['runtimeType'] === 'game' ? 'game' : 'miniProgram';

    // Parse tabBar config
    if (this.app['tabBar']) {
      const tabBarData: ESObject = this.app['tabBar'] as ESObject;
      if (tabBarData['list'] && (tabBarData['list'] as Array<ESObject>).length > 0) {
        this.tabBar = {
          color: tabBarData['color'] || '#999999',
          selectedColor: tabBarData['selectedColor'] || '#1890ff',
          backgroundColor: tabBarData['backgroundColor'] || '#ffffff',
          borderStyle: tabBarData['borderStyle'] || 'black',
          list: (tabBarData['list'] as Array<ESObject>).map((item: ESObject): DMPTabBarItem => {
            return {
              pagePath: item['pagePath'] as string,
              text: item['text'] as string,
              iconPath: item['iconPath'] as string | undefined,
              selectedIconPath: item['selectedIconPath'] as string | undefined
            };
          })
        };
      }
    }
  }

  /**
   * app.json 的 `networkTimeout.connectSocket`，毫秒。没配这一项、或配了非数字/非正数时
   * 是 null，由调用方继续回落到自己的默认值。
   */
  get networkTimeoutConnectSocketMs(): number | null {
    const networkTimeout: ESObject = this.app['networkTimeout'];
    if (!networkTimeout) {
      return null;
    }
    const raw: ESObject = networkTimeout['connectSocket'];
    if (typeof raw !== 'number') {
      return null;
    }
    const ms: number = raw as number;
    if (!Number.isFinite(ms) || ms <= 0 || ms > 0x7fffffff) {
      return null;
    }
    return Math.trunc(ms);
  }

  public getRootPackage(pagePath: string): string {
    return this.moduleMaps.get(pagePath)?.root ?? this.getDeclaredSubpackageRoot(pagePath) ?? "main";
  }

  public isContainsPage(pagePath: string): boolean {
    if (!pagePath) return false;
    if (this.moduleMaps.has(pagePath) || this.pages?.some(page => page.replace(/^\/+/, '') === pagePath)) return true;
    return this.getDeclaredSubpackageRoot(pagePath) !== undefined;
  }

  private getDeclaredSubpackageRoot(pagePath: string): string | undefined {
    for (const pkg of this.subPackages ?? []) {
      const root = pkg.root?.replace(/^\/+|\/+$/g, '');
      if (root && pkg.pages?.some(page => `${root}/${page.replace(/^\/+/, '')}` === pagePath)) return root;
    }
    return undefined;
  }

  public getModuleConfig(pagePath: string): ModuleConfig | undefined | null {
    return this.moduleMaps.get(pagePath);
  }

  public static fromJsonString(json: string): DMPBundleAppConfigNext | null {
    const dictionary: object = JSON.parse(json);
    let config = new DMPBundleAppConfigNext(dictionary);
    return config;
  }

  get entryPagePath(): string {
    if (!this._entryPagePath || !this._entryPagePath.length) {
      this._entryPagePath = this.pages![0]
    }
    // 权威 getter 统一输出无前导斜杠路径，与页面栈/模块表的 key 口径一致
    return this._entryPagePath.replace(/^\/+/, '')
  }

  set entryPagePath(path: string) {
    this._entryPagePath = path
  }

  // Keep an explicit white distinguishable from the default while navigating.
  getPageBackgroundColor(pagePath: string): string | undefined {
    return this.modules[pagePath]?.['backgroundColor'] || this.app['window']?.['backgroundColor']
  }

  getPageConfigNext(pagePath: string): DMPMap {
    const pagePrivateConfig: object = this.modules[pagePath] ?? new Object();
    const appWindowConfig: object = this.app['window'] ?? new Object();

    const mergedConfig = new DMPMap();
    mergedConfig.set('navigationBarTitleText',
      pagePrivateConfig['navigationBarTitleText'] || appWindowConfig['navigationBarTitleText'] || '');
    mergedConfig.set('navigationBarBackgroundColor',
      pagePrivateConfig['navigationBarBackgroundColor'] || appWindowConfig['navigationBarBackgroundColor'] || '#FFFFFF');
    mergedConfig.set('navigationBarTextStyle',
      pagePrivateConfig['navigationBarTextStyle'] || appWindowConfig['navigationBarTextStyle']|| 'black');
    mergedConfig.set('backgroundColor', this.getPageBackgroundColor(pagePath) || '#fff');
    mergedConfig.set('navigationStyle',
      pagePrivateConfig['navigationStyle'] || appWindowConfig['navigationStyle'] || 'default');
    mergedConfig.set('showStatusBar', this.runtimeType !== 'game' || this.app['showStatusBar'] === true);
    mergedConfig.set('homeButton',
      pagePrivateConfig['homeButton'] ?? appWindowConfig['homeButton'] ?? false);
    mergedConfig.set('usingComponents', pagePrivateConfig['usingComponents'] || {});

    return mergedConfig;
  }

  /**
   * Get set of all tabBar page paths
   */
  getTabBarPagePaths(): Set<string> {
    if (!this.tabBar) {
      return new Set<string>();
    }
    return new Set(this.tabBar.list.map(item => item.pagePath));
  }

  /**
   * Check if a page is a tabBar page
   */
  isTabBarPage(pagePath: string): boolean {
    return this.getTabBarPagePaths().has(pagePath);
  }
}


interface SubPackageConfig {
  root: string;
  pages: string[];
}

export interface ModuleConfig {
  root: string;
  navigationBarTitleText: string;

}
