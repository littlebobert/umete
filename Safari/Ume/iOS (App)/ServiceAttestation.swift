import CryptoKit
import DeviceCheck
import Foundation

/// Shows Umete's free matching server that this is a real iPhone or iPad running Umete.
///
/// App Attest only works in an app, not in a Safari extension, and not on most Macs. So
/// the app attests once, and the server answers with two tokens: one for this device,
/// which the extension sends with each request, and one for the person's Mac, shared
/// through iCloud Keychain. Requests with a token have their own daily quota instead of
/// the pool unverified devices share. Without one, matching still works.
enum ServiceAttestation {
    private static let baseURL = "https://api.umete.jp/v1/attest/"
    /// Tokens last 180 days; a new one is fetched well before that.
    private static let renewalAge: TimeInterval = 60 * 86_400
    private static let retryPause: TimeInterval = 3_600
    private static let lastFailureKey = "service-attest-last-failure"
    private static let pendingKeyIDKey = "service-attest-pending-key"
    private static var isRunning = false

    private struct Challenge: Decodable {
        let challenge: String
    }

    private struct Registration: Decodable {
        let token: String
        let companionToken: String
        let expires: TimeInterval
    }

    private struct Rejection: LocalizedError {
        let status: Int
        var errorDescription: String? { "server status \(status)" }
    }

    /// Gets or renews this device's token when it needs one. Cheap to call often.
    static func refreshInBackground() {
        Task { await refresh() }
    }

    private static func refresh() async {
        // Someone using their own key has no reason to contact Umete's server.
        let provider = SettingsStore.load()?.provider ?? SafariWebExtensionHandlerProviders.default
        guard !isRunning, provider == "umete", OnboardingStore.isComplete else { return }

        let now = Date()
        if let held = ServiceTokenStore.own, now.timeIntervalSince(held.issued) < renewalAge, held.expires > now {
            ServiceTokenStore.share(held)
            return
        }
        // False in the simulator.
        guard DCAppAttestService.shared.isSupported else { return }
        let defaults = UserDefaults.standard
        if let failed = defaults.object(forKey: lastFailureKey) as? Date, abs(now.timeIntervalSince(failed)) < retryPause { return }

        isRunning = true
        defer { isRunning = false }
        do {
            let credential = try await register(now: now)
            guard ServiceTokenStore.save(credential) else { throw StoreError.message("the token could not be saved") }
            ServiceTokenStore.share(credential, replacing: true)
            defaults.removeObject(forKey: lastFailureKey)
            SupportDiagnostics.record("Verified this device for free AI matching.")
        } catch {
            defaults.set(now, forKey: lastFailureKey)
            SupportDiagnostics.record("Could not verify this device for free AI matching: \(error.localizedDescription)")
        }
    }

    private static func register(now: Date) async throws -> ServiceCredential {
        let challenge: Challenge = try await post("challenge", body: [:])
        let keyID = try await pendingKeyID()
        let attestation: Data
        do {
            attestation = try await DCAppAttestService.shared.attestKey(
                keyID,
                clientDataHash: Data(SHA256.hash(data: Data(challenge.challenge.utf8)))
            )
        } catch {
            // Apple asks for the same key again after an outage; any other error means it won't do.
            if (error as? DCError)?.code != .serverUnavailable { UserDefaults.standard.removeObject(forKey: pendingKeyIDKey) }
            throw error
        }
        // A key can only be attested once, so it is spent whatever the server says.
        UserDefaults.standard.removeObject(forKey: pendingKeyIDKey)
        let registration: Registration = try await post("register", body: [
            "challenge": challenge.challenge,
            "keyId": keyID,
            "attestation": attestation.base64EncodedString()
        ])
        return ServiceCredential(
            token: registration.token,
            companionToken: registration.companionToken,
            issued: now,
            expires: Date(timeIntervalSince1970: registration.expires)
        )
    }

    private static func pendingKeyID() async throws -> String {
        if let pending = UserDefaults.standard.string(forKey: pendingKeyIDKey) { return pending }
        let created = try await DCAppAttestService.shared.generateKey()
        UserDefaults.standard.set(created, forKey: pendingKeyIDKey)
        return created
    }

    private static func post<Reply: Decodable>(_ path: String, body: [String: String]) async throws -> Reply {
        guard let url = URL(string: baseURL + path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw Rejection(status: status) }
        return try JSONDecoder().decode(Reply.self, from: data)
    }
}
