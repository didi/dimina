import { ComponentContent, UIContext } from '@kit.ArkUI'
import { DMPMap } from '../Utils/DMPMap'
import { DMPMapProviders, DMPNativeMapHandle } from './DMPMapProvider'

const MAP_READY_TIMEOUT_MS = 15000

export function hasLocationCoordinates(data: DMPMap): boolean {
  const latitude = data.getNumber('latitude')
  const longitude = data.getNumber('longitude')
  return typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= 180
}

type LocationOutcome = (selection?: DMPMap, error?: string) => void

export class DMPChooseLocation {
  private static nextId: number = 0
  private content?: ComponentContent<DMPChooseLocation>
  private opened: boolean = false
  private closeRequested: boolean = false
  private closeAccepted: boolean = false
  private ownerReleased: boolean = false
  private finished: boolean = false
  private released: boolean = false
  private outcomeReported: boolean = false
  private result?: DMPMap
  private error?: string
  private locateRequest: number = 0
  private mapReadyTimeout?: number
  private handle?: DMPNativeMapHandle
  private selection?: DMPMap
  private uiContext?: UIContext
  private initial?: DMPMap
  private onOutcome: LocationOutcome
  private onRelease: () => void
  readonly isViewer: boolean
  onChange?: () => void
  ready: boolean = false
  locating: boolean = false
  locationFailed: boolean = false

  constructor(uiContext: UIContext | undefined, initial: DMPMap | undefined, onOutcome: LocationOutcome, onRelease: () => void,
    isViewer: boolean = false) {
    this.uiContext = uiContext
    this.initial = initial
    this.onOutcome = onOutcome
    this.onRelease = onRelease
    this.isViewer = isViewer
  }

  get map(): DMPNativeMapHandle {
    return this.handle!
  }

  get canLocate(): boolean {
    return !this.isViewer && this.handle?.locateForPicker !== undefined
  }

  get locationName(): string {
    return this.initial?.getString('name') ?? ''
  }

  get locationAddress(): string {
    return this.initial?.getString('address') ?? ''
  }

  get selectionLabel(): string {
    const selection = this.selection
    if (!selection) return ''
    return selection.getString('name') || selection.getString('address') ||
      `${selection.getNumber('latitude')!.toFixed(6)}, ${selection.getNumber('longitude')!.toFixed(6)}`
  }

  async open(): Promise<void> {
    try {
      const props = new DMPMap({ scale: 16 })
      if (this.initial) props.setAll(this.initial)
      this.handle = DMPMapProviders.create(new DMPMap({
        id: `dimina-location-picker-${++DMPChooseLocation.nextId}`,
        locationPicker: !this.isViewer,
        props: props.toJSON()
      }), {
        ready: () => this.mapReady(),
        event: (name, detail) => {
          if (!this.isViewer && (name === 'tap' || name === 'locationPickerPoi')) this.select(detail)
        },
        error: (message) => this.finish(undefined, message)
      })
      if (this.finished) {
        this.release()
        return
      }
      if (this.ready && this.initial) this.select(this.initial)

      if (!this.ready) {
        this.mapReadyTimeout = setTimeout(() => this.finish(undefined, 'map initialization timed out'), MAP_READY_TIMEOUT_MS)
      }
      // An embedded picker is rendered by DMPPageContainer. It must never
      // acquire the main window's modal surface or intercept sibling touches.
      if (!this.uiContext) {
        this.dialogOpened()
        return
      }
      const content = new ComponentContent(this.uiContext, wrapBuilder(locationPickerBuilder), this)
      this.content = content
      await this.uiContext.getPromptAction().openCustomDialog(content, {
        alignment: DialogAlignment.Center,
        autoCancel: false,
        isModal: true,
        onWillDismiss: (action: DismissDialogAction) => {
          if (action.reason === DismissReason.PRESS_BACK) this.cancel()
        },
        onDidAppear: () => this.dialogOpened(),
        onDidDisappear: () => {
          this.opened = false
          this.cancel()
          this.release()
        }
      })
      this.dialogOpened()
    } catch (error) {
      this.finish(undefined, (error as Error).message || 'could not open location picker')
      this.release()
    }
  }

  cancel(): void {
    this.finish(undefined, 'cancel')
  }

  cancelForTeardown(): void {
    this.ownerReleased = true
    this.cancel()
    if (this.closeAccepted) this.release()
  }

  confirm(): void {
    if (this.selection) this.finish(this.selection)
  }

  async locate(): Promise<void> {
    const handle = this.handle
    if (!handle?.locateForPicker || !this.ready || this.locating || this.finished) return
    const request = ++this.locateRequest
    this.locating = true
    this.locationFailed = false
    this.onChange?.()
    try {
      const coordinate = await handle.locateForPicker()
      if (request !== this.locateRequest || this.finished) return
      this.select(coordinate)
      await handle.invoke('moveToLocation', coordinate)
    } catch (_) {
      if (request === this.locateRequest && !this.finished) this.locationFailed = true
    } finally {
      if (!this.finished) {
        this.locating = false
        this.onChange?.()
      }
    }
  }

  private mapReady(): void {
    if (this.finished || this.ready) return
    clearTimeout(this.mapReadyTimeout)
    this.ready = true
    if (this.handle && this.initial) this.select(this.initial)
    this.onChange?.()
    this.reportViewerOpen()
  }

  private select(coordinate: DMPMap): void {
    const handle = this.handle
    if (!handle || !this.ready || this.finished || !hasLocationCoordinates(coordinate)) return
    this.locateRequest++
    this.locationFailed = false
    const latitude = coordinate.getNumber('latitude')!
    const longitude = coordinate.getNumber('longitude')!
    this.selection = new DMPMap({
      latitude,
      longitude,
      name: coordinate.getString('name') ?? '',
      address: coordinate.getString('address') ?? '',
      errMsg: 'chooseLocation:ok'
    })
    handle.invoke('addMarkers', new DMPMap({ markers: [{ id: 1, latitude, longitude }], clear: true }))
      .catch(() => {})
    this.onChange?.()
  }

  private finish(selection?: DMPMap, error?: string): void {
    if (this.finished) return
    this.finished = true
    this.result = selection
    this.error = error
    this.close()
  }

  private close(): void {
    if (!this.uiContext) {
      // A provider can fail synchronously during create(). In that case
      // open() releases the handle as soon as create() returns.
      if (this.opened) this.release()
      return
    }
    const content = this.content
    if (!content || !this.opened || this.closeRequested) return
    this.closeRequested = true
    try {
      this.uiContext.getPromptAction().closeCustomDialog(content)
        .then(() => {
          this.closeAccepted = true
          // Owner teardown can interrupt the animation and skip onDidDisappear.
          if (this.ownerReleased) this.release()
        })
        .catch(() => this.release())
    } catch (_) {
      this.release()
    }
  }

  private dialogOpened(): void {
    if (this.released) return
    this.opened = true
    if (this.finished) this.close()
    this.reportViewerOpen()
  }

  private reportViewerOpen(): void {
    if (this.isViewer && this.opened && this.ready && !this.finished) {
      this.reportOutcome(new DMPMap({ errMsg: 'openLocation:ok' }))
    }
  }

  private reportOutcome(result?: DMPMap, error?: string): void {
    if (this.outcomeReported) return
    this.outcomeReported = true
    this.onOutcome(result, error)
  }

  private release(): void {
    if (this.released) return
    this.released = true
    clearTimeout(this.mapReadyTimeout)
    const handle = this.handle
    const content = this.content
    this.handle = undefined
    this.content = undefined
    this.onChange = undefined
    try {
      handle?.destroy()
    } finally {
      try {
        content?.dispose()
      } finally {
        this.onRelease()
        this.reportOutcome(this.result, this.error)
      }
    }
  }
}

@Builder
function locationPickerBuilder(picker: DMPChooseLocation) {
  DMPChooseLocationContent({ picker: picker })
}

@Component
export struct DMPChooseLocationContent {
  @Require picker?: DMPChooseLocation
  embedded: boolean = false
  @State ready: boolean = false
  @State locating: boolean = false
  @State locationFailed: boolean = false
  @State selectionLabel: string = ''

  // ArkUI's component transform can discard a custom getter while leaving its
  // call sites intact. An ordinary method is retained in the generated ViewPU.
  private model(): DMPChooseLocation {
    return this.picker!
  }

  aboutToAppear(): void {
    this.model().onChange = () => this.refresh()
    this.refresh()
  }

  aboutToDisappear(): void {
    this.model().onChange = undefined
  }

  private refresh(): void {
    this.ready = this.model().ready
    this.locating = this.model().locating
    this.locationFailed = this.model().locationFailed
    this.selectionLabel = this.model().selectionLabel
  }

  @Builder
  mapSurface(builder: WrappedBuilder<[DMPMap]>, params: DMPMap) {
    builder.builder(params)
  }

  build() {
    Column({ space: this.embedded ? 6 : 12 }) {
      Text(this.model().isViewer ? this.model().locationName || $r('app.string.dmp_location_viewer_title') :
        $r('app.string.dmp_location_picker_title')).fontSize(20).fontWeight(FontWeight.Medium)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      Stack() {
        this.mapSurface(this.model().map.builder, this.model().map.builderParams)
        if (!this.ready) {
          LoadingProgress().width(36).height(36).hitTestBehavior(HitTestMode.None)
        }
      }.width('100%').layoutWeight(1).clip(true)
      if (this.model().isViewer) {
        if (this.model().locationAddress) {
          Text(this.model().locationAddress).width('100%').maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        Button($r('app.string.dmp_location_viewer_close')).onClick(() => this.model().cancel())
      } else {
        Text(this.selectionLabel || $r('app.string.dmp_location_picker_hint')).width('100%').maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.locationFailed) {
          Text($r('app.string.dmp_location_picker_location_failed')).width('100%').fontSize(14)
        }
        Flex({ justifyContent: FlexAlign.SpaceBetween, wrap: FlexWrap.Wrap }) {
          if (this.model().canLocate) {
            Button($r('app.string.dmp_location_picker_locate')).enabled(this.ready && !this.locating)
              .onClick(() => { this.model().locate() })
          }
          Button($r('app.string.dmp_dialog_button_cancel')).onClick(() => this.model().cancel())
          Button($r('app.string.dmp_dialog_button_confirm')).enabled(this.selectionLabel !== '')
            .onClick(() => this.model().confirm())
        }.width('100%')
      }
    }
    .width(this.embedded ? '100%' : '94%')
    .height(this.embedded ? '100%' : '80%')
    .padding(this.embedded ? 6 : 12)
    .borderRadius(this.embedded ? 0 : 16)
    .backgroundColor($r('sys.color.ohos_id_color_background'))
  }
}
