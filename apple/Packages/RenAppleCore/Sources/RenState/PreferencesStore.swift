import Foundation

@MainActor
public protocol PreferencesStore: AnyObject {
    var savedConnection: StagedConnectionDraft? { get set }
    func data(forKey key: String) -> Data?
    func set(_ value: Data?, forKey key: String)
}

@MainActor
public final class UserDefaultsPreferencesStore: PreferencesStore {
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public var savedConnection: StagedConnectionDraft? {
        get {
            defaults.string(forKey: "serverURL").map {
                StagedConnectionDraft(serverURL: $0, readOnly: defaults.bool(forKey: "serverReadOnly"))
            }
        }
        set {
            defaults.set(newValue?.serverURL, forKey: "serverURL")
            defaults.set(newValue?.readOnly, forKey: "serverReadOnly")
        }
    }

    public func data(forKey key: String) -> Data? { defaults.data(forKey: key) }
    public func set(_ value: Data?, forKey key: String) { defaults.set(value, forKey: key) }
}

@MainActor
public final class InMemoryPreferencesStore: PreferencesStore {
    public var savedConnection: StagedConnectionDraft?
    private var values: [String: Data] = [:]

    public init() {}

    public func data(forKey key: String) -> Data? { values[key] }
    public func set(_ value: Data?, forKey key: String) { values[key] = value }
}
