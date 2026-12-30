import { DMPMiniProgramPresentationStack } from '../DApp/DMPMiniProgramPresentationStack'
import { DRouter } from '../Navigator/DRouter'
import { DMPMap } from '../Utils/DMPMap'

export class DMPViewport {
  readonly width: number
  readonly height: number

  constructor(width: number, height: number) {
    this.width = Math.round(width)
    this.height = Math.round(height)
  }

  valid(): boolean {
    return Number.isFinite(this.width) && Number.isFinite(this.height) && this.width > 0 && this.height > 0
  }

  equals(other?: DMPViewport): boolean {
    return this.width === other?.width && this.height === other?.height
  }

  metrics(device: DMPMap): DMPMap {
    // The device snapshot is shared with full-screen apps. Never mutate it.
    const metrics = DMPMap.createFromDMPMap(device)
    metrics.set('windowWidth', this.width)
    metrics.set('windowHeight', this.height)
    metrics.set('statusBarHeight', 0)
    metrics.set('navigationHeight', 0)
    metrics.set('screenTop', 0)
    metrics.set('safeArea', new DMPMap({
      left: 0, top: 0, right: this.width, bottom: this.height, width: this.width, height: this.height
    }))
    return metrics
  }
}

/** A nested Navigation and all mini programs opened inside it share this boundary. */
export class DMPEmbeddedHost {
  readonly presentations: DMPMiniProgramPresentationStack = new DMPMiniProgramPresentationStack()
  readonly router: DRouter
  size: DMPViewport
  rootIndex?: number
  onClose?: () => void
  onRootBack?: () => void
  windowName?: string
  pageId?: string
  destinationId?: string
  visibleInHost: boolean = true
  disposed: boolean = false
  closing?: Promise<void>

  constructor(stack: NavPathStack, size: DMPViewport) {
    this.router = new DRouter(stack)
    this.size = size
  }

  sharesBackScope(other: DMPEmbeddedHost): boolean {
    // Do not group unrelated hosts when ArkUI cannot identify the outer page.
    return this.windowName !== undefined && (this.pageId !== undefined || this.destinationId !== undefined) &&
      this.windowName === other.windowName && this.pageId === other.pageId && this.destinationId === other.destinationId
  }

  appClosed(index: number): void {
    if (this.rootIndex !== index || this.disposed) return
    this.disposed = true
    this.onClose?.()
    this.onClose = undefined
    this.onRootBack = undefined
  }
}
