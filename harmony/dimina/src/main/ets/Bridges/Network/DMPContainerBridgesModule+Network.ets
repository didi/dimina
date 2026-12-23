import { DMPContainerBridgesModule } from '../DMPContainerBridgesModule'

import { DMPBridgeCallback, DMPBridgeCallbackType } from '../DMPTSUtil'
import network from '@system.network';
import { DMPMap } from '../../Utils/DMPMap';

export class DMPContainerBridgesModuleNetwork extends DMPContainerBridgesModule {
  // 每次系统订阅独占一张回调表。取消后晚到的成功/失败只属于旧表。
  private subscription: Map<string, DMPBridgeCallback> | null = null;

  getExportMethods(): string[] {
    return ['getNetworkType', 'onNetworkStatusChange', 'offNetworkStatusChange'];
  }

  getNetworkType(_: DMPMap, callback: DMPBridgeCallback) {
    let result: DMPMap = new DMPMap()

    network.getType({
      success: (data) => {
        // 网络类型，可能的值有2g，3g，4g，5g，wifi，none等
        result.set('networkType', data.type.toLowerCase())
        this.invokeSuccessCallback(callback, result)
      }
    });
  }

  onNetworkStatusChange(data: DMPMap, callback: DMPBridgeCallback) {
    const callbackId = data.getString('callbackId') ?? data.getString('success');
    if (!callbackId) {
      this.invokeFailureCallback(callback, null, 'onNetworkStatusChange:fail invalid callback');
      return;
    }
    if (this.subscription) {
      this.subscription.set(callbackId, callback);
      return;
    }
    const callbacks = new Map<string, DMPBridgeCallback>();
    callbacks.set(callbackId, callback);
    this.subscription = callbacks;
    const fail = (): void => {
      if (this.subscription !== callbacks) return;
      this.subscription = null;
      const pending = Array.from(callbacks.values());
      callbacks.clear();
      const result = new DMPMap();
      result.set('errMsg', 'onNetworkStatusChange:fail subscribe failed');
      pending.forEach((current: DMPBridgeCallback) => {
        current(result, DMPBridgeCallbackType.Fail);
      });
    };
    try {
      network.subscribe({
        success: (status) => {
          if (this.subscription !== callbacks) return;
          const networkType = status.type.toLowerCase();
          const result = new DMPMap();
          result.set('isConnected', networkType !== 'none');
          result.set('networkType', networkType);
          callbacks.forEach((current: DMPBridgeCallback) => {
            current(result, DMPBridgeCallbackType.Success);
          });
        },
        fail: fail
      });
    } catch (_) {
      fail();
    }
  }

  offNetworkStatusChange(data: DMPMap, _callback: DMPBridgeCallback) {
    if (!this.subscription) return;
    const callbackId = data.getString('callbackId');
    if (callbackId) this.subscription.delete(callbackId);
    if (!callbackId || this.subscription.size === 0) {
      this.releaseSubscription();
    }
  }

  dispose(): void {
    this.releaseSubscription();
  }

  private releaseSubscription(): void {
    if (!this.subscription) return;
    this.subscription.clear();
    this.subscription = null;
    network.unsubscribe();
  }
}
