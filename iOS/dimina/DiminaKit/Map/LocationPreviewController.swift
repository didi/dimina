import CoreFoundation
import CoreLocation
import UIKit

extension LocationAPI {
    static let openLocation: DMPBridgeMethodHandler = { param, owner, callback in
        let name = "openLocation"
        do {
            let location = try LocationPreviewController.Location(param.getMap().toDictionary())
            DispatchQueue.main.async {
                guard DMPMapProviders.isConfigured else {
                    failure(name, callback: callback, error: DMPMapError("map provider is not configured"))
                    return
                }
                guard let presenter = activePresenter(owner: owner) else {
                    failure(name, callback: callback, error: DMPMapError("no active page"))
                    return
                }
                LocationPreviewController.present(from: presenter, owner: owner, location: location) { result in
                    switch result {
                    case .success: success(name, callback: callback)
                    case .failure(let error): failure(name, callback: callback, error: error)
                    }
                }
            }
        } catch {
            failure(name, callback: callback, error: error)
        }
        return DMPAsyncResult()
    }
}

@MainActor final class LocationPreviewController: UIViewController {
    struct Location {
        let coordinate: CLLocationCoordinate2D
        let name: String
        let address: String
        let scale: Double

        nonisolated init(_ options: [String: Any]) throws {
            guard let coordinate = DMPLocationSelection.coordinate(in: options) else { throw DMPMapError("invalid coordinates") }
            self.coordinate = coordinate
            name = options["name"] as? String ?? ""
            address = options["address"] as? String ?? ""
            if let value = options["scale"] {
                guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                      (5 ... 18).contains(number.doubleValue) else { throw DMPMapError("scale must be between 5 and 18") }
                scale = number.doubleValue
            } else {
                scale = 18
            }
        }
    }

    private static weak var active: LocationPreviewController?
    static var isPresented: Bool { active != nil }

    private let owner: DMPBridgeEnv
    private let location: Location
    private let mapView = UIView()
    private var map: (any DMPMapInstance)?
    private var completion: ((Result<Void, Error>) -> Void)?
    private var timeout: Task<Void, Never>?
    private var ready = false
    private var configured = false
    private var closed = false

    private init(owner: DMPBridgeEnv, location: Location, completion: @escaping (Result<Void, Error>) -> Void) {
        self.owner = owner
        self.location = location
        self.completion = completion
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    static func present(from presenter: UIViewController, owner: DMPBridgeEnv, location: Location,
                        completion: @escaping (Result<Void, Error>) -> Void) {
        if let page = presenter as? DMPPageController, page.navigationController is DMPEmbeddedNavigationController {
            let preview = LocationPreviewController(owner: owner, location: location, completion: completion)
            if !page.presentEmbeddedPreview(DMPEmbeddedLocationNavigationController(rootViewController: preview)) {
                completion(.failure(DMPMapError("location view is busy")))
            }
            return
        }
        guard active == nil, !LocationAPI.isPickerPresented, presenter.presentedViewController == nil else {
            completion(.failure(DMPMapError("location view is busy")))
            return
        }
        let preview = LocationPreviewController(owner: owner, location: location, completion: completion)
        let navigation = UINavigationController(rootViewController: preview)
        navigation.modalPresentationStyle = .fullScreen
        active = preview
        presenter.present(navigation, animated: true)
    }

    static func close(owner: Int, page: Int?) {
        guard let active, active.owner.appIndex == owner, page == nil || active.owner.webViewId == page else { return }
        active.close()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = location.name.isEmpty ? NSLocalizedString("Location", comment: "Location preview title") : location.name
        view.backgroundColor = .systemBackground
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: self, action: #selector(closeButtonTapped))

        var views: [UIView] = [mapView]
        if !location.address.isEmpty {
            let address = UILabel()
            address.font = .preferredFont(forTextStyle: .body)
            address.adjustsFontForContentSizeCategory = true
            address.text = location.address
            address.numberOfLines = 3
            views.append(address)
        }
        let stack = UIStackView(arrangedSubviews: views)
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard map == nil, !closed else { return }
        do {
            let instance = try DMPMapProviders.create(events: DMPMapEvents(
                ready: { [weak self] in
                    self?.ready = true
                    self?.completeIfReady()
                }, event: { _, _ in }, error: { [weak self] message in
                    guard let self, self.completion != nil else { return }
                    self.finish(.failure(DMPMapError(message)))
                    self.close()
                }
            ))
            guard !closed else { instance.destroy(); return }
            map = instance
            let surface = instance.view
            surface.frame = mapView.bounds
            surface.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            mapView.addSubview(surface)
            let marker: [String: Any] = [
                "id": 1, "latitude": location.coordinate.latitude,
                "longitude": location.coordinate.longitude, "title": location.name,
            ]
            try instance.update([
                "latitude": location.coordinate.latitude, "longitude": location.coordinate.longitude,
                "scale": location.scale, "markers": [marker],
            ])
            configured = true
            if !ready {
                timeout = Task { [weak self] in
                    try? await Task.sleep(nanoseconds: 15_000_000_000)
                    guard !Task.isCancelled, let self, !self.ready else { return }
                    self.finish(.failure(DMPMapError("map initialization timed out")))
                    self.close()
                }
            }
            completeIfReady()
        } catch {
            finish(.failure(error))
            close()
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || navigationController?.isBeingDismissed == true || navigationController?.presentingViewController == nil {
            close(dismiss: false)
        }
    }

    private func completeIfReady() {
        if ready && configured && !closed { finish(.success(())) }
    }

    private func finish(_ result: Result<Void, Error>) {
        timeout?.cancel()
        timeout = nil
        let callback = completion
        completion = nil
        callback?(result)
    }

    @objc private func closeButtonTapped() { close() }

    private func close(dismiss: Bool = true) {
        guard !closed else { return }
        closed = true
        map?.destroy()
        map = nil
        finish(.failure(DMPMapError("cancel")))
        if dismiss, let page = navigationController?.parent as? DMPPageController {
            page.dismissEmbeddedPreview()
        } else if dismiss, let navigationController, navigationController.presentingViewController != nil, !navigationController.isBeingDismissed {
            navigationController.dismiss(animated: true) {
                if Self.active === self { Self.active = nil }
            }
        } else if Self.active === self {
            Self.active = nil
        }
    }
}
