import CoreLocation
import Foundation

@MainActor final class DeviceLocationSession: NSObject, @preconcurrency CLLocationManagerDelegate {
    enum Event {
        case change
        case error
    }

    typealias Converter = (CLLocationCoordinate2D) throws -> CLLocationCoordinate2D

    private struct SingleRequest {
        let manager: CLLocationManager
        let timeoutNanoseconds: UInt64
        let accumulateBest: Bool
        let reducedAccuracy: Bool
        let completion: (Result<CLLocation, Error>) -> Void
        var timeout: Task<Void, Never>?
        var bestLocation: CLLocation?
    }

    private struct Stream {
        let manager: CLLocationManager
        var convert: Converter
        var waiting: [(Result<Void, Error>) -> Void]
        var requestedAuthorization = false
        var running = false
    }

    private var isVisible: Bool
    private let makeManager: () -> CLLocationManager
    private var requests: [ObjectIdentifier: SingleRequest] = [:]
    private var stream: Stream?
    private var listeners: [Event: [String: DMPBridgeCallback]] = [:]

    init(isVisible: Bool, makeManager: @escaping () -> CLLocationManager = CLLocationManager.init) {
        self.isVisible = isVisible
        self.makeManager = makeManager
    }

    func setVisible(_ visible: Bool) {
        guard isVisible != visible else { return }
        isVisible = visible
        if visible {
            if let manager = stream?.manager { reconcileStream(manager) }
        } else {
            let failure = DMPMapError("mini program is not in the foreground")
            for key in Array(requests.keys) {
                finishRequest(key, with: .failure(failure))
            }
            if let stream, stream.waiting.isEmpty {
                stream.manager.stopUpdatingLocation()
                self.stream?.running = false
            } else {
                finishStream(with: failure, notifyListeners: false)
            }
        }
    }

    func close() {
        setVisible(false)
        finishStream(with: DMPMapError("mini program was closed"), notifyListeners: false)
        listeners.removeAll()
    }

    func getLocation(
        highAccuracyNanoseconds: UInt64?, altitude: Bool, reducedAccuracy: Bool,
        completion: @escaping (Result<CLLocation, Error>) -> Void
    ) {
        if let error = availabilityError() {
            completion(.failure(error))
            return
        }
        let manager = makeManager()
        manager.desiredAccuracy = (altitude || highAccuracyNanoseconds != nil) ? kCLLocationAccuracyBest : kCLLocationAccuracyNearestTenMeters
        if reducedAccuracy, #available(iOS 14.0, *) {
            manager.desiredAccuracy = kCLLocationAccuracyReduced
        }
        let key = ObjectIdentifier(manager)
        requests[key] = SingleRequest(
            manager: manager, timeoutNanoseconds: highAccuracyNanoseconds ?? 15_000_000_000,
            accumulateBest: highAccuracyNanoseconds != nil, reducedAccuracy: reducedAccuracy, completion: completion
        )
        manager.delegate = self
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else {
            reconcileRequest(manager)
        }
    }

    func start(convert: @escaping Converter, completion: @escaping (Result<Void, Error>) -> Void) {
        if let error = availabilityError() {
            completion(.failure(error))
            return
        }
        if let manager = stream?.manager {
            stream?.convert = convert
            stream?.waiting.append(completion)
            reconcileStream(manager)
            return
        }
        let manager = makeManager()
        manager.desiredAccuracy = kCLLocationAccuracyBest
        stream = Stream(manager: manager, convert: convert, waiting: [completion])
        manager.delegate = self
        reconcileStream(manager)
    }

    func stop() {
        finishStream(with: DMPMapError("location updates were stopped"), notifyListeners: false)
    }

    func subscribe(_ event: Event, id: String, callback: @escaping DMPBridgeCallback) {
        listeners[event, default: [:]][id] = callback
    }

    func unsubscribe(_ event: Event, id: String?) {
        if let id, !id.isEmpty { listeners[event]?.removeValue(forKey: id) }
        else { listeners.removeValue(forKey: event) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager === stream?.manager { reconcileStream(manager) }
        else { reconcileRequest(manager) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard isVisible else { return }
        let valid = locations.filter {
            $0.horizontalAccuracy >= 0 && $0.horizontalAccuracy.isFinite &&
                $0.coordinate.latitude.isFinite && $0.coordinate.longitude.isFinite && CLLocationCoordinate2DIsValid($0.coordinate)
        }
        if let stream, stream.manager === manager, stream.running, let location = valid.last {
            do {
                let position = try stream.convert(location.coordinate)
                let result = DMPMap(Self.payload(location, coordinate: position))
                for callback in listeners[.change, default: [:]].values { callback(result, .success) }
            } catch {
                finishStream(with: error, notifyListeners: true)
            }
            return
        }
        let key = ObjectIdentifier(manager)
        guard let request = requests[key], request.timeout != nil, let latest = valid.last else { return }
        if request.reducedAccuracy && !hasReducedAccuracy(manager) {
            finishRequest(key, with: .failure(DMPMapError("reduced location accuracy is not authorized")))
            return
        }
        if request.accumulateBest {
            let candidates = (request.bestLocation.map { [$0] } ?? []) + valid
            requests[key]?.bestLocation = candidates.min { $0.horizontalAccuracy < $1.horizontalAccuracy }
        } else {
            finishRequest(key, with: .success(latest))
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let code = (error as? CLError)?.code
        if manager === stream?.manager {
            guard stream?.running == true, isVisible else { return }
            if code == .locationUnknown { notifyError(error) }
            else { finishStream(with: error, notifyListeners: true) }
        } else if code != .locationUnknown {
            finishRequest(ObjectIdentifier(manager), with: .failure(error))
        }
    }

    static func payload(_ location: CLLocation, coordinate: CLLocationCoordinate2D) -> [String: Double] {
        [
            "latitude": coordinate.latitude,
            "longitude": coordinate.longitude,
            "accuracy": location.horizontalAccuracy,
            "horizontalAccuracy": location.horizontalAccuracy,
            "verticalAccuracy": location.verticalAccuracy.isFinite ? max(0, location.verticalAccuracy) : 0,
            "altitude": location.verticalAccuracy >= 0 && location.altitude.isFinite ? location.altitude : 0,
            "speed": location.speed.isFinite ? location.speed : -1,
        ]
    }

    private func availabilityError() -> Error? {
        guard isVisible else { return DMPMapError("mini program is not in the foreground") }
        guard let usage = Bundle.main.object(forInfoDictionaryKey: "NSLocationWhenInUseUsageDescription") as? String,
              !usage.isEmpty else { return DMPMapError("NSLocationWhenInUseUsageDescription is required") }
        return nil
    }

    private func reconcileRequest(_ manager: CLLocationManager) {
        let key = ObjectIdentifier(manager)
        guard let request = requests[key], isVisible else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            if request.reducedAccuracy && !hasReducedAccuracy(manager) {
                finishRequest(key, with: .failure(DMPMapError("reduced location accuracy is not authorized")))
                return
            }
            guard request.timeout == nil else { return }
            let duration = request.timeoutNanoseconds
            requests[key]?.timeout = Task { [weak self] in
                try? await Task.sleep(nanoseconds: duration)
                guard !Task.isCancelled, let self else { return }
                if let best = self.requests[key]?.bestLocation {
                    self.finishRequest(key, with: .success(best))
                } else {
                    self.finishRequest(key, with: .failure(DMPMapError("location request timed out")))
                }
            }
            manager.startUpdatingLocation()
        case .notDetermined:
            break
        default:
            finishRequest(key, with: .failure(DMPMapError("location permission denied")))
        }
    }

    private func hasReducedAccuracy(_ manager: CLLocationManager) -> Bool {
        if #available(iOS 14.0, *) { return manager.accuracyAuthorization == .reducedAccuracy }
        return false
    }

    private func reconcileStream(_ manager: CLLocationManager) {
        guard let stream, stream.manager === manager, isVisible else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            self.stream?.running = true
            self.stream?.waiting.removeAll()
            if !stream.running { manager.startUpdatingLocation() }
            for completion in stream.waiting { completion(.success(())) }
        case .notDetermined:
            if !stream.requestedAuthorization {
                self.stream?.requestedAuthorization = true
                manager.requestWhenInUseAuthorization()
            }
        default:
            finishStream(with: DMPMapError("location permission denied"), notifyListeners: stream.waiting.isEmpty)
        }
    }

    private func finishRequest(_ key: ObjectIdentifier, with result: Result<CLLocation, Error>) {
        guard let request = requests.removeValue(forKey: key) else { return }
        request.timeout?.cancel()
        request.manager.delegate = nil
        request.manager.stopUpdatingLocation()
        request.completion(result)
    }

    private func finishStream(with error: Error, notifyListeners: Bool) {
        guard let stream else { return }
        self.stream = nil
        stream.manager.delegate = nil
        stream.manager.stopUpdatingLocation()
        for completion in stream.waiting { completion(.failure(error)) }
        if notifyListeners { notifyError(error) }
    }

    private func notifyError(_ error: Error) {
        let result = DMPMap([
            "errMsg": "onLocationChangeError:fail \(error.localizedDescription)",
            "errCode": (error as? CLError)?.code.rawValue ?? 2,
        ])
        for callback in listeners[.error, default: [:]].values { callback(result, .success) }
    }
}
