import PersonalShopperKit
import SwiftUI

@main
struct PersonalShopperApp: App {
    @State private var session = Session()
    @State private var tab = AppTab.items
    @State private var sharedLink: String?
    @Environment(\.scenePhase) private var scenePhase

    private enum AppTab { case items, cart, pickup, settings }

    init() {
        Telemetry.bootstrap(namespace: AppTelemetry.namespace, service: "ios", appGroup: AppTelemetry.appGroup)
        Log.info("Launched")
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if session.signedIn {
                    TabView(selection: $tab) {
                        Tab("Items", systemImage: "list.bullet", value: AppTab.items) { ItemsView(session: session) }
                        Tab("Cart", systemImage: "cart", value: AppTab.cart) { CartView(session: session) }
                        Tab("Pickup", systemImage: "car", value: AppTab.pickup) {
                            PickupView(session: session, sharedLink: $sharedLink)
                        }
                        Tab("Settings", systemImage: "gearshape", value: AppTab.settings) { SettingsView(session: session) }
                    }
                } else {
                    SignInView(session: session)
                }
            }
            .task(id: scenePhase) {
                guard scenePhase == .active else { return }
                session.refresh()
                guard session.signedIn, let link = try? PickupInbox().take() else { return }
                Log.info("Opened a shared pickup link")
                sharedLink = link
                tab = .pickup
            }
        }
    }
}
