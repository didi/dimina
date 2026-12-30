import { DMPMap } from "../Utils/DMPMap";
import { Request } from "./DRouterRequest";

/**
 * Converts an owned route-entry count into the index that must remain at the
 * top of NavPathStack. A target of -1 means returning to Navigation's home
 * content and removing every NavDestination.
 */
export class DMPNavPathPopPlan {
  static targetIndex(stackSize: number, popCount: number): number | undefined {
    if (stackSize <= 0 || popCount <= 0) {
      return undefined
    }
    const actualPopCount = Math.min(stackSize, popCount)
    return stackSize - actualPopCount - 1
  }
}

export class DRouter {
  private navStack?: NavPathStack;
  private static instance?: DRouter;

  constructor(navStack?: NavPathStack) {
    this.navStack = navStack;
  }

  init(navStack: NavPathStack) {
    this.navStack = navStack;
  }

  static getInstance(): DRouter {
    if (!DRouter.instance) {
      DRouter.instance = new DRouter();
    }
    return DRouter.instance;
  }

  public build(routeName: string): Request {
    return new Request(routeName, this);
  }

  replace(routeName: string, extras: DMPMap) {
    this.navStack?.replacePathByName(routeName, extras)
  }

  push(routeName: string, extras: DMPMap) {
    this.navStack?.pushPathByName(routeName, extras)
  }

  pop(animated: boolean = true, embeddedAppIndex?: number) {
    if (embeddedAppIndex === undefined) this.navStack?.pop(animated)
    else this.popEntries(1, animated, embeddedAppIndex)
  }

  hasPreview(appIndex: number): boolean {
    const stack = this.navStack
    if (!stack || stack.size() === 0) return false
    const params = stack.getParamByIndex(stack.size() - 1) as DMPMap | undefined
    return !!params && params.get('appIndex') === appIndex && params.get('webViewId') === undefined
  }

  // A preview carries appIndex but no webViewId. Count it with its page and
  // stop at the boundary of the next mini program in this card.
  private embeddedEntryCount(pageCount: number, appIndex: number): number {
    const stack = this.navStack
    if (!stack) return 0
    let entries = 0
    for (let i = stack.size() - 1; i >= 0 && pageCount > 0; i--) {
      const params = stack.getParamByIndex(i) as DMPMap | undefined
      if (!params || params.get('appIndex') !== appIndex) break
      entries++
      if (params.get('webViewId') !== undefined) pageCount--
    }
    return entries
  }

  dismissPreviews(appIndex: number): void {
    this.popEntries(this.embeddedEntryCount(1, appIndex) - 1, false)
  }

  /**
   * Pops a contiguous group of Dimina-owned destinations as one Navigation
   * operation. This gives closeMiniProgram one visible transition instead of
   * scheduling an animation for every page in the mini-program stack.
   */
  popEntries(count: number, animated: boolean = true, embeddedAppIndex?: number) {
    const navStack = this.navStack
    if (!navStack) {
      return
    }
    const entries = embeddedAppIndex === undefined ? count : this.embeddedEntryCount(count, embeddedAppIndex)
    const targetIndex = DMPNavPathPopPlan.targetIndex(navStack.size(), entries)
    if (targetIndex === undefined) {
      return
    }
    navStack.popToIndex(targetIndex, animated)
  }

  popToRoot() {
    this.navStack?.popToIndex(-1)
  }
}
