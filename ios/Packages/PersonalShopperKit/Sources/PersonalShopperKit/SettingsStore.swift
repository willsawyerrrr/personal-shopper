import Foundation

public enum SharedConfig {
    public static let keychainService = "dev.willsawyerrrr.personal-shopper"
    public static let serverURL = "https://personal-shopper.willsawyerrrr.dev"
}

public enum SignInState: Equatable, Sendable {
    case signedIn
    case signedOut
    /// The Keychain refused the read, so the token's presence is unknown.
    case unreadable(String)
}

/// The access token (Keychain) the app, share extension and App Intent all read.
public struct SettingsStore: Sendable {
    private let tokens: any TokenStore
    private let transport: any HTTPTransport

    public init(tokens: any TokenStore = KeychainTokenStore(), transport: any HTTPTransport = URLSession.shared) {
        self.tokens = tokens
        self.transport = transport
    }

    public var signInState: SignInState {
        do {
            return try tokens.read()?.isEmpty == false ? .signedIn : .signedOut
        } catch {
            return .unreadable(error.localizedDescription)
        }
    }

    public var isSignedIn: Bool { signInState == .signedIn }

    /// A client for the saved settings. A `401` from the server clears the token.
    ///
    /// - Throws: `AdminError.notSignedIn` without a token.
    public func client() throws -> AdminClient {
        guard let token = try tokens.read(), !token.isEmpty else { throw AdminError.notSignedIn }
        let tokens = tokens
        return try AdminClient(serverURL: SharedConfig.serverURL, token: token, transport: transport) { try? tokens.write(nil) }
    }

    /// Redeems the code in `callback` and stores the access token.
    public func completeSignIn(_ signIn: SignIn, callback: URL) async throws {
        let code = try signIn.code(from: callback)
        let token = try await AdminClient.exchange(
            serverURL: SharedConfig.serverURL, code: code, verifier: signIn.verifier, transport: transport)
        try tokens.write(token)
    }

    /// Revokes the token on the server, best effort, and forgets it.
    public func signOut() async throws {
        try? await client().logout()
        try tokens.write(nil)
    }
}
