import CoreLocation
import MapKit
import UIKit

struct DMPMapAppRequest {
    enum Application: String {
        case amap, baidu, tencent, google, apple, petal
    }

    struct Route {
        enum Target {
            case appURL(URL)
            case appleMaps(CLLocationCoordinate2D)
        }

        let application: Application
        let title: String
        let target: Target
    }

    let destination: String
    let coordinate: CLLocationCoordinate2D
    let preferredApplication: Application?
    let poiIDs: [String: String]

    init(_ args: [String: Any]) throws {
        guard let destination = (args["destination"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !destination.isEmpty else {
            throw DMPMapError("destination is required")
        }
        guard let coordinate = DMPLocationSelection.coordinate(in: args) else {
            throw DMPMapError("invalid latitude or longitude")
        }
        let preferredApplication: Application?
        if let preferred = args["preferApplication"] {
            guard let name = preferred as? String, let application = Application(rawValue: name) else {
                throw DMPMapError("invalid preferApplication")
            }
            preferredApplication = application
        } else {
            preferredApplication = nil
        }
        let poiIDs: [String: String]
        if let identifiers = args["poiId"] {
            guard let values = identifiers as? [String: String] else {
                throw DMPMapError("invalid poiId")
            }
            poiIDs = values
        } else {
            poiIDs = [:]
        }
        self.destination = destination
        self.coordinate = coordinate
        self.preferredApplication = preferredApplication
        self.poiIDs = poiIDs
    }

    func routes(sourceName: String, bundleIdentifier: String, appleCoordinate: CLLocationCoordinate2D? = nil) -> [Route] {
        var routes = [amapRoute(sourceName: sourceName), baiduRoute(bundleIdentifier: bundleIdentifier)].compactMap { $0 }
        if let appleCoordinate {
            routes.append(Route(application: .apple, title: NSLocalizedString("Apple Maps", comment: "External navigation application name"),
                                target: .appleMaps(appleCoordinate)))
        }
        if let index = routes.firstIndex(where: { $0.application == preferredApplication }), index != 0 {
            let preferred = routes.remove(at: index)
            routes.insert(preferred, at: 0)
        }
        return routes
    }

    func wgs84Coordinate(convert: (CLLocationCoordinate2D) throws -> CLLocationCoordinate2D) -> CLLocationCoordinate2D? {
        let destinationLocation = CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude)
        var candidate = coordinate
        // The provider supplies only the forward transform. Apply the measured
        // residual until forwarding the candidate reproduces the requested point.
        for _ in 0..<8 {
            guard candidate.latitude.isFinite, candidate.longitude.isFinite, CLLocationCoordinate2DIsValid(candidate),
                  let forwarded = try? convert(candidate), forwarded.latitude.isFinite, forwarded.longitude.isFinite,
                  CLLocationCoordinate2DIsValid(forwarded) else { return nil }
            let projected = CLLocation(latitude: forwarded.latitude, longitude: forwarded.longitude)
            if projected.distance(from: destinationLocation) <= 0.1 { return candidate }
            candidate.latitude += coordinate.latitude - forwarded.latitude
            candidate.longitude += coordinate.longitude - forwarded.longitude
        }
        return nil
    }

    private func amapRoute(sourceName: String) -> Route? {
        var query = [
            URLQueryItem(name: "sourceApplication", value: sourceName),
            URLQueryItem(name: "dlat", value: String(coordinate.latitude)),
            URLQueryItem(name: "dlon", value: String(coordinate.longitude)),
            URLQueryItem(name: "dname", value: destination),
            URLQueryItem(name: "dev", value: "0"),
            URLQueryItem(name: "t", value: "0"),
        ]
        if let poiID = poiID(for: .amap) { query.append(URLQueryItem(name: "did", value: poiID)) }
        let url = makeURL(scheme: "iosamap", host: "path", query: query)
        return url.map {
            Route(application: .amap, title: NSLocalizedString("AMap", comment: "External navigation application name"), target: .appURL($0))
        }
    }

    private func baiduRoute(bundleIdentifier: String) -> Route? {
        let point = "\(coordinate.latitude),\(coordinate.longitude)"
        // A pipe is the vendor's separator within the destination value.
        let routeDestination = destination.contains("|") ? point : "name:\(destination)|latlng:\(point)"
        var query = [
            URLQueryItem(name: "origin", value: "我的位置"),
            URLQueryItem(name: "destination", value: routeDestination),
            URLQueryItem(name: "coord_type", value: "gcj02"),
            URLQueryItem(name: "mode", value: "driving"),
            URLQueryItem(name: "src", value: "ios.\(bundleIdentifier)"),
        ]
        if let poiID = poiID(for: .baidu) { query.append(URLQueryItem(name: "destination_uid", value: poiID)) }
        let url = makeURL(scheme: "baidumap", host: "map", path: "/direction", query: query)
        return url.map {
            Route(application: .baidu, title: NSLocalizedString("Baidu Maps", comment: "External navigation application name"), target: .appURL($0))
        }
    }

    private func poiID(for application: Application) -> String? {
        guard let value = poiIDs[application.rawValue]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else { return nil }
        return value
    }

    private func makeURL(scheme: String, host: String, path: String = "", query: [URLQueryItem]) -> URL? {
        var url = URLComponents()
        url.scheme = scheme
        url.host = host
        url.path = path
        url.queryItems = query
        // Some map applications also interpret their query as form-encoded.
        url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return url.url
    }
}

@MainActor final class DMPMapAppLauncher: NSObject, UIPopoverPresentationControllerDelegate {
    private static var active: DMPMapAppLauncher?

    private let owner: DMPBridgeEnv
    private let mapID: String
    private weak var sourceView: UIView?
    private var sheet: UIAlertController?
    private var isLaunching = false
    private var completion: ((Result<[String: Any], Error>) -> Void)?

    private init(owner: DMPBridgeEnv, mapID: String, sourceView: UIView,
                 completion: @escaping (Result<[String: Any], Error>) -> Void) {
        self.owner = owner
        self.mapID = mapID
        self.sourceView = sourceView
        self.completion = completion
    }

    static func open(_ args: [String: Any], owner: DMPBridgeEnv, mapID: String, mapView: UIView,
                     completion: @escaping (Result<[String: Any], Error>) -> Void) {
        do {
            let request = try DMPMapAppRequest(args)
            guard active == nil else { throw DMPMapError("map app navigation already pending") }
            guard let presenter = LocationAPI.activePresenter(owner: owner), !(presenter is UIAlertController),
                  let sourceView = presenter.viewIfLoaded, presenter.presentedViewController == nil,
                  !presenter.isBeingPresented, hasActiveWindow(sourceView), mapView.isDescendant(of: sourceView) else {
                throw DMPMapError("no active page to present map app navigation")
            }

            let bundle = Bundle.main
            let bundleID = bundle.bundleIdentifier ?? "dimina"
            let sourceName = (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? bundleID
            let allowed = Set(bundle.object(forInfoDictionaryKey: "LSApplicationQueriesSchemes") as? [String] ?? [])
            let appleCoordinate = DMPMapProviders.locationCoordinateConverter().flatMap { converter in
                request.wgs84Coordinate(convert: converter.coordinateInGCJ02(fromWGS84:))
            }
            let routes = request.routes(sourceName: sourceName, bundleIdentifier: bundleID, appleCoordinate: appleCoordinate)
            let installed = routes.filter { route in
                switch route.target {
                case .appURL(let url):
                    return url.scheme.map(allowed.contains) == true && UIApplication.shared.canOpenURL(url)
                case .appleMaps:
                    return true
                }
            }
            guard let first = installed.first else {
                if request.preferredApplication == .apple && appleCoordinate == nil {
                    throw DMPMapError("Apple Maps needs a configured GCJ-02 coordinate converter")
                }
                if allowed.isDisjoint(with: ["iosamap", "baidumap"]) {
                    throw DMPMapError("host LSApplicationQueriesSchemes must include iosamap or baidumap")
                }
                throw DMPMapError("no supported map app is installed")
            }

            let launcher = DMPMapAppLauncher(owner: owner, mapID: mapID, sourceView: sourceView, completion: completion)
            active = launcher
            if installed.count == 1 || first.application == request.preferredApplication {
                launcher.launch(first.target, destination: request.destination)
            } else {
                launcher.present(installed, destination: request.destination, from: presenter, sourceView: sourceView)
            }
        } catch {
            completion(.failure(error))
        }
    }

    static func cancel(owner: Int, page: Int? = nil, mapID: String? = nil) {
        guard let active, active.owner.appIndex == owner,
              page == nil || active.owner.webViewId == page,
              mapID == nil || active.mapID == mapID else { return }
        active.cancelSelection(dismiss: true)
    }

    private func present(_ routes: [DMPMapAppRequest.Route], destination: String, from presenter: UIViewController, sourceView: UIView) {
        let sheet = UIAlertController(
            title: NSLocalizedString("Open in a map app", comment: "External navigation app chooser title"),
            message: destination,
            preferredStyle: .actionSheet
        )
        self.sheet = sheet
        for route in routes {
            sheet.addAction(UIAlertAction(title: route.title, style: .default) { [weak self] _ in
                self?.launch(route.target, destination: destination)
            })
        }
        sheet.addAction(UIAlertAction(title: NSLocalizedString("Cancel", comment: "Cancel external navigation"), style: .cancel) { [weak self] _ in
            self?.cancelSelection()
        })
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = sourceView
            popover.sourceRect = CGRect(x: sourceView.bounds.midX, y: sourceView.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
            popover.delegate = self
        }
        sheet.presentationController?.delegate = self
        presenter.present(sheet, animated: true)
    }

    private func launch(_ target: DMPMapAppRequest.Route.Target, destination: String) {
        guard completion != nil, !isLaunching else { return }
        isLaunching = true
        sheet = nil
        guard let navigator = DMPAppManager.sharedInstance().getApp(appIndex: owner.appIndex)?.getNavigator(),
              navigator.isActiveNavigationOwner(),
              navigator.getTopPageRecord()?.webViewId == owner.webViewId,
              let sourceView, Self.hasActiveWindow(sourceView) else {
            finish(.failure(DMPMapError("cancel")))
            return
        }
        switch target {
        case .appURL(let url):
            UIApplication.shared.open(url, options: [:]) { [weak self] opened in self?.finishLaunch(opened) }
        case .appleMaps(let coordinate):
            let item: MKMapItem
            #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                item = MKMapItem(location: CLLocation(latitude: coordinate.latitude, longitude: coordinate.longitude), address: nil)
            } else {
                item = MKMapItem(placemark: MKPlacemark(coordinate: coordinate))
            }
            #else
            item = MKMapItem(placemark: MKPlacemark(coordinate: coordinate))
            #endif
            item.name = destination
            item.openInMaps(
                launchOptions: [MKLaunchOptionsDirectionsModeKey: MKLaunchOptionsDirectionsModeDriving],
                from: sourceView.window?.windowScene
            ) { [weak self] opened in
                Task { @MainActor [weak self] in self?.finishLaunch(opened) }
            }
        }
    }

    private func finishLaunch(_ opened: Bool) {
        finish(opened ? .success([:]) : .failure(DMPMapError("could not open map app")))
    }

    private static func hasActiveWindow(_ view: UIView) -> Bool {
        guard let window = view.window else { return false }
        if let scene = window.windowScene { return scene.activationState == .foregroundActive }
        return UIApplication.shared.applicationState == .active
    }

    private func cancelSelection(dismiss: Bool = false) {
        guard let sheet else { return }
        self.sheet = nil
        if dismiss && !sheet.isBeingDismissed { sheet.dismiss(animated: true) }
        finish(.failure(DMPMapError("cancel")))
    }

    private func finish(_ result: Result<[String: Any], Error>) {
        guard let completion else { return }
        self.completion = nil
        if Self.active === self { Self.active = nil }
        completion(result)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        cancelSelection()
    }

    func popoverPresentationControllerDidDismissPopover(_ popoverPresentationController: UIPopoverPresentationController) {
        cancelSelection()
    }
}
