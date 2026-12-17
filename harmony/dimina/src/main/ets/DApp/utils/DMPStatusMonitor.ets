export enum EngineStatus {
  STOP,
  LOADING,
  RUN,
}

export enum RenderStatus {
  domReady,
}


export class StatusMonitor<T> {
  private _currentStatus?: T | undefined = undefined;
  private statusListeners: Set<(status: T, data?: Object) => void> = new Set();

  public get currentStatus(): T | undefined {
    return this._currentStatus;
  }

  setStatus(status: T, data?: Object) {
    this._currentStatus = status;
    // A callback may start a retry. Its listener belongs to the next transition.
    for (const listener of Array.from(this.statusListeners)) {
      if (this.statusListeners.has(listener)) listener(status, data);
    }
  }

  addStatusListener(listener: (status: T) => void) {
    this.statusListeners.add(listener);
  }

  removeStatusListener(listener: (status: T) => void) {
    this.statusListeners.delete(listener);
  }
}
