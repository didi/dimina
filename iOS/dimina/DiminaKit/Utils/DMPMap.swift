//
//  DMPMap.swift
//  dimina
//
//  Created by Lehem on 2025/4/21.
//

import Foundation

/// Preserve JSON number tokens across the native message queue. Only native
/// readers need a Foundation object. The service parses the text in its own VM.
struct DMPJSONText {
    let text: String
}

public class DMPMap: NSObject, NSCopying {
    private var dictionary: [String: Any] = [:]
    
    public override init() {
        super.init()
    }
    
    public init(_ dict: [String: Any]) {
        super.init()
        self.dictionary = dict
    }

    public init(_ dict: Any) {
        super.init()
        self.dictionary = dict as? [String: Any] ?? [:]
    }
    
    public func copy(with zone: NSZone? = nil) -> Any {
        let copy = DMPMap()
        copy.dictionary = self.dictionary
        return copy
    }

    public func merge(_ other: DMPMap) {
        let otherDict = other.toDictionary()
        for (key, value) in otherDict {
            self[key] = value
        }
    }
    
    public func set(_ key: String, _ value: Any) {
        dictionary[key] = value
    }
    
    private static func nativeValue(_ value: Any) -> Any {
        guard let json = value as? DMPJSONText else { return value }
        return (try? JSONSerialization.jsonObject(with: Data(json.text.utf8), options: .fragmentsAllowed)) ?? json.text
    }

    public func get(_ key: String) -> Any? {
        dictionary[key].map(Self.nativeValue)
    }

    func getString(key: String) -> String? {
        return get(key) as? String
    }
    
    func getInt(key: String) -> Int? {
        let raw = get(key)
        if let value = raw as? Int {
            return value
        }
        if let value = raw as? NSNumber {
            return value.intValue
        }
        if let value = raw as? String {
            return Int(value)
        }
        return nil
    }
    
    func getBool(key: String) -> Bool? {
        let raw = get(key)
        if let value = raw as? Bool {
            return value
        }
        if let value = raw as? NSNumber {
            return value.boolValue
        }
        return nil
    }
    
    func getDMPMap(key: String) -> DMPMap? {
        if let dict = get(key) as? [String: Any] {
            return DMPMap(dict)
        }
        return nil
    }
    
    func getDict(key: String) -> [String: Any]? {
        return get(key) as? [String: Any]
    }
        
    func toJsonString() -> String {
        let values = dictionary.mapValues(Self.nativeValue)
        guard let data = try? JSONSerialization.data(withJSONObject: values, options: []) else {
            return "{}"
        }
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    func toDictionary() -> [String: Any] {
        return dictionary
    }

    static func fromJsonString(json: String) -> DMPMap {
        let map = DMPMap()
        guard let data = json.data(using: .utf8),
              let jsonObject = try? JSONSerialization.jsonObject(with: data, options: []),
              let dictionary = jsonObject as? [String: Any] else {
            return map
        }
        map.dictionary = dictionary
        return map
    }

    static func fromDict(dict: [String: Any]) -> DMPMap {
        let map = DMPMap()
        map.dictionary = dict
        return map
    }

    static func fromDict(dict: Any) -> DMPMap {
        let map = DMPMap()
        map.dictionary = dict as? [String: Any] ?? [:]
        return map
    }

    // 添加下标赋值方法
    public subscript(key: String) -> Any? {
        get {
            return self.get(key)
        }
        set {
            dictionary[key] = newValue
        }
    }

    public subscript<T>(key: String, as type: T.Type) -> T? {
        get {
            return self.get(key) as? T
        }
        set {
            dictionary[key] = newValue
        }
    }

    func getDictionary(key: String) -> [String: Any]? {
        return get(key) as? [String: Any]
    }
    
    func getDouble(key: String) -> Double? {
        let raw = get(key)
        if let doubleValue = raw as? Double {
            return doubleValue
        }
        if let intValue = raw as? Int {
            return Double(intValue)
        }
        if let stringValue = raw as? String {
            return Double(stringValue)
        }
        return nil
    }

}
