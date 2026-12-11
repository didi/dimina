import { DMPExportModule } from './DMPExportModule';

import { DMPContainerBridgesModuleHttp } from './Network/DMPContainerBridgesModule+Http';
import { DMPContainerBridgesModuleStorage } from './DMPContainerBridgesModule+Storage';
import { DMPContainerBridgesModuleFile } from './DMPContainerBridgesModule+File';
import { DMPContainerBridgesModuleVideoDecoder } from './DMPContainerBridgesModule+VideoDecoder';
import { DMPModuleManager } from './DMPModuleManager';
import { WorkerAppData } from '../Service/DMPSendableObjects';
import { DMPNetworkRequestResolver } from '../HttpManager/DMPHttp';

export class DMPWorkerModuleManager extends DMPModuleManager {
  exportModules: Map<string, DMPExportModule>;
  app: WorkerAppData;
  private fileModule: DMPContainerBridgesModuleFile;
  private httpModule: DMPContainerBridgesModuleHttp;
  private videoDecoderModule: DMPContainerBridgesModuleVideoDecoder;

  constructor(app: WorkerAppData, interceptNetworkRequest?: DMPNetworkRequestResolver) {
    super();
    this.app = app;
    this.exportModules = new Map();
    const module = new DMPExportModule('DMPContainerBridgesModule', 'DMPContainerBridgesModule')
    this.exportModules['DMPContainerBridgesModule'] = module
    this.httpModule = new DMPContainerBridgesModuleHttp(app, interceptNetworkRequest)
    this.registerModule(this.httpModule)
    this.registerModule(new DMPContainerBridgesModuleStorage(app))
    this.fileModule = new DMPContainerBridgesModuleFile(app)
    this.registerModule(this.fileModule)
    this.videoDecoderModule = new DMPContainerBridgesModuleVideoDecoder(app)
    this.registerModule(this.videoDecoderModule)

  }

  dispose(): void {
    this.httpModule.dispose()
    this.fileModule.dispose()
    this.videoDecoderModule.dispose()
  }
}



