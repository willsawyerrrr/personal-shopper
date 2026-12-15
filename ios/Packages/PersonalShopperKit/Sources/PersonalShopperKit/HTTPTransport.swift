import Foundation

/// Sends `AdminClient`'s requests. `URLSession` sends them as they are; the app supplies one
/// that traces and logs them.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, URLResponse)
}

extension URLSession: HTTPTransport {
    public func send(_ request: URLRequest) async throws -> (Data, URLResponse) {
        try await data(for: request)
    }
}
