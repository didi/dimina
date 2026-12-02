import CoreFoundation
import CoreLocation
import Foundation

extension LocationAPI {
    static func registerDeviceLocationMethods() {
        let methods: [String: DMPBridgeMethodHandler] = [
            "getLocation": getLocation(reducedAccuracy: false),
            "startLocationUpdate": startLocationUpdate,
            "stopLocationUpdate": stopLocationUpdate,
            "onLocationChange": subscribe(.change, name: "onLocationChange"),
            "offLocationChange": unsubscribe(.change),
            "onLocationChangeError": subscribe(.error, name: "onLocationChangeError"),
            "offLocationChangeError": unsubscribe(.error),
        ]
        for (name, handler) in methods {
            DMPContainerApi.registerDefaultMethod(name: name, handler: handler) { true }
        }
        if #available(iOS 14.0, *) {
            DMPContainerApi.registerDefaultMethod(name: "getFuzzyLocation", handler: getLocation(reducedAccuracy: true)) { true }
        }
    }

    private static func getLocation(reducedAccuracy: Bool) -> DMPBridgeMethodHandler {
        let name = reducedAccuracy ? "getFuzzyLocation" : "getLocation"
        return { param, owner, callback in
            let options = param.getMap().toDictionary()
            DispatchQueue.main.async {
                do {
                    let convert = try converter(for: options["type"], provider: DMPMapProviders.locationCoordinateConverter())
                    guard let session = session(for: owner) else { throw DMPMapError("mini program is not available") }
                    let altitude = !reducedAccuracy && (options["altitude"] as? Bool == true)
                    session.getLocation(highAccuracyNanoseconds: reducedAccuracy ? nil : highAccuracyNanoseconds(options),
                                        altitude: altitude, reducedAccuracy: reducedAccuracy) { result in
                        do {
                            let location = try result.get()
                            let coordinate = try convert(location.coordinate)
                            var payload: [String: Any] = ["latitude": coordinate.latitude, "longitude": coordinate.longitude]
                            if !reducedAccuracy {
                                payload = DeviceLocationSession.payload(location, coordinate: coordinate)
                                if !altitude { payload.removeValue(forKey: "altitude") }
                            }
                            success(name, callback: callback, payload: payload)
                        } catch {
                            failure(name, callback: callback, error: error)
                        }
                    }
                } catch {
                    failure(name, callback: callback, error: error)
                }
            }
            return DMPAsyncResult()
        }
    }

    private static let startLocationUpdate: DMPBridgeMethodHandler = { param, owner, callback in
        let type = param.getMap().get("type")
        DispatchQueue.main.async {
            let name = "startLocationUpdate"
            do {
                let convert = try converter(for: type, provider: DMPMapProviders.locationCoordinateConverter(),
                                            preferMapCoordinates: true)
                guard let session = session(for: owner) else { throw DMPMapError("mini program is not available") }
                session.start(convert: convert) { result in
                    switch result {
                    case .success: success(name, callback: callback)
                    case .failure(let error): failure(name, callback: callback, error: error)
                    }
                }
            } catch {
                failure(name, callback: callback, error: error)
            }
        }
        return DMPAsyncResult()
    }

    private static let stopLocationUpdate: DMPBridgeMethodHandler = { _, owner, callback in
        DispatchQueue.main.async {
            guard let app = owningApp(for: owner) else {
                failure("stopLocationUpdate", callback: callback, error: DMPMapError("mini program is not available"))
                return
            }
            app.locationSession(create: false)?.stop()
            success("stopLocationUpdate", callback: callback)
        }
        return DMPAsyncResult()
    }

    private static func subscribe(_ event: DeviceLocationSession.Event, name: String) -> DMPBridgeMethodHandler {
        { param, owner, callback in
            let data = param.getMap()
            guard let callback, let id = data.getString(key: "callbackId") ?? data.getString(key: "success"), !id.isEmpty else {
                failure(name, callback: callback, error: DMPMapError("missing callback ID"))
                return DMPNoneResult()
            }
            DispatchQueue.main.async {
                guard let session = session(for: owner) else {
                    failure(name, callback: callback, error: DMPMapError("mini program is not available"))
                    return
                }
                session.subscribe(event, id: id, callback: callback)
            }
            return DMPNoneResult()
        }
    }

    private static func unsubscribe(_ event: DeviceLocationSession.Event) -> DMPBridgeMethodHandler {
        { param, owner, _ in
            let id = param.getMap().getString(key: "callbackId")
            DispatchQueue.main.async { session(for: owner, create: false)?.unsubscribe(event, id: id) }
            return DMPNoneResult()
        }
    }

    @MainActor private static func session(for owner: DMPBridgeEnv, create: Bool = true) -> DeviceLocationSession? {
        owningApp(for: owner)?.locationSession(create: create)
    }

    @MainActor static func converter(
        for value: Any?, provider: (any DMPMapCoordinateConverter)?, preferMapCoordinates: Bool = false
    ) throws -> DeviceLocationSession.Converter {
        let defaultType = preferMapCoordinates && provider != nil ? "gcj02" : "wgs84"
        switch (value ?? defaultType) as? String {
        case "wgs84": return { $0 }
        case "gcj02":
            guard let provider else {
                throw DMPMapError("map provider does not support GCJ-02 conversion")
            }
            return { coordinate in
                let converted = try provider.coordinateInGCJ02(fromWGS84: coordinate)
                guard converted.latitude.isFinite, converted.longitude.isFinite, CLLocationCoordinate2DIsValid(converted) else {
                    throw DMPMapError("map provider returned invalid GCJ-02 coordinates")
                }
                return converted
            }
        default:
            throw DMPMapError("invalid coordinate system")
        }
    }

    private static func highAccuracyNanoseconds(_ options: [String: Any]) -> UInt64? {
        guard options["isHighAccuracy"] as? Bool == true else { return nil }
        guard let expiration = options["highAccuracyExpireTime"] as? NSNumber,
              CFGetTypeID(expiration) != CFBooleanGetTypeID() else { return 3_000_000_000 }
        let milliseconds = expiration.doubleValue
        guard milliseconds.isFinite, milliseconds >= 3_000,
              milliseconds < Double(UInt64.max / 1_000_000) else { return 3_000_000_000 }
        return UInt64(milliseconds * 1_000_000)
    }

    static func success(_ name: String, callback: DMPBridgeCallback?, payload: [String: Any] = [:]) {
        var result = payload
        result["errMsg"] = "\(name):ok"
        DMPContainerApi.invokeSuccess(callback: callback, param: DMPMap(result))
    }

    static func failure(_ name: String, callback: DMPBridgeCallback?, error: Error) {
        DMPContainerApi.invokeFailure(callback: callback, param: nil, errMsg: "\(name):fail \(error.localizedDescription)")
    }
}
