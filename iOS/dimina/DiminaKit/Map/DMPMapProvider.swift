import CoreLocation
import UIKit

/// All provider operations and callbacks are confined to the main thread.
@MainActor public protocol DMPMapProvider {
    func create(events: DMPMapEvents) throws -> any DMPMapInstance
    /// Supports GCJ-02 coordinates for `getCenterLocation`, `moveToLocation` and `regionchange`.
    /// A picker can also request the device position without moving the map using `getPickerCurrentLocation`
    /// and receive `locationPickerPOI` events with coordinates, name, and address where available.
    var supportsLocationPicker: Bool { get }
}
public extension DMPMapProvider {
    var supportsLocationPicker: Bool { false }
}
/// Converts device coordinates for APIs that request the provider's GCJ-02 coordinate system.
@MainActor public protocol DMPMapCoordinateConverter: DMPMapProvider {
    func coordinateInGCJ02(fromWGS84 coordinate: CLLocationCoordinate2D) throws -> CLLocationCoordinate2D
}
@MainActor public protocol DMPMapInstance: AnyObject {
    var view: UIView { get }
    func update(_ props: [String: Any]) throws
    func invoke(_ command: String, args: [String: Any], completion: @escaping (Result<[String: Any], Error>) -> Void)
    func destroy()
}
@MainActor public struct DMPMapEvents {
    public let ready: () -> Void
    public let event: (String, [String: Any]) -> Void
    public let error: (String) -> Void
}
public struct DMPMapError: LocalizedError {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}
@MainActor public enum DMPMapProviders {
    private static var providers: [String: any DMPMapProvider] = [:]
    private static var selected: String?
    private nonisolated static let mapAvailability = DMPMapCapabilityFlag()
    private nonisolated static let pickerAvailability = DMPMapCapabilityFlag()

    nonisolated static var isConfigured: Bool { mapAvailability.get() }
    nonisolated static var supportsLocationPicker: Bool { pickerAvailability.get() }

    public static func register(_ name: String, provider: any DMPMapProvider, select: Bool = true) {
        providers[name] = provider
        if select { selected = name }
        updateAvailability()
    }

    #if DEBUG
    /// Keep simulator tests from changing the host's installed map provider.
    static func installForTesting(_ provider: any DMPMapProvider) -> @MainActor () -> Void {
        let previous = selected
        let name = UUID().uuidString
        register(name, provider: provider)
        return {
            providers.removeValue(forKey: name)
            selected = previous
            updateAvailability()
        }
    }
    #endif
    public static func select(_ name: String) throws {
        guard providers[name] != nil else { throw DMPMapError("Map provider is not registered: \(name)") }
        selected = name
        updateAvailability()
    }
    static func create(events: DMPMapEvents) throws -> any DMPMapInstance {
        guard let selected, let provider = providers[selected] else { throw DMPMapError("Native map provider is not configured") }
        return try provider.create(events: events)
    }

    static func createLocationPicker(events: DMPMapEvents) throws -> any DMPMapInstance {
        guard let selected, let provider = providers[selected], provider.supportsLocationPicker else {
            throw DMPMapError("map provider is not configured for location picking")
        }
        return try provider.create(events: events)
    }

    static func locationCoordinateConverter() -> (any DMPMapCoordinateConverter)? {
        selected.flatMap { providers[$0] } as? any DMPMapCoordinateConverter
    }

    private static func updateAvailability() {
        let provider = selected.flatMap { providers[$0] }
        mapAvailability.set(provider != nil)
        pickerAvailability.set(provider?.supportsLocationPicker == true)
    }
}

// canIUse is synchronous on the JavaScript thread. Provider registration is on the main actor.
private final class DMPMapCapabilityFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var available = false

    func get() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return available
    }

    func set(_ value: Bool) {
        lock.lock()
        defer { lock.unlock() }
        available = value
    }
}
