import Foundation
import Security
import CryptoKit

let extensionBundleIdentifier = "\(Bundle.main.bundleIdentifier ?? "com.justin.henry.ume").extension"
private let keychainService = "com.justin.ume.ai-settings"
private let answerKeyService = "com.justin.ume.answer-encryption"
private let syncKeyService = "com.justin.ume.answer-encryption.sync"
private let serviceTokenService = "com.justin.ume.service-token"
private let sharedServiceTokenService = "com.justin.ume.service-token.sync"
let appGroupIdentifier = Bundle.main.object(forInfoDictionaryKey: "UmeAppGroupIdentifier") as? String
    ?? "group.com.justin.ume.shared"

/// AI providers the extension can map fields with. "umete" is the free Umete
/// service (OpenAI Decisions behind a quota, no key needed). "openai-decisions"
/// calls the Decisions API directly with the user's own OpenAI key.
enum SafariWebExtensionHandlerProviders {
    static let supported = ["umete", "openai", "anthropic", "openai-decisions"]
    static let `default` = "umete"
    /// The one model iPhone and iPad use for "openai", at medium effort on OpenAI's fast tier.
    static let iOSOpenAIModel = "gpt-6.1-sol"

    static func requiresKey(_ provider: String) -> Bool {
        provider != "umete"
    }
}

/// A random per-install identifier used to apply the free service's daily quota
/// when there is no token from `ServiceTokenStore`. It is not tied to the Apple ID, iCloud, or saved answers, and the
/// server stores only a salted hash of it.
enum UsageIdentity {
    private static let key = "usage-device-id"

    static var deviceID: String {
        let defaults = UserDefaults(suiteName: appGroupIdentifier)
        if let existing = defaults?.string(forKey: key), existing.count >= 16 { return existing }
        let created = UUID().uuidString
        defaults?.set(created, forKey: key)
        return created
    }
}

struct AISettings: Codable {
    var provider: String
    var model: String
    var apiKey: String
}

enum StoreError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self { case .message(let value): return value }
    }
}

private func sharedKeychainAccessGroup() -> String? {
    Bundle.main.object(forInfoDictionaryKey: "UmeKeychainAccessGroup") as? String
}

private func keychainQuery(service: String, usesDataProtection: Bool = true) -> [String: Any] {
    var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: "default"
    ]
    if let accessGroup = sharedKeychainAccessGroup() {
        query[kSecAttrAccessGroup as String] = accessGroup
    }
#if os(macOS)
    if usesDataProtection {
        query[kSecUseDataProtectionKeychain as String] = true
    }
#endif
    return query
}

private func migratedKeychainData(service: String, accessible: CFString) throws -> Data? {
    var protectedQuery = keychainQuery(service: service)
    protectedQuery[kSecReturnData as String] = true
    protectedQuery[kSecMatchLimit as String] = kSecMatchLimitOne
    var protectedItem: CFTypeRef?
    let protectedStatus = SecItemCopyMatching(protectedQuery as CFDictionary, &protectedItem)
    if protectedStatus == errSecSuccess {
        return protectedItem as? Data
    }
    guard protectedStatus == errSecItemNotFound else {
        throw StoreError.message(String(localized: "Apple Keychain could not read Umete's protected data."))
    }

#if os(macOS)
    var legacyQuery = keychainQuery(service: service, usesDataProtection: false)
    legacyQuery[kSecReturnData as String] = true
    legacyQuery[kSecMatchLimit as String] = kSecMatchLimitOne
    legacyQuery[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
    var legacyItem: CFTypeRef?
    let legacyStatus = SecItemCopyMatching(legacyQuery as CFDictionary, &legacyItem)
    if legacyStatus == errSecSuccess, let data = legacyItem as? Data {
        var inserted = keychainQuery(service: service)
        inserted[kSecValueData as String] = data
        inserted[kSecAttrAccessible as String] = accessible
        let addStatus = SecItemAdd(inserted as CFDictionary, nil)
        guard addStatus == errSecSuccess || addStatus == errSecDuplicateItem else {
            throw StoreError.message(String(localized: "Apple Keychain could not migrate Umete's protected data."))
        }

        legacyQuery[kSecReturnData as String] = nil
        legacyQuery[kSecMatchLimit as String] = nil
        SecItemDelete(legacyQuery as CFDictionary)
        return data
    }
    if legacyStatus == errSecInteractionNotAllowed || legacyStatus == errSecAuthFailed || legacyStatus == errSecUserCanceled {
        throw StoreError.message(String(localized: "Umete found protected data from an older build that macOS no longer recognizes. Remove the old Umete keychain items and reopen Umete."))
    }
    guard legacyStatus == errSecItemNotFound else {
        throw StoreError.message(String(localized: "Apple Keychain could not read Umete's older protected data."))
    }
#endif

    return nil
}

enum OnboardingStore {
    private static let completionKey = "onboarding-completed"

    static var isComplete: Bool {
        get {
            guard let defaults = UserDefaults(suiteName: appGroupIdentifier) else {
                return SettingsStore.load()?.apiKey.isEmpty == false
            }
            if defaults.object(forKey: completionKey) == nil,
               SettingsStore.load()?.apiKey.isEmpty == false {
                defaults.set(true, forKey: completionKey)
            }
            return defaults.bool(forKey: completionKey)
        }
        set {
            UserDefaults(suiteName: appGroupIdentifier)?.set(newValue, forKey: completionKey)
        }
    }
}

enum SettingsStore {
    static func load() -> AISettings? {
        guard let data = try? migratedKeychainData(
            service: keychainService,
            accessible: kSecAttrAccessibleAfterFirstUnlock
        ) else { return nil }
        return try? JSONDecoder().decode(AISettings.self, from: data)
    }

    static func save(_ settings: AISettings) throws {
        let data = try JSONEncoder().encode(settings)
        let query = keychainQuery(service: keychainService)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var inserted = query
            attributes.forEach { inserted[$0.key] = $0.value }
            let addStatus = SecItemAdd(inserted as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw StoreError.message(String(localized: "Apple Keychain could not save these settings."))
            }
        } else if status != errSecSuccess {
            throw StoreError.message(String(localized: "Apple Keychain could not save these settings."))
        }
    }

    static func delete() {
        SecItemDelete(keychainQuery(service: keychainService) as CFDictionary)
    }
}

/// The Tinfoil key "Guide me" is tested with, pasted into the extension's popup. It
/// stays on this device.
enum GuideKeyStore {
    private static let service = "com.justin.ume.guide-key"

    static func load() -> String? {
        var query = keychainQuery(service: service)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// An empty key takes the saved one away.
    static func save(_ key: String) -> Bool {
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        var query = keychainQuery(service: service)
        let removed = SecItemDelete(query as CFDictionary)
        guard !key.isEmpty else { return removed == errSecSuccess || removed == errSecItemNotFound }
        query[kSecValueData as String] = Data(key.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }
}

/// What the free service issued this iPhone or iPad after App Attest: its own token,
/// and one for the person's Mac. Both count against one daily quota.
struct ServiceCredential: Codable {
    var token: String
    var companionToken: String
    var issued: Date
    var expires: Date
}

/// Tokens that show the free service a request comes from a verified device. They say
/// nothing about the person, and the server keeps only hashes of them.
enum ServiceTokenStore {
    private struct Shared: Codable {
        var token: String
        var expires: Date
    }

    /// The token to send: this device's own, or on a Mac the one an iPhone shared.
    static var current: String? {
        let now = Date()
        if let own, own.expires > now { return own.token }
        if let shared, shared.expires > now { return shared.token }
        return nil
    }

    // MARK: This device's credential, which stays on it

    static var own: ServiceCredential? {
        read(keychainQuery(service: serviceTokenService))
    }

    static func save(_ credential: ServiceCredential) -> Bool {
        write(credential, to: keychainQuery(service: serviceTokenService), accessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
    }

    /// Forgets a token the server no longer knows, so the app gets a new one when it next opens.
    static func discardOwn(token: String) {
        guard own?.token == token else { return }
        SecItemDelete(keychainQuery(service: serviceTokenService) as CFDictionary)
    }

    // MARK: The companion token, in iCloud Keychain

    private static var sharedQuery: [String: Any] {
        var query = keychainQuery(service: sharedServiceTokenService)
        query[kSecAttrSynchronizable as String] = true
        return query
    }

    private static var shared: Shared? { read(sharedQuery) }

    /// Puts the Mac's token in iCloud Keychain, unless iCloud sync is off. An iPhone and an
    /// iPad both do this, so one leaves the other's alone while it has plenty of time left.
    static func share(_ credential: ServiceCredential, replacing: Bool = false) {
        guard CloudSync.isEnabled else { return }
        if !replacing, let shared, shared.expires > credential.expires.addingTimeInterval(-30 * 86_400) { return }
        _ = write(Shared(token: credential.companionToken, expires: credential.expires), to: sharedQuery, accessible: kSecAttrAccessibleAfterFirstUnlock)
    }

    // MARK: Keychain

    private static func read<Value: Decodable>(_ query: [String: Any]) -> Value? {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    private static func write<Value: Encodable>(_ value: Value, to query: [String: Any], accessible: CFString) -> Bool {
        guard let data = try? JSONEncoder().encode(value) else { return false }
        var status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var inserted = query
            inserted[kSecValueData as String] = data
            inserted[kSecAttrAccessible as String] = accessible
            status = SecItemAdd(inserted as CFDictionary, nil)
        }
        if status != errSecSuccess { SupportDiagnostics.record("Could not save a service token (status \(status)).") }
        return status == errSecSuccess
    }
}

enum AIDebugLogStore {
    private static let enabledKey = "ai-debug-logging-enabled"
    private static let hideSensitiveKey = "ai-debug-log-hide-sensitive"
    private static let lastErrorKey = "ai-debug-log-last-error"
    private static let lastAttemptKey = "ai-debug-log-last-attempt"
    private static let maximumBytes = 512_000

    static var isEnabled: Bool {
        get { UserDefaults(suiteName: appGroupIdentifier)?.bool(forKey: enabledKey) ?? false }
        set { UserDefaults(suiteName: appGroupIdentifier)?.set(newValue, forKey: enabledKey) }
    }

    static var hidesSensitiveInfo: Bool {
        get {
            let defaults = UserDefaults(suiteName: appGroupIdentifier)
            return defaults?.object(forKey: hideSensitiveKey) as? Bool ?? true
        }
        set { UserDefaults(suiteName: appGroupIdentifier)?.set(newValue, forKey: hideSensitiveKey) }
    }

    private static func fileURL() throws -> URL {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) else {
            throw StoreError.message(String(localized: "Umete could not access its shared data container."))
        }
        return container.appendingPathComponent("ai-debug.log", isDirectory: false)
    }

    static var lastError: String? {
        UserDefaults(suiteName: appGroupIdentifier)?.string(forKey: lastErrorKey)
    }

    static var lastAttempt: Date? {
        UserDefaults(suiteName: appGroupIdentifier)?.object(forKey: lastAttemptKey) as? Date
    }

    static func append(_ event: String, details: String) {
        guard isEnabled else { return }
        let defaults = UserDefaults(suiteName: appGroupIdentifier)
        defaults?.set(Date(), forKey: lastAttemptKey)
        do {
            let url = try fileURL()
            let timestamp = ISO8601DateFormatter().string(from: Date())
            let entry = "[\(timestamp)] \(event)\n\(Self.compactedDetails(details))\n\n"
            var existing = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            existing.append(entry)
            if existing.utf8.count > maximumBytes {
                let suffix = existing.utf8.suffix(maximumBytes)
                existing = String(decoding: suffix, as: UTF8.self)
                if let firstNewline = existing.firstIndex(of: "\n") {
                    existing.removeSubrange(...firstNewline)
                }
            }
            try existing.write(to: url, atomically: true, encoding: .utf8)
            defaults?.removeObject(forKey: lastErrorKey)
        } catch {
            defaults?.set(error.localizedDescription, forKey: lastErrorKey)
        }
    }

    static func read() -> String {
        guard let url = try? fileURL() else { return "" }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }

    private static func compactedDetails(_ details: String) -> String {
        guard let data = details.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              JSONSerialization.isValidJSONObject(object),
              let compacted = try? JSONSerialization.data(withJSONObject: compactOptions(object), options: [.sortedKeys]),
              let string = String(data: compacted, encoding: .utf8) else { return details }
        return string
    }

    private static func compactOptions(_ value: Any) -> Any {
        if let dict = value as? [String: Any] {
            var result: [String: Any] = [:]
            for (key, child) in dict {
                if key == "options", let options = child as? [Any], options.count > 8 {
                    result[key] = Array(options.prefix(6)) + ["…+\(options.count - 6) more"]
                } else {
                    result[key] = compactOptions(child)
                }
            }
            return result
        }
        if let array = value as? [Any] {
            return array.map { compactOptions($0) }
        }
        return value
    }

    static func clear() throws {
        let defaults = UserDefaults(suiteName: appGroupIdentifier)
        defaults?.removeObject(forKey: lastErrorKey)
        defaults?.removeObject(forKey: lastAttemptKey)
        let url = try fileURL()
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try FileManager.default.removeItem(at: url)
    }
}

enum SupportDiagnostics {
    private static let key = "support-diagnostics"
    private static let limit = 8_000

    static func record(_ event: String) {
        let defaults = UserDefaults(suiteName: appGroupIdentifier)
        let timestamp = ISO8601DateFormatter().string(from: Date())
        var existing = defaults?.string(forKey: key) ?? ""
        existing += "[" + timestamp + "] " + event + "\n"
        if existing.utf8.count > limit {
            existing = String(decoding: existing.utf8.suffix(limit), as: UTF8.self)
        }
        defaults?.set(existing, forKey: key)
    }

    static func read() -> String {
        UserDefaults(suiteName: appGroupIdentifier)?.string(forKey: key) ?? ""
    }

    static func bugReportBody(version: String, platform: String) -> String {
        let answersStatus: String
        do {
            let answers = try AnswerStore.load()
            answersStatus = "readable, \(answers.count) saved"
        } catch {
            answersStatus = "error: \(error.localizedDescription)"
        }
        let diagnostics = read()
        let logLimit = 12_000
        var aiLog = AIDebugLogStore.read()
        var truncationNote: String?
        if aiLog.count > logLimit {
            aiLog = String(aiLog.suffix(logLimit))
            truncationNote = "The AI debug log was truncated to the most recent \(logLimit) characters. Use View Log… in Settings → AI Provider for the complete file."
        }
        let aiError = AIDebugLogStore.lastError
        return [
            "Hi Justin,",
            "",
            "I'm reporting a bug in Umete.",
            "Umete version: \(version)",
            "Platform: \(platform)",
            "Saved answers: \(answersStatus)",
            "",
            "--- Diagnostics ---",
            diagnostics.isEmpty ? "No app diagnostics yet." : diagnostics,
            "",
            "--- AI Debug Log ---",
            truncationNote,
            aiError.map { "Last AI log error: \($0)" },
            aiLog.isEmpty ? "No AI debug log. Enable logging in Settings → AI Provider to capture fill requests." : aiLog
        ].compactMap { $0 }.joined(separator: "\n")
    }
}

enum AnswerStore {
    private static let maximumCount = 2_000

    private static func fileURL() throws -> URL {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) else {
            throw StoreError.message(String(localized: "Umete could not access its shared data container."))
        }
        return container.appendingPathComponent("answers.encrypted", isDirectory: false)
    }

    // MARK: Encryption keys
    //
    // Two keys can exist. The legacy key is device-only and predates sync. The
    // sync key lives in iCloud Keychain so every device can read shared records.
    // Once a sync key exists it is always the current key; the legacy key is kept
    // only to read older local files and records this device uploaded before.

    private static func syncKeyQuery() -> [String: Any] {
        var query = keychainQuery(service: syncKeyService)
        query[kSecAttrSynchronizable as String] = true
        return query
    }

    private static func syncKey() -> SymmetricKey? {
        var query = syncKeyQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, data.count == 32 else { return nil }
        return SymmetricKey(data: data)
    }

    private static func storeSyncKey(_ key: SymmetricKey) -> SymmetricKey {
        var inserted = syncKeyQuery()
        inserted[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
        inserted[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(inserted as CFDictionary, nil)
        if status == errSecDuplicateItem, let existing = syncKey() {
            // Another device stored the shared key first. Use theirs.
            return existing
        }
        if status != errSecSuccess {
            SupportDiagnostics.record("Could not store the iCloud answer key (status \(status)).")
        }
        return syncKey() ?? key
    }

    private static func legacyKey(createIfMissing: Bool) throws -> SymmetricKey? {
        if let data = try migratedKeychainData(
            service: answerKeyService,
            accessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ) {
            if data.count == 32 {
                return SymmetricKey(data: data)
            }
            SupportDiagnostics.record("Replaced invalid answer encryption key (\(data.count) bytes).")
            SecItemDelete(keychainQuery(service: answerKeyService) as CFDictionary)
#if os(macOS)
            SecItemDelete(keychainQuery(service: answerKeyService, usesDataProtection: false) as CFDictionary)
#endif
        }
        guard createIfMissing else { return nil }

        let key = SymmetricKey(size: .bits256)
        let data = key.withUnsafeBytes { Data($0) }
        var inserted = keychainQuery(service: answerKeyService)
        inserted[kSecValueData as String] = data
        inserted[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(inserted as CFDictionary, nil)
        if status == errSecDuplicateItem {
            return try legacyKey(createIfMissing: true)
        }
        guard status == errSecSuccess else {
            throw StoreError.message(String(localized: "Apple Keychain could not protect saved answers."))
        }
        return key
    }

    private static func encryptionKey() throws -> SymmetricKey {
        if let key = syncKey() { return key }
        if CloudSync.isEnabled {
            // Promote this device's key so other devices can decrypt what it uploads.
            if let legacy = try legacyKey(createIfMissing: false) { return storeSyncKey(legacy) }
            return storeSyncKey(SymmetricKey(size: .bits256))
        }
        guard let key = try legacyKey(createIfMissing: true) else {
            throw StoreError.message(String(localized: "Apple Keychain could not protect saved answers."))
        }
        return key
    }

    private static func keyID(_ key: SymmetricKey) -> String {
        let digest = SHA256.hash(data: key.withUnsafeBytes { Data($0) })
        return digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    static var currentKeyID: String? {
        (try? encryptionKey()).map(keyID)
    }

    /// Decrypts the local file with the current key, falling back to the legacy
    /// device key after a sync key arrived from another device.
    private static func decrypt(from url: URL) throws -> (answers: [[String: Any]], usedLegacyKey: Bool) {
        guard FileManager.default.fileExists(atPath: url.path) else { return ([], false) }
        let contents = try Data(contentsOf: url)
        guard !contents.isEmpty else { return ([], false) }
        let box = try AES.GCM.SealedBox(combined: contents)
        let current = try encryptionKey()
        var candidates: [(SymmetricKey, Bool)] = [(current, false)]
        if let legacy = try legacyKey(createIfMissing: false), keyID(legacy) != keyID(current) {
            candidates.append((legacy, true))
        }
        for (key, isLegacy) in candidates {
            guard let data = try? AES.GCM.open(box, using: key) else { continue }
            guard let answers = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
                throw StoreError.message(String(localized: "Saved answers could not be read."))
            }
            return (answers, isLegacy)
        }
        SupportDiagnostics.record("Discarded unreadable answers file (\(contents.count) bytes).")
        try FileManager.default.removeItem(at: url)
        return ([], false)
    }

    // MARK: Sync support

    static let didChangeLocally = Notification.Name("UmeAnswerStoreDidChangeLocally")

    enum SyncedPayload {
        case current([String: Any])
        case legacy([String: Any])
        case unreadable
    }

    /// Answers as stored, without triggering migrations or saves. Used by the sync engine.
    static func loadForSync() throws -> [[String: Any]] {
        try decryptCoordinated().answers
    }

    static func sealForSync(_ answer: [String: Any]) throws -> (payload: Data, keyID: String) {
        let key = try encryptionKey()
        let data = try JSONSerialization.data(withJSONObject: answer, options: [.sortedKeys])
        guard let combined = try AES.GCM.seal(data, using: key).combined else {
            throw StoreError.message(String(localized: "A saved answer could not be encrypted for iCloud."))
        }
        return (combined, keyID(key))
    }

    static func openSynced(payload: Data, keyID recordKeyID: String) throws -> SyncedPayload {
        let current = try encryptionKey()
        var candidates: [(SymmetricKey, Bool)] = [(current, false)]
        if let legacy = try legacyKey(createIfMissing: false), keyID(legacy) != keyID(current) {
            candidates.append((legacy, true))
        }
        let ordered = candidates.sorted { lhs, _ in keyID(lhs.0) == recordKeyID }
        guard let box = try? AES.GCM.SealedBox(combined: payload) else { return .unreadable }
        for (key, isLegacy) in ordered {
            guard let data = try? AES.GCM.open(box, using: key),
                  let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            return isLegacy ? .legacy(answer) : .current(answer)
        }
        return .unreadable
    }

    static func markAllPendingUpload() {
        let ids = ((try? loadForSync()) ?? []).compactMap { $0["answerID"] as? String }
        SyncState.update { state in
            state.pendingUploads.formUnion(ids)
            state.localKeyID = currentKeyID
        }
    }

    /// The answer without sync bookkeeping, serialized for change detection.
    private static func comparable(_ answer: [String: Any]) -> Data? {
        var copy = answer
        copy.removeValue(forKey: "modifiedAt")
        return try? JSONSerialization.data(withJSONObject: copy, options: [.sortedKeys])
    }

    private static func isStorable(_ answer: [String: Any]) -> Bool {
        guard answer["answerID"] is String else { return false }
        guard let type = answer["answerType"] as? String, aggregateTypes.contains(type) else { return true }
        guard let raw = answer["value"] as? [String: Any] else { return false }
        return (try? validatedAggregate(type, raw)) != nil
    }

    /// Merge answers fetched from iCloud. Local answers that are newer and still
    /// waiting to upload win; everything else takes the remote version. Returns
    /// true when the local file changed.
    static func applyRemote(changed: [[String: Any]], deletedIDs: [String]) throws -> Bool {
        var answers = try decryptCoordinated().answers
        var changedAny = false
        var state = SyncState.load()
        for remote in changed {
            guard let id = remote["answerID"] as? String else { continue }
            guard isStorable(remote) else {
                SupportDiagnostics.record("Skipped an iCloud answer that failed validation.")
                continue
            }
            let remoteTime = remote["modifiedAt"] as? Double ?? 0
            if let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) {
                let localTime = answers[index]["modifiedAt"] as? Double ?? 0
                if state.pendingUploads.contains(id) && localTime >= remoteTime { continue }
                if comparable(answers[index]) != comparable(remote) {
                    answers[index] = remote
                    changedAny = true
                } else if answers[index]["modifiedAt"] as? Double != remoteTime {
                    answers[index]["modifiedAt"] = remoteTime
                    changedAny = true
                }
            } else if !state.pendingDeletes.contains(id) {
                answers.append(remote)
                changedAny = true
            }
            state.pendingUploads.remove(id)
        }
        for id in deletedIDs {
            if let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) {
                answers.remove(at: index)
                changedAny = true
            }
            state.pendingUploads.remove(id)
            state.pendingDeletes.remove(id)
        }
        let pendingUploads = state.pendingUploads
        let pendingDeletes = state.pendingDeletes
        SyncState.update { current in
            current.pendingUploads = pendingUploads
            current.pendingDeletes = pendingDeletes
        }
        if changedAny { try save(answers, markingChanges: false) }
        return changedAny
    }

    private static func decryptCoordinated() throws -> (answers: [[String: Any]], usedLegacyKey: Bool) {
        let url = try fileURL()
        var coordinatedError: NSError?
        var result: Result<(answers: [[String: Any]], usedLegacyKey: Bool), Error> = .success(([], false))
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordinatedError) { coordinatedURL in
            result = Result { try decrypt(from: coordinatedURL) }
        }
        if let coordinatedError { throw coordinatedError }
        return try result.get()
    }

    private static func normalized(_ answers: [[String: Any]]) -> ([[String: Any]], Bool) {
        var changed = false
        let result = answers.map { answer -> [String: Any] in
            var migrated = answer
            if migrated["answerID"] as? String == nil {
                migrated["answerID"] = UUID().uuidString
                changed = true
            }
            if (migrated["answerType"] as? String) == "countrycode" {
                let code = (migrated["value"] as? String ?? "").filter(\.isNumber)
                migrated["countryCode"] = code.isEmpty ? nil : code
                migrated["answerType"] = "phone"
                migrated["value"] = ""
                changed = true
            }
            return migrated
        }
        return (result, changed)
    }

    static func load() throws -> [[String: Any]] {
        let (answers, usedLegacyKey) = try decryptCoordinated()
        let (migrated, changed) = normalized(answers)
        if changed {
            try save(migrated)
        } else if usedLegacyKey {
            // Re-encrypt with the shared key now that one exists.
            try save(migrated, markingChanges: false)
        }
        if CloudSync.isEnabled, let keyID = currentKeyID, SyncState.load().localKeyID != keyID {
            // First run with sync, or the shared key changed: everything here must be (re)uploaded.
            markAllPendingUpload()
        }
        return migrated
    }

    private static func validatedAddress(_ raw: [String: Any]) throws -> [String: Any] {
        let limits = [
            "addressLine1": 240,
            "addressLine2": 240,
            "locality": 120,
            "administrativeArea": 120,
            "postalCode": 32,
            "countryCode": 2,
            "countryName": 120
        ]
        var address: [String: Any] = ["version": 1]
        for (key, limit) in limits {
            let value = (raw[key] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard value.count <= limit else { throw StoreError.message(String(localized: "The saved address was too long.")) }
            if !value.isEmpty { address[key] = value }
        }
        let line1 = address["addressLine1"] as? String ?? ""
        let countryCode = (address["countryCode"] as? String ?? "").uppercased()
        guard !line1.isEmpty else { throw StoreError.message(String(localized: "Enter a street address.")) }
        guard countryCode.range(of: #"^[A-Z]{2}$"#, options: .regularExpression) != nil else {
            throw StoreError.message(String(localized: "Choose a country or region."))
        }
        address["countryCode"] = countryCode
        return address
    }

    static let contactCategories = ["doctor", "emergencyContact"]
    static let aggregateTypes = ["address", "contact", "passport"]

    private static func validatedAggregate(_ type: String, _ raw: [String: Any]) throws -> [String: Any] {
        switch type {
        case "address": return try validatedAddress(raw)
        case "passport": return try validatedPassport(raw)
        default: return try validatedContact(raw)
        }
    }

    /// A passport's number, issuing country, nationality, and dates, each filled into
    /// its own field. Dates are yyyy-MM-dd, which the extension reads like a typed date.
    private static func validatedPassport(_ raw: [String: Any]) throws -> [String: Any] {
        let limits = [
            "number": 32,
            "issuingCountryCode": 2,
            "issuingCountryName": 120,
            "nationalityCode": 2,
            "nationalityName": 120,
            "issueDate": 10,
            "expirationDate": 10
        ]
        var passport: [String: Any] = ["version": 1]
        for (key, limit) in limits {
            let value = (raw[key] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard value.count <= limit else { throw StoreError.message(String(localized: "The saved passport was too long.")) }
            if !value.isEmpty { passport[key] = value }
        }
        guard passport["number"] != nil else { throw StoreError.message(String(localized: "Enter the passport number.")) }
        for key in ["issuingCountryCode", "nationalityCode"] {
            guard let code = passport[key] as? String else { continue }
            guard code.range(of: #"^[A-Za-z]{2}$"#, options: .regularExpression) != nil else {
                throw StoreError.message(String(localized: "Choose a country or region."))
            }
            passport[key] = code.uppercased()
        }
        for key in ["issueDate", "expirationDate"] {
            guard let date = passport[key] as? String else { continue }
            guard date.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else {
                throw StoreError.message(String(localized: "The saved passport date was invalid."))
            }
        }
        return passport
    }

    private static func validatedContact(_ raw: [String: Any]) throws -> [String: Any] {
        let limits = [
            "name": 160,
            "role": 120,
            "phone": 64,
            "fax": 64,
            "email": 254,
            "organization": 200,
            "address": 400
        ]
        var contact: [String: Any] = ["version": 1]
        for (key, limit) in limits {
            let value = (raw[key] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard value.count <= limit else { throw StoreError.message(String(localized: "The saved contact was too long.")) }
            if !value.isEmpty { contact[key] = value }
        }
        guard contact["name"] != nil else { throw StoreError.message(String(localized: "Enter the contact's name.")) }
        let category = (raw["category"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard contactCategories.contains(category) else { throw StoreError.message(String(localized: "Choose a contact kind.")) }
        contact["category"] = category
        return contact
    }

    /// Persist answers. With `markingChanges`, answers that differ from the stored
    /// copy get a fresh modification time and are queued for iCloud upload, and
    /// removed answers are queued for deletion. Sync applies remote changes with
    /// `markingChanges: false` so they are not echoed back.
    static func save(_ answers: [[String: Any]], markingChanges: Bool = true) throws {
        var (answers, _) = normalized(answers)
        if markingChanges {
            let previous = (try? decryptCoordinated().answers) ?? []
            let previousByID = Dictionary(previous.compactMap { answer in (answer["answerID"] as? String).map { ($0, answer) } }, uniquingKeysWith: { $1 })
            let now = Date().timeIntervalSince1970
            var uploads: [String] = []
            var seen = Set<String>()
            for index in answers.indices {
                guard let id = answers[index]["answerID"] as? String else { continue }
                seen.insert(id)
                if let prior = previousByID[id], comparable(prior) == comparable(answers[index]) {
                    answers[index]["modifiedAt"] = prior["modifiedAt"] ?? now
                } else {
                    answers[index]["modifiedAt"] = now
                    uploads.append(id)
                }
            }
            let deletes = previousByID.keys.filter { !seen.contains($0) }
            if !uploads.isEmpty || !deletes.isEmpty {
                SyncState.update { state in
                    uploads.forEach { state.pendingUploads.insert($0); state.pendingDeletes.remove($0) }
                    deletes.forEach { state.pendingDeletes.insert($0); state.pendingUploads.remove($0) }
                }
            }
        }
        for index in answers.indices {
            guard let type = answers[index]["answerType"] as? String, aggregateTypes.contains(type) else { continue }
            guard let raw = answers[index]["value"] as? [String: Any] else {
                switch type {
                case "address": throw StoreError.message(String(localized: "The saved address was invalid."))
                case "passport": throw StoreError.message(String(localized: "The saved passport was invalid."))
                default: throw StoreError.message(String(localized: "The saved contact was invalid."))
                }
            }
            answers[index]["value"] = try validatedAggregate(type, raw)
            answers[index]["kind"] = "aggregate"
            answers[index]["inputType"] = ""
        }
        guard answers.count <= maximumCount, JSONSerialization.isValidJSONObject(answers) else {
            throw StoreError.message(String(localized: "The saved answer data was invalid or too large."))
        }
        let data = try JSONSerialization.data(withJSONObject: answers, options: [.sortedKeys])
        let sealed = try AES.GCM.seal(data, using: encryptionKey())
        guard let combined = sealed.combined else {
            throw StoreError.message(String(localized: "Saved answers could not be encrypted."))
        }
        let url = try fileURL()
        var coordinatedError: NSError?
        var writeError: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordinatedError) { coordinatedURL in
            do {
#if os(iOS)
                try combined.write(to: coordinatedURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
#else
                try combined.write(to: coordinatedURL, options: .atomic)
#endif
            } catch {
                writeError = error
            }
        }
        if let coordinatedError { throw coordinatedError }
        if let writeError { throw writeError }
        if markingChanges {
            NotificationCenter.default.post(name: didChangeLocally, object: nil)
        }
    }

    /// Adds a text answer. A phone number keeps its calling code (digits, like
    /// 81) apart from the number, and may be the code alone.
    static func add(userLabel: String, value: String, answerType: String? = nil, countryCode: String? = nil) throws {
        let label = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let countryCode = (countryCode ?? "").filter(\.isNumber)
        guard !label.isEmpty, !value.isEmpty || !countryCode.isEmpty else {
            throw StoreError.message(String(localized: "Enter both a label and a value."))
        }
        var answer: [String: Any] = [
            "answerID": UUID().uuidString,
            "userLabel": label,
            "accessibleName": label,
            "label": label,
            "kind": "text",
            "inputType": "text",
            "value": value
        ]
        if let type = answerType?.trimmingCharacters(in: .whitespacesAndNewlines), !type.isEmpty {
            answer["answerType"] = type
        }
        if !countryCode.isEmpty {
            answer["countryCode"] = countryCode
        }
        var answers = try load()
        answers.append(answer)
        try save(answers)
    }

    static func addAddress(userLabel: String, value: [String: Any]) throws {
        let label = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { throw StoreError.message(String(localized: "Enter an address label.")) }
        let address = try validatedAddress(value)
        var answers = try load()
        answers.append([
            "answerID": UUID().uuidString,
            "answerType": "address",
            "userLabel": label,
            "accessibleName": label,
            "label": label,
            "kind": "aggregate",
            "inputType": "",
            "value": address
        ])
        try save(answers)
    }

    static func updateAddress(id: String, userLabel: String, value: [String: Any]) throws {
        let label = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { throw StoreError.message(String(localized: "Enter an address label.")) }
        let address = try validatedAddress(value)
        var answers = try load()
        guard let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) else {
            throw StoreError.message(String(localized: "That saved address no longer exists."))
        }
        answers[index]["answerType"] = "address"
        answers[index]["userLabel"] = label
        answers[index]["accessibleName"] = label
        answers[index]["label"] = label
        answers[index]["kind"] = "aggregate"
        answers[index]["inputType"] = ""
        answers[index]["value"] = address
        try save(answers)
    }

    static func addContact(userLabel: String, value: [String: Any]) throws {
        let contact = try validatedContact(value)
        let label = resolvedContactLabel(userLabel, contact: contact)
        var answers = try load()
        answers.append([
            "answerID": UUID().uuidString,
            "answerType": "contact",
            "userLabel": label,
            "accessibleName": label,
            "label": label,
            "kind": "aggregate",
            "inputType": "",
            "value": contact
        ])
        try save(answers)
    }

    static func updateContact(id: String, userLabel: String, value: [String: Any]) throws {
        let contact = try validatedContact(value)
        let label = resolvedContactLabel(userLabel, contact: contact)
        var answers = try load()
        guard let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) else {
            throw StoreError.message(String(localized: "That saved contact no longer exists."))
        }
        answers[index]["answerType"] = "contact"
        answers[index]["userLabel"] = label
        answers[index]["accessibleName"] = label
        answers[index]["label"] = label
        answers[index]["kind"] = "aggregate"
        answers[index]["inputType"] = ""
        answers[index]["value"] = contact
        answers[index].removeValue(forKey: "countryCode")
        try save(answers)
    }

    static func addPassport(userLabel: String, value: [String: Any]) throws {
        let passport = try validatedPassport(value)
        let label = resolvedPassportLabel(userLabel)
        var answers = try load()
        answers.append([
            "answerID": UUID().uuidString,
            "answerType": "passport",
            "userLabel": label,
            "accessibleName": label,
            "label": label,
            "kind": "aggregate",
            "inputType": "",
            "value": passport
        ])
        try save(answers)
    }

    static func updatePassport(id: String, userLabel: String, value: [String: Any]) throws {
        let passport = try validatedPassport(value)
        let label = resolvedPassportLabel(userLabel)
        var answers = try load()
        guard let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) else {
            throw StoreError.message(String(localized: "That saved passport no longer exists."))
        }
        answers[index]["answerType"] = "passport"
        answers[index]["userLabel"] = label
        answers[index]["accessibleName"] = label
        answers[index]["label"] = label
        answers[index]["kind"] = "aggregate"
        answers[index]["inputType"] = ""
        answers[index]["value"] = passport
        answers[index].removeValue(forKey: "countryCode")
        try save(answers)
    }

    /// A passport's label defaults to "Passport"; a second one can say whose or which.
    private static func resolvedPassportLabel(_ userLabel: String) -> String {
        let label = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        return label.isEmpty ? String(localized: "Passport", comment: "Default label of a saved passport") : label
    }

    /// The yyyy-MM-dd text a passport stores its dates as.
    static func passportDateString(_ date: Date) -> String {
        passportDateFormatter.string(from: date)
    }

    static func passportDate(_ text: String?) -> Date? {
        guard let text, !text.isEmpty else { return nil }
        return passportDateFormatter.date(from: text)
    }

    private static let passportDateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    /// Every country or region, named in the user's language and sorted, for the
    /// passport editors' menus.
    static func regionChoices() -> [(code: String, name: String)] {
        Locale.isoRegionCodes.compactMap { code -> (code: String, name: String)? in
            guard let name = Locale.current.localizedString(forRegionCode: code) else { return nil }
            return (code, name)
        }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    /// A passport's parts in one line for a list: number, nationality, and when it expires.
    static func passportSummary(_ passport: [String: Any]) -> String {
        var parts = [passport["number"] as? String, passport["nationalityName"] as? String].compactMap { $0 }.filter { !$0.isEmpty }
        if let expiration = passportDate(passport["expirationDate"] as? String) {
            let formatter = DateFormatter()
            formatter.dateStyle = .medium
            formatter.timeStyle = .none
            formatter.timeZone = TimeZone(identifier: "UTC")
            parts.append(String(localized: "Expires \(formatter.string(from: expiration))", comment: "A saved passport's expiration date in the answer list; the placeholder is a date"))
        }
        return parts.joined(separator: " · ")
    }

    /// A contact's label defaults to its name so the table stays readable without extra typing.
    private static func resolvedContactLabel(_ userLabel: String, contact: [String: Any]) -> String {
        let label = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        return label.isEmpty ? (contact["name"] as? String ?? "") : label
    }

    /// An answerType of nil keeps the answer's type, and an empty one clears it.
    /// Changes an answer. A countryCode of nil leaves a phone's calling code as
    /// it is, and an empty one removes it.
    static func update(id: String, userLabel: String, value: Any, answerType: String? = nil, countryCode: String? = nil) throws {
        var answers = try load()
        guard let index = answers.firstIndex(where: { $0["answerID"] as? String == id }) else {
            throw StoreError.message(String(localized: "That saved answer no longer exists."))
        }
        if userLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            answers[index].removeValue(forKey: "userLabel")
        } else {
            answers[index]["userLabel"] = userLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        answers[index]["value"] = value
        if let answerType {
            answers[index]["answerType"] = answerType.isEmpty ? nil : answerType
        }
        if let countryCode {
            let digits = countryCode.filter(\.isNumber)
            answers[index]["countryCode"] = digits.isEmpty ? nil : digits
        }
        try save(answers)
    }

    static func delete(id: String) throws {
        let answers = try load().filter { $0["answerID"] as? String != id }
        try save(answers)
    }

    static func clear() throws {
        try save([])
    }
}

/// The names a contact's kinds go by, and suggestions for its specialty or
/// relationship, shared by the Mac and iPhone editors.
enum ContactSuggestions {
    static let categoryTitles = [
        String(localized: "Doctor", comment: "Kind of saved contact"),
        String(localized: "Emergency contact", comment: "Kind of saved contact")
    ]
    static let doctorRoles = [
        String(localized: "Primary care", comment: "Suggested doctor specialty"),
        String(localized: "Cardiologist", comment: "Suggested doctor specialty"),
        String(localized: "Dentist", comment: "Suggested doctor specialty"),
        String(localized: "Dermatologist", comment: "Suggested doctor specialty"),
        String(localized: "Endocrinologist", comment: "Suggested doctor specialty"),
        String(localized: "Gastroenterologist", comment: "Suggested doctor specialty"),
        String(localized: "Neurologist", comment: "Suggested doctor specialty"),
        String(localized: "Oncologist", comment: "Suggested doctor specialty"),
        String(localized: "Ophthalmologist", comment: "Suggested doctor specialty"),
        String(localized: "Orthopedist", comment: "Suggested doctor specialty"),
        String(localized: "Psychiatrist", comment: "Suggested doctor specialty"),
        String(localized: "Pulmonologist", comment: "Suggested doctor specialty"),
        String(localized: "Rheumatologist", comment: "Suggested doctor specialty"),
        String(localized: "Surgeon", comment: "Suggested doctor specialty"),
        String(localized: "Urologist", comment: "Suggested doctor specialty")
    ]
    static let emergencyRoles = [
        String(localized: "Spouse", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Partner", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Parent", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Mother", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Father", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Child", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Son", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Daughter", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Sibling", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Brother", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Sister", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Friend", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Neighbor", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Caregiver", comment: "Suggested relationship of an emergency contact to the user"),
        String(localized: "Guardian", comment: "Suggested relationship of an emergency contact to the user")
    ]
}

/// What a country calls an address's state field and postal code.
enum AddressLabels {
    static func area(countryCode: String) -> String {
        switch countryCode {
        case "US": return String(localized: "State", comment: "US address field")
        case "CA": return String(localized: "Province", comment: "Canadian address field")
        case "JP": return String(localized: "Prefecture", comment: "Japanese address field")
        default: return String(localized: "State / province / region")
        }
    }

    static func postalCode(countryCode: String) -> String {
        countryCode == "US" ? String(localized: "ZIP code", comment: "US postal code field") : String(localized: "Postal code")
    }
}

/// Phone calling codes and the regions that use them, for the country code
/// of a saved phone number. Where regions share a code, the first is the one
/// a code alone is taken to mean.
enum CallingCodes {
    private static let regionsByCode: [String: [String]] = [
        "1": ["US", "CA", "AG", "AI", "AS", "BB", "BM", "BS", "DM", "DO", "GD", "GU", "JM", "KN", "KY", "LC", "MP", "MS", "PR", "SX", "TC", "TT", "VC", "VG", "VI"],
        "7": ["RU", "KZ"], "20": ["EG"], "27": ["ZA"], "30": ["GR"], "31": ["NL"], "32": ["BE"], "33": ["FR"], "34": ["ES", "IC", "EA"],
        "36": ["HU"], "39": ["IT", "VA"], "40": ["RO"], "41": ["CH"], "43": ["AT"], "44": ["GB", "GG", "IM", "JE", "CQ"], "45": ["DK"],
        "46": ["SE"], "47": ["NO", "SJ"], "48": ["PL"], "49": ["DE"], "51": ["PE"], "52": ["MX"], "53": ["CU"], "54": ["AR"],
        "55": ["BR"], "56": ["CL"], "57": ["CO"], "58": ["VE"], "60": ["MY"], "61": ["AU", "CX", "CC"], "62": ["ID"], "63": ["PH"],
        "64": ["NZ", "PN"], "65": ["SG"], "66": ["TH"], "81": ["JP"], "82": ["KR"], "84": ["VN"], "86": ["CN"], "90": ["TR"], "91": ["IN"],
        "92": ["PK"], "93": ["AF"], "94": ["LK"], "95": ["MM"], "98": ["IR"],
        "211": ["SS"], "212": ["MA", "EH"], "213": ["DZ"], "216": ["TN"], "218": ["LY"], "220": ["GM"], "221": ["SN"], "222": ["MR"],
        "223": ["ML"], "224": ["GN"], "225": ["CI"], "226": ["BF"], "227": ["NE"], "228": ["TG"], "229": ["BJ"], "230": ["MU"],
        "231": ["LR"], "232": ["SL"], "233": ["GH"], "234": ["NG"], "235": ["TD"], "236": ["CF"], "237": ["CM"], "238": ["CV"],
        "239": ["ST"], "240": ["GQ"], "241": ["GA"], "242": ["CG"], "243": ["CD"], "244": ["AO"], "245": ["GW"], "246": ["IO", "DG"],
        "248": ["SC"], "249": ["SD"], "250": ["RW"], "251": ["ET"], "252": ["SO"], "253": ["DJ"], "254": ["KE"], "255": ["TZ"],
        "256": ["UG"], "257": ["BI"], "258": ["MZ"], "260": ["ZM"], "261": ["MG"], "262": ["RE", "YT"], "263": ["ZW"], "264": ["NA"],
        "265": ["MW"], "266": ["LS"], "267": ["BW"], "268": ["SZ"], "269": ["KM"], "247": ["AC"], "290": ["SH", "TA"], "291": ["ER"], "297": ["AW"],
        "298": ["FO"], "299": ["GL"],
        "350": ["GI"], "351": ["PT"], "352": ["LU"], "353": ["IE"], "354": ["IS"], "355": ["AL"], "356": ["MT"], "357": ["CY"],
        "358": ["FI", "AX"], "359": ["BG"], "370": ["LT"], "371": ["LV"], "372": ["EE"], "373": ["MD"], "374": ["AM"], "375": ["BY"],
        "376": ["AD"], "377": ["MC"], "378": ["SM"], "380": ["UA"], "381": ["RS"], "382": ["ME"], "383": ["XK"], "385": ["HR"],
        "386": ["SI"], "387": ["BA"], "389": ["MK"], "420": ["CZ"], "421": ["SK"], "423": ["LI"],
        "500": ["FK"], "501": ["BZ"], "502": ["GT"], "503": ["SV"], "504": ["HN"], "505": ["NI"], "506": ["CR"], "507": ["PA"],
        "508": ["PM"], "509": ["HT"], "590": ["GP", "BL", "MF"], "591": ["BO"], "592": ["GY"], "593": ["EC"], "594": ["GF"],
        "595": ["PY"], "596": ["MQ"], "597": ["SR"], "598": ["UY"], "599": ["CW", "BQ"],
        "670": ["TL"], "672": ["NF"], "673": ["BN"], "674": ["NR"], "675": ["PG"], "676": ["TO"], "677": ["SB"], "678": ["VU"],
        "679": ["FJ"], "680": ["PW"], "681": ["WF"], "682": ["CK"], "683": ["NU"], "685": ["WS"], "686": ["KI"], "687": ["NC"],
        "688": ["TV"], "689": ["PF"], "690": ["TK"], "691": ["FM"], "692": ["MH"],
        "850": ["KP"], "852": ["HK"], "853": ["MO"], "855": ["KH"], "856": ["LA"], "880": ["BD"], "886": ["TW"],
        "960": ["MV"], "961": ["LB"], "962": ["JO"], "963": ["SY"], "964": ["IQ"], "965": ["KW"], "966": ["SA"], "967": ["YE"],
        "968": ["OM"], "970": ["PS"], "971": ["AE"], "972": ["IL"], "973": ["BH"], "974": ["QA"], "975": ["BT"], "976": ["MN"],
        "977": ["NP"], "992": ["TJ"], "993": ["TM"], "994": ["AZ"], "995": ["GE"], "996": ["KG"], "998": ["UZ"]
    ]

    private static let codeByRegion: [String: String] = {
        var result: [String: String] = [:]
        for (code, regions) in regionsByCode {
            for region in regions { result[region] = code }
        }
        return result
    }()

    /// A region's calling code as digits, like 81 for JP; empty when unknown.
    static func digits(forRegion region: String) -> String {
        codeByRegion[region.uppercased()] ?? ""
    }

    /// The region a calling code stands for: this device's region when it
    /// shares the code, otherwise the code's first region.
    static func region(forDigits digits: String) -> String? {
        guard let regions = regionsByCode[digits] else { return nil }
        let current = (Locale.current.regionCode ?? "").uppercased()
        return regions.contains(current) ? current : regions.first
    }

    /// Splits "+81 90-1234-5678" into its calling code and the number after
    /// it, or nil when the text doesn't start with a known code. No code is
    /// the start of another, so the first that matches is the one.
    static func split(_ text: String) -> (digits: String, number: String)? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("+") else { return nil }
        let leading = trimmed.dropFirst().prefix(while: \.isNumber)
        for length in 1...min(3, max(leading.count, 1)) where length <= leading.count {
            let code = String(leading.prefix(length))
            guard regionsByCode[code] != nil else { continue }
            // Only the separator after the code goes: "(202) 555-0123" keeps its bracket.
            let rest = trimmed.dropFirst(1 + length).drop { " -.\u{00A0}".contains($0) }
            return (code, String(rest))
        }
        return nil
    }
}
