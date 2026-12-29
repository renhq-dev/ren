import Foundation

@MainActor
public protocol PreferencesStore: AnyObject {
    func data(forKey key: String) -> Data?
    func set(_ value: Data?, forKey key: String)
}

@MainActor
public final class UserDefaultsPreferencesStore: PreferencesStore {
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func data(forKey key: String) -> Data? { defaults.data(forKey: key) }
    public func set(_ value: Data?, forKey key: String) { defaults.set(value, forKey: key) }
}

@MainActor
public final class InMemoryPreferencesStore: PreferencesStore {
    private var values: [String: Data] = [:]

    public init() {}

    public func data(forKey key: String) -> Data? { values[key] }
    public func set(_ value: Data?, forKey key: String) { values[key] = value }
}
