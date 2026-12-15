import Foundation
import PersonalShopperKit

enum AppTelemetry {
    static let namespace = "personal-shopper"
    static let appGroup = "group.dev.willsawyerrrr.personal-shopper"
}

/// Sends `AdminClient`'s requests in a client span carrying `traceparent`, logging each failure.
struct TracedTransport: HTTPTransport {
    private static let log = Log(category: "api")

    func send(_ request: URLRequest) async throws -> (Data, URLResponse) {
        // The path only: query strings and bodies may hold codes or pickup links.
        let attributes: Log.Attributes = [
            "http.request.method": .string(request.httpMethod ?? "GET"),
            "url.path": .string(request.url?.path() ?? ""),
        ]
        do {
            let (data, response) = try await URLSession.shared.tracedData(for: request)
            if let status = (response as? HTTPURLResponse)?.statusCode, status >= 400 {
                Self.log.warning(
                    "Request rejected", attributes: attributes.merging(["http.response.status_code": .int(status)]) { $1 })
            }
            return (data, response)
        } catch {
            Self.log.error("Request failed", error: error, attributes: attributes)
            throw error
        }
    }
}

extension SettingsStore {
    /// The Keychain-backed store whose clients trace and log their requests.
    static let traced = SettingsStore(transport: TracedTransport())
}
