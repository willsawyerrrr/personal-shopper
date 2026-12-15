import AppIntents
import PersonalShopperKit

/// Runs an intent's work in a span, logging a failure, then flushes telemetry before returning,
/// since iOS may suspend an app launched for an intent as soon as it answers.
nonisolated(nonsending) private func intentSpan<T>(
    _ name: String, _ operation: nonisolated(nonsending) () async throws -> T
) async throws -> T {
    let result: Result<T, any Error>
    do {
        result = .success(try await Telemetry.withSpan(name) { _ in try await operation() })
        Log.intents.info("Intent succeeded", attributes: ["intent": .string(name)])
    } catch {
        Log.intents.error("Intent failed", error: error, attributes: ["intent": .string(name)])
        result = .failure(error)
    }
    await Task.detached(priority: .utility) { Telemetry.flush() }.value
    return try result.get()
}

extension Log {
    fileprivate static let intents = Log(category: "intents")
}

struct AddItemIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Woolworths Product"
    static let description = IntentDescription(
        "Adds a Woolworths product to your Personal Shopper list so a trigger word puts it in your cart.")

    @Parameter(title: "Product URL", requestValueDialog: "Which Woolworths product link?")
    var url: URL

    @Parameter(title: "Trigger Word", description: "Defaults to the name in the link.")
    var word: String?

    @Parameter(title: "Quantity", default: 1, inclusiveRange: (1, 99))
    var quantity: Int

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$url) as \(\.$word)") {
            \.$quantity
        }
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let trigger = try await intentSpan("AddItemIntent") {
            guard let link = ProductLink.parse(url) else { throw AddItemIntentError.notAProduct }
            guard let trigger = word?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? link.suggestedName?.lowercased()
            else { throw AddItemIntentError.noWord }
            do {
                try await SettingsStore.traced.client().add(word: trigger, url: link.url, quantity: quantity)
            } catch {
                throw AddItemIntentError.failed(error.localizedDescription)
            }
            return trigger
        }
        return .result(dialog: "Added \(trigger).")
    }
}

enum AddItemIntentError: Error, CustomLocalizedStringResourceConvertible {
    case notAProduct
    case noWord
    case failed(String)

    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .notAProduct: "That isn't a woolworths.com.au product link."
        case .noWord: "Give a trigger word for the product."
        case .failed(let message): "\(message)"
        }
    }
}

struct AddToCartIntent: AppIntent {
    static let title: LocalizedStringResource = "Add to My Cart"
    static let description = IntentDescription("Adds an item you've mapped in Personal Shopper to your Personal Shopper cart.")
    static let openAppWhenRun = false

    @Parameter(title: "Item", requestValueDialog: "What do you want to add?")
    var item: String

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$item) to my cart")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let dialog = try await intentSpan("AddToCartIntent") {
            do {
                return try await SettingsStore.traced.client().addToCartDialog(
                    item: item.trimmingCharacters(in: .whitespacesAndNewlines))
            } catch {
                throw AddItemIntentError.failed(error.localizedDescription)
            }
        }
        return .result(dialog: "\(dialog)")
    }
}

struct AddManyToCartIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Many to My Cart"
    static let description = IntentDescription(
        "Keeps asking what to add to your cart until you say \"that's it\".")
    static let openAppWhenRun = false

    @Parameter(title: "Item", requestValueDialog: "What do you want to add?")
    var item: String

    static var parameterSummary: some ParameterSummary {
        Summary("Add several items to my cart")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let client = try SettingsStore.traced.client()
        var spoken = item
        while !DoneSpeech.isDone(spoken) {
            let reply = try await intentSpan("AddManyToCartIntent") {
                do {
                    return try await client.addToCartDialog(item: spoken.trimmingCharacters(in: .whitespacesAndNewlines))
                } catch {
                    throw AddItemIntentError.failed(error.localizedDescription)
                }
            }
            spoken = try await $item.requestValue(IntentDialog("\(reply). What next?"))
        }
        return .result(dialog: "Okay, that's everything.")
    }
}

struct CheckOutIntent: AppIntent {
    static let title: LocalizedStringResource = "Check Out My Cart"
    static let description = IntentDescription(
        "Sends your Personal Shopper cart to your Woolworths cart. It never places an order.")
    static let openAppWhenRun = false

    static var parameterSummary: some ParameterSummary {
        Summary("Send my cart to Woolworths")
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let dialog = try await intentSpan("CheckOutIntent") {
            do {
                return try await SettingsStore.traced.client().checkOut().dialog
            } catch {
                throw AddItemIntentError.failed(error.localizedDescription)
            }
        }
        return .result(dialog: "\(dialog)")
    }
}

@MainActor
private func pickupShortcut() -> PickupShortcut {
    let location = LocationProvider()
    return PickupShortcut(makeClient: { try SettingsStore.traced.client() }, locate: { try await location.current() })
}

struct OnMyWayIntent: AppIntent {
    static let title: LocalizedStringResource = "Tell Woolworths I'm on My Way"
    static let description = IntentDescription(
        "Tells Woolworths you're on your way to collect your order, sharing your location once.")
    static let openAppWhenRun = true

    @Parameter(title: "Pickup Link", description: "Defaults to the latest ready-order link you shared.")
    var link: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Tell Woolworths I'm on my way") {
            \.$link
        }
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let dialog = try await intentSpan("OnMyWayIntent") {
            do {
                return try await pickupShortcut().enRoute(link: link)
            } catch {
                throw AddItemIntentError.failed(error.localizedDescription)
            }
        }
        return .result(dialog: "\(dialog)")
    }
}

struct ArrivedIntent: AppIntent {
    static let title: LocalizedStringResource = "Tell Woolworths I've Arrived"
    static let description = IntentDescription("Tells Woolworths you've parked in a bay to collect your order.")
    static let openAppWhenRun = false

    @Parameter(title: "Pickup Link", description: "Defaults to the latest ready-order link you shared.")
    var link: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Tell Woolworths I've arrived") {
            \.$link
        }
    }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let dialog = try await intentSpan("ArrivedIntent") {
            do {
                return try await pickupShortcut().arrived(link: link)
            } catch {
                throw AddItemIntentError.failed(error.localizedDescription)
            }
        }
        return .result(dialog: "\(dialog)")
    }
}

struct PersonalShopperShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddToCartIntent(),
            phrases: [
                "Add to my Woolworths cart with \(.applicationName)",
                "Add to my cart with \(.applicationName)",
            ],
            shortTitle: "Add to Cart",
            systemImageName: "cart"
        )
        AppShortcut(
            intent: AddManyToCartIntent(),
            phrases: [
                "Add several items to my cart with \(.applicationName)",
                "Start a shopping list with \(.applicationName)",
            ],
            shortTitle: "Add Many to Cart",
            systemImageName: "cart.fill.badge.plus"
        )
        AppShortcut(
            intent: CheckOutIntent(),
            phrases: [
                "Check out my cart with \(.applicationName)",
                "Send my cart to Woolworths with \(.applicationName)",
                "Check out with \(.applicationName)",
            ],
            shortTitle: "Check Out",
            systemImageName: "cart.badge.checkmark"
        )
        AppShortcut(
            intent: AddItemIntent(),
            phrases: [
                "Add a product to \(.applicationName)",
                "Add an item to \(.applicationName)",
            ],
            shortTitle: "Add Product",
            systemImageName: "cart.badge.plus"
        )
        AppShortcut(
            intent: OnMyWayIntent(),
            phrases: [
                "I'm on my way with \(.applicationName)",
                "Tell Woolworths I'm on my way with \(.applicationName)",
            ],
            shortTitle: "On My Way",
            systemImageName: "car"
        )
        AppShortcut(
            intent: ArrivedIntent(),
            phrases: [
                "I've arrived with \(.applicationName)",
                "Tell Woolworths I've arrived with \(.applicationName)",
            ],
            shortTitle: "Arrived",
            systemImageName: "parkingsign"
        )
    }
}

extension String {
    fileprivate var nilIfEmpty: String? { isEmpty ? nil : self }
}
