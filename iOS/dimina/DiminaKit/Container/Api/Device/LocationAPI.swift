import CoreFoundation
import CoreLocation
import UIKit

enum LocationAPI {
    private static let name = "chooseLocation"

    static func registerDefaultMethod() {
        DMPContainerApi.registerDefaultMethod(name: name, handler: chooseLocation) {
            DMPMapProviders.supportsLocationPicker
        }
        registerDeviceLocationMethods()
        DMPContainerApi.registerDefaultMethod(name: "openLocation", handler: openLocation) { DMPMapProviders.isConfigured }
    }

    private static let chooseLocation: DMPBridgeMethodHandler = { param, env, callback in
        let options = param.getMap().toDictionary()
        let initialCoordinate = DMPLocationSelection.coordinate(in: options)
        if initialCoordinate == nil, options["latitude"] != nil || options["longitude"] != nil {
            report(.failure(DMPMapError("invalid coordinates")), callback: callback)
            return DMPAsyncResult()
        }

        DispatchQueue.main.async {
            guard DMPMapProviders.supportsLocationPicker else {
                report(.failure(DMPMapError("map provider is not configured for location picking")), callback: callback)
                return
            }
            guard let presenter = activePresenter(owner: env) else {
                report(.failure(DMPMapError("no active page")), callback: callback)
                return
            }

            DMPLocationPickerController.present(from: presenter, owner: env, initialCoordinate: initialCoordinate) {
                report($0, callback: callback)
            }
        }
        return DMPAsyncResult()
    }

    @MainActor static func cancelPicker(owner: Int, page: Int? = nil) {
        if let navigator = DMPAppManager.sharedInstance().getApp(appIndex: owner)?.getNavigator(),
           navigator.isEmbedded, navigator.isActiveNavigationOwner(),
           let current = navigator.activePageController(),
           page == nil || page == current.getWebView().getWebViewId(),
           current.children.contains(where: { $0 is DMPEmbeddedLocationNavigationController }) {
            current.dismissEmbeddedPreview()
        }
        DMPLocationPickerController.cancel(owner: owner, page: page)
        LocationPreviewController.close(owner: owner, page: page)
        DMPMapAppLauncher.cancel(owner: owner, page: page)
    }

    @MainActor static var isPickerPresented: Bool { DMPLocationPickerController.isPresented }

    @MainActor static func owningApp(for owner: DMPBridgeEnv) -> DMPApp? {
        guard let container = owner.runtimeContainer,
              let app = DMPAppManager.sharedInstance().getApp(appIndex: owner.appIndex),
              app.acceptsLocationCalls(from: container) else { return nil }
        return app
    }

    @MainActor static func activePresenter(owner: DMPBridgeEnv) -> UIViewController? {
        guard let navigator = owningApp(for: owner)?.getNavigator(),
              navigator.isActiveNavigationOwner(),
              (navigator.navigationController as? DMPEmbeddedNavigationController)?.isPresentedInHost != false,
              owner.webViewId <= 0 || navigator.getTopPageRecord()?.webViewId == owner.webViewId,
              let presenter = navigator.isEmbedded ? navigator.activePageController() : navigator.navigationController?.topMostViewController(),
              presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed else { return nil }
        return presenter
    }

    private static func report(_ result: Result<DMPLocationSelection, Error>, callback: DMPBridgeCallback?) {
        switch result {
        case .success(let location):
            DMPContainerApi.invokeSuccess(callback: callback, param: DMPMap([
                "errMsg": "\(name):ok",
                "name": location.name,
                "address": location.address,
                "latitude": location.coordinate.latitude,
                "longitude": location.coordinate.longitude,
            ]))
        case .failure(let error):
            DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(name):fail \(error.localizedDescription)")
        }
    }
}

struct DMPLocationSelection {
    let coordinate: CLLocationCoordinate2D
    var name = ""
    var address = ""

    static func coordinate(in values: [String: Any]) -> CLLocationCoordinate2D? {
        guard let latitude = values["latitude"] as? NSNumber,
              let longitude = values["longitude"] as? NSNumber,
              CFGetTypeID(latitude) != CFBooleanGetTypeID(),
              CFGetTypeID(longitude) != CFBooleanGetTypeID(),
              latitude.doubleValue.isFinite,
              longitude.doubleValue.isFinite else { return nil }
        let coordinate = CLLocationCoordinate2D(latitude: latitude.doubleValue, longitude: longitude.doubleValue)
        return CLLocationCoordinate2DIsValid(coordinate) ? coordinate : nil
    }
}

/// Each embedded page owns its location UI. Only standalone presentations
/// use the SDK-wide slot for a full-screen map.
@MainActor final class DMPEmbeddedLocationNavigationController: UINavigationController {}

@MainActor private final class DMPLocationPickerController: UIViewController {
    private static weak var active: DMPLocationPickerController?
    static var isPresented: Bool { active != nil }

    private let owner: DMPBridgeEnv
    private let initialCoordinate: CLLocationCoordinate2D?
    private var completion: ((Result<DMPLocationSelection, Error>) -> Void)?
    private var map: (any DMPMapInstance)?
    private var mapReady = false
    private var appliedOptions = false
    private var moving = false
    private var selectionRevision = 0
    private var startupTimeout: Task<Void, Never>?
    private var selection: DMPLocationSelection?
    private let mapView = UIView()
    private let details = UILabel()
    private let locateButton = UIButton(type: .system)

    private init(owner: DMPBridgeEnv, initialCoordinate: CLLocationCoordinate2D?, completion: @escaping (Result<DMPLocationSelection, Error>) -> Void) {
        self.owner = owner
        self.initialCoordinate = initialCoordinate
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    static func present(from presenter: UIViewController, owner: DMPBridgeEnv, initialCoordinate: CLLocationCoordinate2D?, completion: @escaping (Result<DMPLocationSelection, Error>) -> Void) {
        if let page = presenter as? DMPPageController, page.navigationController is DMPEmbeddedNavigationController {
            let picker = DMPLocationPickerController(owner: owner, initialCoordinate: initialCoordinate, completion: completion)
            if !page.presentEmbeddedPreview(DMPEmbeddedLocationNavigationController(rootViewController: picker)) {
                completion(.failure(DMPMapError("picker is busy")))
            }
            return
        }
        guard active == nil, !LocationPreviewController.isPresented, presenter.presentedViewController == nil else {
            completion(.failure(DMPMapError("picker is busy")))
            return
        }
        let picker = DMPLocationPickerController(owner: owner, initialCoordinate: initialCoordinate, completion: completion)
        let navigation = UINavigationController(rootViewController: picker)
        navigation.modalPresentationStyle = .fullScreen
        active = picker
        presenter.present(navigation, animated: true)
    }

    static func cancel(owner: Int, page: Int?) {
        guard let active, active.owner.appIndex == owner, page == nil || active.owner.webViewId == page else { return }
        active.finish(.failure(DMPMapError("cancel")), animated: false)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString("选择位置", comment: "Location picker title")
        view.backgroundColor = .systemBackground
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(confirm))
        navigationItem.rightBarButtonItem?.isEnabled = false

        let pin = UIImageView(image: UIImage(systemName: "mappin"))
        pin.tintColor = .systemRed
        pin.contentMode = .scaleAspectFit
        pin.translatesAutoresizingMaskIntoConstraints = false
        mapView.addSubview(pin)
        view.addSubview(mapView)
        mapView.translatesAutoresizingMaskIntoConstraints = false
        mapView.clipsToBounds = true

        details.font = .preferredFont(forTextStyle: .footnote)
        details.adjustsFontForContentSizeCategory = true
        details.numberOfLines = 0
        details.textColor = .secondaryLabel
        details.text = NSLocalizedString("移动地图或选择地图上的地点", comment: "Location picker instructions")
        locateButton.setTitle(NSLocalizedString("当前位置", comment: "Location picker locate button"), for: .normal)
        locateButton.titleLabel?.font = .preferredFont(forTextStyle: .body)
        locateButton.titleLabel?.adjustsFontForContentSizeCategory = true
        locateButton.addTarget(self, action: #selector(locate), for: .touchUpInside)
        locateButton.isEnabled = false

        let footer = UIStackView(arrangedSubviews: [details, locateButton])
        footer.axis = .vertical
        footer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(footer)
        let safeArea = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            mapView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            mapView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            mapView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            mapView.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -8),
            pin.centerXAnchor.constraint(equalTo: mapView.centerXAnchor),
            pin.bottomAnchor.constraint(equalTo: mapView.centerYAnchor),
            pin.widthAnchor.constraint(equalToConstant: 28),
            pin.heightAnchor.constraint(equalTo: pin.widthAnchor),
            footer.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor, constant: 16),
            footer.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor, constant: -16),
            footer.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor),
            locateButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard map == nil, completion != nil else { return }
        startupTimeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            guard !Task.isCancelled else { return }
            self?.finish(.failure(DMPMapError("map initialization timed out")))
        }
        do {
            let instance = try DMPMapProviders.createLocationPicker(events: DMPMapEvents(
                ready: { [weak self] in self?.didLoadMap() },
                event: { [weak self] name, details in self?.handleMapEvent(name, details: details) },
                error: { [weak self] message in
                    guard let self, !self.mapReady else { return }
                    self.finish(.failure(DMPMapError(message)))
                }
            ))
            guard completion != nil else { instance.destroy(); return }
            map = instance
            let nativeView = instance.view
            nativeView.frame = mapView.bounds
            nativeView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            mapView.insertSubview(nativeView, at: 0)

            var options: [String: Any] = ["locationPicker": true]
            if let initialCoordinate {
                options["latitude"] = initialCoordinate.latitude
                options["longitude"] = initialCoordinate.longitude
                options["scale"] = 16
            }
            try instance.update(options)
            appliedOptions = true
            if mapReady { selectInitialCenter() }
        } catch {
            finish(.failure(error))
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || navigationController?.isBeingDismissed == true || navigationController?.presentingViewController == nil {
            finish(.failure(DMPMapError("cancel")), dismissPicker: false)
        }
    }

    private func didLoadMap() {
        guard !mapReady, completion != nil else { return }
        mapReady = true
        startupTimeout?.cancel()
        startupTimeout = nil
        if appliedOptions { selectInitialCenter() }
    }

    private func selectInitialCenter() {
        locateButton.isEnabled = true
        readCenter()
    }

    private func readCenter() {
        let revision = requestSelection()
        map?.invoke("getCenterLocation", args: [:]) { [weak self] result in
            guard let self, self.completion != nil, revision == self.selectionRevision else { return }
            guard case .success(let values) = result, let coordinate = DMPLocationSelection.coordinate(in: values) else {
                self.finish(.failure(DMPMapError("cannot read map center")))
                return
            }
            self.select(DMPLocationSelection(coordinate: coordinate))
        }
    }

    private func handleMapEvent(_ name: String, details: [String: Any]) {
        guard mapReady, appliedOptions, completion != nil else { return }
        if name == "regionchange" {
            let wasUserAction = details["causedBy"] as? String == "drag"
            switch details["type"] as? String {
            case "begin" where wasUserAction:
                moving = true
                requestSelection()
            case "end" where moving || wasUserAction:
                moving = false
                if let values = details["centerLocation"] as? [String: Any],
                   let coordinate = DMPLocationSelection.coordinate(in: values) {
                    requestSelection()
                    select(DMPLocationSelection(coordinate: coordinate))
                } else {
                    readCenter()
                }
            default: break
            }
        } else if name == "locationPickerPOI", !moving, let coordinate = DMPLocationSelection.coordinate(in: details) {
            moveTo(DMPLocationSelection(
                coordinate: coordinate,
                name: details["name"] as? String ?? "",
                address: details["address"] as? String ?? ""
            ))
        }
    }

    @discardableResult private func requestSelection() -> Int {
        selectionRevision += 1
        navigationItem.rightBarButtonItem?.isEnabled = false
        return selectionRevision
    }

    private func moveTo(_ location: DMPLocationSelection, scale: Double? = nil) {
        let revision = requestSelection()
        var target = [
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
        ]
        target["scale"] = scale
        map?.invoke("moveToLocation", args: target) { [weak self] result in
            guard let self, self.completion != nil, revision == self.selectionRevision else { return }
            if case .success = result { self.select(location) }
            else { self.readCenter() }
        }
    }

    private func select(_ location: DMPLocationSelection) {
        selection = location
        navigationItem.rightBarButtonItem?.isEnabled = true
        let description = [location.name, location.address].filter { !$0.isEmpty }
        details.text = description.isEmpty
            ? String(format: "%.6f, %.6f", location.coordinate.latitude, location.coordinate.longitude)
            : description.joined(separator: "\n")
    }

    @objc private func locate() {
        locateButton.isEnabled = false
        let revision = selectionRevision
        map?.invoke("getPickerCurrentLocation", args: [:]) { [weak self] result in
            guard let self, self.completion != nil else { return }
            self.locateButton.isEnabled = true
            guard revision == self.selectionRevision, !self.moving else { return }
            if case .success(let values) = result, let coordinate = DMPLocationSelection.coordinate(in: values) {
                self.moveTo(DMPLocationSelection(coordinate: coordinate), scale: 16)
            } else {
                self.details.text = NSLocalizedString("无法获取当前位置，请在地图上选择", comment: "Location unavailable in picker")
            }
        }
    }

    @objc private func confirm() {
        guard let selection, !moving else { return }
        finish(.success(selection))
    }

    @objc private func cancel() {
        finish(.failure(DMPMapError("cancel")))
    }

    private func finish(_ result: Result<DMPLocationSelection, Error>, dismissPicker: Bool = true, animated: Bool = true) {
        guard let completion else { return }
        self.completion = nil
        startupTimeout?.cancel()
        startupTimeout = nil
        let finalize = {
            self.map?.destroy()
            self.map = nil
            if Self.active === self { Self.active = nil }
            completion(result)
        }
        if dismissPicker, let page = navigationController?.parent as? DMPPageController {
            page.dismissEmbeddedPreview()
            finalize()
        } else if let navigationController, dismissPicker, navigationController.presentingViewController != nil, !navigationController.isBeingDismissed {
            navigationController.dismiss(animated: animated, completion: finalize)
        } else {
            finalize()
        }
    }
}
